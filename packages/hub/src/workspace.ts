// The user's workspace on this hub (~/.harness/hub/workspace.json): the open tabs of its sessions, in
// their order, each with what has been seen of it and the message being written there (its draft,
// shared by every device: begun on one, finished on another). A session belongs here once it
// differs from a new one — a message, a draft, a name — and leaves when it is closed, or when it
// has no message and its draft is wiped (it is its window's alone again). Changes carry the
// revision they were made on (a stale one is refused: the client applies its change again). Kept as
// a document (protocol/documents): one process writes it, the hub.

import { existsSync } from "node:fs";
import type { DocumentProblem } from "#protocol/documents/document.ts";
import { WORKSPACE } from "#protocol/documents/kinds.ts";
import { HarnessError } from "#protocol/errors.ts";
import { layoutOf } from "#protocol/layout.ts";
import type { WorkspaceData, WorkspaceTab } from "#protocol/hub.ts";
import { DocumentFile } from "#store/document-file.ts";

export class Workspace {
  private readonly file: DocumentFile<typeof WORKSPACE.schema>;
  private readonly listeners = new Set<(workspace: WorkspaceData) => void>();

  constructor(dataDir: string, report: (problem: DocumentProblem) => void) {
    this.file = new DocumentFile(WORKSPACE, layoutOf(dataDir).workspace, { report });
  }

  read(): WorkspaceData {
    return this.file.read();
  }

  private write(tabs: WorkspaceTab[]): WorkspaceData {
    const next = { revision: this.read().revision + 1, tabs };
    this.file.write(next);
    for (const listener of this.listeners) {
      listener(next);
    }
    return next;
  }

  /** The tabs as a client arranged them (order, seen, closed ones gone); drafts stay the hub's. */
  setTabs(tabs: WorkspaceTab[], ifRevision: number): WorkspaceData {
    const current = this.read();
    if (current.revision !== ifRevision) {
      throw new HarnessError("conflict", "the workspace changed meanwhile: apply the change to its current value");
    } else {
      const drafts = new Map(current.tabs.map((tab) => [tab.sessionId, tab.draft]));
      return this.write(tabs.map(({ draft: _draft, ...tab }) => ({ ...tab, ...(drafts.get(tab.sessionId) !== undefined ? { draft: drafts.get(tab.sessionId) } : {}) })));
    }
  }

  /**
   * A session's draft: it joins the tabs when it differs from a new session (text, `keep`: a
   * message or a name), and leaves them when it does not and has no message on disk. The last write
   * wins.
   */
  setDraft(tab: Omit<WorkspaceTab, "draft" | "seen">, text: string, keep: boolean, now: number): WorkspaceData {
    const current = this.read();
    const known = current.tabs.find((candidate) => candidate.sessionId === tab.sessionId);
    const changed = text !== "" || keep || existsSync(tab.sessionFile);
    if (known === undefined && !changed) {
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
    const current = this.read();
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
