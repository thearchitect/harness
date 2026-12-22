// The user's workspace on this hub (~/.harness/hub/workspace.json): the open tabs of its sessions, in
// their order, each with what has been seen of it and the message being written there (its draft,
// shared by every device: begun on one, finished on another). A session belongs here once it
// differs from a new one — a message, a draft, a name — and leaves when it is closed, or when it
// has no message and its draft is wiped (it is its window's alone again). Tabs change by what a
// client means (workspace-changes.ts: open, close, move, seen — defined on any state, so never a
// conflict); a change of nothing writes nothing and tells no one. A draft is written on the text
// its change was made from (`base`: another text there is a conflict, never
// overwritten), and not at all while it is open in a prompt editor (`editing`, the hub's alone: not
// kept, the editor writes it when it closes). Kept as a document (protocol/documents): one process
// writes it, the hub, which holds it in memory (read from disk once).

import { existsSync } from "node:fs";
import type { DocumentProblem } from "#protocol/documents/document.ts";
import { WORKSPACE } from "#protocol/documents/kinds.ts";
import { HarnessError } from "#protocol/errors.ts";
import { layoutOf } from "#protocol/layout.ts";
import type { WorkspaceData, WorkspaceTab } from "#protocol/hub.ts";
import { applyTabChanges, sameTabs, type TabChange } from "#protocol/workspace-changes.ts";
import { DocumentFile } from "#store/document-file.ts";

export class Workspace {
  private readonly file: DocumentFile<typeof WORKSPACE.schema>;
  /** The document as kept: the hub is its one writer, so what it wrote last is what the file holds. */
  private current: ReturnType<DocumentFile<typeof WORKSPACE.schema>["read"]>;
  private readonly listeners = new Set<(workspace: WorkspaceData) => void>();
  /** Sessions whose draft is open in a prompt editor. */
  private readonly editing = new Set<string>();

  constructor(dataDir: string, report: (problem: DocumentProblem) => void) {
    this.file = new DocumentFile(WORKSPACE, layoutOf(dataDir).workspace, { report });
    this.current = this.file.read();
  }

  /** The workspace as clients have it: its tabs, its revision, the drafts in a prompt editor. */
  read(): WorkspaceData {
    return { ...this.current, editing: [...this.editing] };
  }

  private write(tabs: WorkspaceTab[]): WorkspaceData {
    const next = { revision: this.current.revision + 1, tabs };
    this.file.write(next);
    this.current = next;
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
    const tab = this.current.tabs.find((candidate) => candidate.sessionId === session);
    if (tab !== undefined && (tab.draft?.text ?? "") !== text) {
      return this.setDraft(tab, text, tab.draft?.text ?? "", true, now);
    } else {
      return this.told(); // the same text, or a window's own session (its client keeps the text: editor_closed)
    }
  }

  /** A client's changes of the tabs (order, seen, opened and closed ones); a change of nothing writes nothing and tells no one. */
  change(changes: readonly TabChange[]): WorkspaceData {
    const tabs = applyTabChanges(this.current.tabs, changes);
    if (sameTabs(tabs, this.current.tabs)) {
      return this.read(); // as it is
    } else {
      return this.write([...tabs]);
    }
  }

  /**
   * A session's draft, made from `base`: it joins the tabs when it differs from a new session (text,
   * `keep`: a message or a name), and leaves them when it does not and has no message on disk. A
   * draft whose text is not `base` any more is not overwritten (conflict); one in a prompt editor is
   * not written (draft_locked).
   */
  setDraft(tab: Omit<WorkspaceTab, "draft" | "seen">, text: string, base: string, keep: boolean, now: number): WorkspaceData {
    const current = this.read();
    const known = current.tabs.find((candidate) => candidate.sessionId === tab.sessionId);
    const changed = text !== "" || keep || existsSync(tab.sessionFile);
    if (this.editing.has(tab.sessionId) && known !== undefined) {
      throw new HarnessError("draft_locked", "the draft is open in a prompt editor: it is written when the editor closes");
    } else if (known !== undefined && (known.draft?.text ?? "") !== base) {
      throw new HarnessError("conflict", "the draft changed meanwhile: apply the change to its current text");
    } else if (known === undefined && !changed) {
      return current; // a new session's: its window's alone
    } else if (known === undefined) {
      return this.write([...current.tabs, { ...tab, ...(text !== "" ? { draft: { text, at: now } } : {}) }]);
    } else if (!changed) {
      return this.write(current.tabs.filter((candidate) => candidate !== known));
    } else if ((known.draft?.text ?? "") === text && known.sessionFile === tab.sessionFile) {
      return current; // as it is
    } else {
      const { draft: _draft, ...rest } = known;
      return this.write(current.tabs.map((candidate) => (candidate === known ? { ...rest, sessionFile: tab.sessionFile, ...(text !== "" ? { draft: { text, at: now } } : {}) } : candidate)));
    }
  }

  /**
   * A tab's session started anew with its own id (its file was never written): its tab names the
   * file it has now. Nothing changes for a session no tab has, or one that names it already.
   */
  sessionFileOf(sessionId: string, sessionFile: string): WorkspaceData | undefined {
    const current = this.current;
    if (current.tabs.some((tab) => tab.sessionId === sessionId && tab.sessionFile !== sessionFile)) {
      return this.write(current.tabs.map((tab) => (tab.sessionId === sessionId ? { ...tab, sessionFile } : tab)));
    } else {
      return undefined; // no such tab, or its file is this one
    }
  }

  onChange(listener: (workspace: WorkspaceData) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}
