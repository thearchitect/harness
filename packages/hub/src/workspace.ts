// The user's workspace on this hub (~/.harness/hub/workspace.json): the open tabs of its sessions, in
// their order and in blocks between separators, each with what has been seen of it and the message
// being written there (its draft, shared by every device: begun on one, finished on another). A
// session belongs here once it differs from a new one — a message, a draft, a name, a place other
// than the end of the first block — and leaves when it is closed, or when it has no message and its
// draft is wiped (it is its window's alone again). A session joining it gets its file at once
// (`joined`: its agent writes it, conversation or not). Entries change by what a client means
// (workspace-changes.ts: open, close, move, separate, name, seen — defined on any state, so never a
// conflict); a change of nothing writes nothing and tells no one. A draft is written on the text
// its change was made from (`base`: another text there is a conflict, never
// overwritten), and not at all while it is open in a prompt editor (`editing`, the hub's alone: not
// kept, the editor writes it when it closes). Kept as a document (protocol/documents): one process
// writes it, the hub, which holds it in memory (read from disk once).

import { existsSync, readFileSync } from "node:fs";
import type { DocumentProblem } from "#protocol/documents/document.ts";
import { WORKSPACE } from "#protocol/documents/kinds.ts";
import { HarnessError } from "#protocol/errors.ts";
import { layoutOf } from "#protocol/layout.ts";
import type { WorkspaceData, WorkspaceEntry, WorkspaceTab } from "#protocol/hub.ts";
import { applyTabChanges, sameEntries, tabsOfEntries, type TabChange } from "#protocol/workspace-changes.ts";
import { DocumentFile } from "#store/document-file.ts";

/**
 * Whether a session's file holds a conversation (a user's or an assistant's message: pi's own rule
 * for writing one): a file written without one (a session that joined the workspace) is no message.
 */
function hasConversation(sessionFile: string): boolean {
  if (!existsSync(sessionFile)) {
    return false;
  } else {
    return readFileSync(sessionFile, "utf8")
      .split("\n")
      .some((line) => {
        if (!line.includes('"message"')) {
          return false; // no message entry: not parsed
        } else {
          try {
            const entry = JSON.parse(line) as { type?: unknown; message?: { role?: unknown } };
            return entry.type === "message" && (entry.message?.role === "user" || entry.message?.role === "assistant");
          } catch {
            return false; // a torn last line: pi's own reading skips it too
          }
        }
      });
  }
}

export class Workspace {
  private readonly file: DocumentFile<typeof WORKSPACE.schema>;
  /** The document as kept: the hub is its one writer, so what it wrote last is what the file holds. */
  private current: ReturnType<DocumentFile<typeof WORKSPACE.schema>["read"]>;
  private readonly listeners = new Set<(workspace: WorkspaceData) => void>();
  /** Sessions whose draft is open in a prompt editor. */
  private readonly editing = new Set<string>();
  /** Told of the sessions that joined the workspace with a write (their files are written then). */
  private readonly joined: (sessionIds: string[]) => void;

  constructor(dataDir: string, report: (problem: DocumentProblem) => void, joined: (sessionIds: string[]) => void = () => undefined) {
    this.file = new DocumentFile(WORKSPACE, layoutOf(dataDir).workspace, { report });
    this.current = this.file.read();
    this.joined = joined;
  }

  /** The workspace as clients have it: its entries, its revision, the drafts in a prompt editor. */
  read(): WorkspaceData {
    return { ...this.current, editing: [...this.editing] };
  }

  /** The tab of a session in the workspace, if it is there. */
  tab(sessionId: string): WorkspaceTab | undefined {
    return tabsOfEntries(this.current.entries).find((candidate) => candidate.sessionId === sessionId);
  }

  private write(entries: WorkspaceEntry[]): WorkspaceData {
    const before = new Set(tabsOfEntries(this.current.entries).map((tab) => tab.sessionId));
    const next = { revision: this.current.revision + 1, entries };
    this.file.write(next);
    this.current = next;
    const joined = tabsOfEntries(entries)
      .map((tab) => tab.sessionId)
      .filter((sessionId) => !before.has(sessionId));
    if (joined.length > 0) {
      this.joined(joined);
    } else {
      // no session joined
    }
    return this.told();
  }

