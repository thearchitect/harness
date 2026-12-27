// A session kept before its conversation: pi writes a session's file only once it has a user's or an
// assistant's message (SessionManager._hasConversation), so a new session that only got a name, or
// a place in its hub's workspace, would be gone after a restart — its tab naming a file that never
// was. When the session joins the workspace its hub tells its agent (harness_keep), and the file is
// written then, through the store (store/session-files.ts: pi's own header and entries, whole and
// atomically), then read back by pi (setSessionFile), which from then on appends to it as to any
// session's file. A deviation from pi's rule, written down in docs/architecture.md (Deviations).

import type { SessionManager } from "@earendil-works/pi-coding-agent";
import { writeFirstSessionFile } from "#store/session-files.ts";

/** What keeping did: the file written, or why there was nothing to write. */
export type Kept = "written" | "exists" | "in-memory";

/** The session's file, written now if it is not yet. */
export function keepSession(manager: SessionManager): Kept {
  const file = manager.getSessionFile();
  const header = manager.getHeader();
  if (file === undefined || header === null || !manager.isPersisted()) {
    return "in-memory"; // a session that has no file of its own
  } else if (!writeFirstSessionFile(file, [header, ...manager.getEntries()])) {
    return "exists"; // written already (a conversation, or kept before)
  } else {
    manager.setSessionFile(file);
    return "written";
  }
}