  /** Every listener hears the workspace as it is now. */
  private told(): WorkspaceData {
    const now = this.read();
    for (const listener of this.listeners) {
      listener(now);
    }
    return now;
  }

  /** A session's draft opens in a prompt editor: no client writes it until it closes. */
  lock(session: string): WorkspaceData {
    this.editing.add(session);
    return this.told();
  }

  /** The prompt editor closed with `text`: the draft of a session among the tabs is that text now. */
  unlock(session: string, text: string, now: number): WorkspaceData {
    this.editing.delete(session);
    const tab = this.tab(session);
    if (tab !== undefined && (tab.draft?.text ?? "") !== text) {
      return this.setDraft(tab, text, tab.draft?.text ?? "", true, now);
    } else {
      return this.told(); // the same text, or a window's own session (its client keeps the text: editor_closed)
    }
  }

  /** A client's changes of the entries (order, blocks, seen, opened and closed tabs); a change of nothing writes nothing and tells no one. */
  change(changes: readonly TabChange[]): WorkspaceData {
    const entries = applyTabChanges(this.current.entries, changes);
    if (sameEntries(entries, this.current.entries)) {
      return this.read(); // as it is
    } else {
      return this.write([...entries]);
    }
  }

  /**
   * A session's draft, made from `base`: it joins the tabs, at the end of the first block, when it
   * differs from a new session (text, `keep`: a message, a name or another place), and leaves them
   * when it does not and has no message on disk. A draft whose text is not `base` any more is not
   * overwritten (conflict); one in a prompt editor is not written (draft_locked).
   */
  setDraft(tab: Pick<WorkspaceTab, "sessionId" | "sessionFile" | "cwd">, text: string, base: string, keep: boolean, now: number): WorkspaceData {
    const current = this.read();
    const known = this.tab(tab.sessionId);
    const changed = text !== "" || keep || hasConversation(tab.sessionFile);
    if (this.editing.has(tab.sessionId) && known !== undefined) {
      throw new HarnessError("draft_locked", "the draft is open in a prompt editor: it is written when the editor closes");
    } else if (known !== undefined && (known.draft?.text ?? "") !== base) {
      throw new HarnessError("conflict", "the draft changed meanwhile: apply the change to its current text");
    } else if (known === undefined && !changed) {
      return current; // a new session's: its window's alone
    } else if (known === undefined) {
      const ref = { sessionId: tab.sessionId, sessionFile: tab.sessionFile, cwd: tab.cwd };
      const opened = applyTabChanges(current.entries, [{ kind: "open", tab: ref }]);
      return this.write(opened.map((entry) => (entry.kind === "session" && entry.sessionId === tab.sessionId && text !== "" ? { ...entry, draft: { text, at: now } } : entry)));
    } else if (!changed) {
      return this.write([...applyTabChanges(current.entries, [{ kind: "close", sessionId: known.sessionId }])]);
    } else if ((known.draft?.text ?? "") === text && known.sessionFile === tab.sessionFile) {
      return current; // as it is
    } else {
      const { draft: _draft, ...rest } = known;
      return this.write(current.entries.map((candidate) => (candidate === known ? { ...rest, sessionFile: tab.sessionFile, ...(text !== "" ? { draft: { text, at: now } } : {}) } : candidate)));
    }
  }

  /**
   * A tab's session started anew with its own id (its file was never written): its tab names the
   * file it has now. Nothing changes for a session no tab has, or one that names it already.
   */
  sessionFileOf(sessionId: string, sessionFile: string): WorkspaceData | undefined {
    const known = this.tab(sessionId);
    if (known !== undefined && known.sessionFile !== sessionFile) {
      return this.write(this.current.entries.map((entry) => (entry === known ? { ...known, sessionFile } : entry)));
    } else {
      return undefined; // no such tab, or its file is this one
    }
  }

  onChange(listener: (workspace: WorkspaceData) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}
