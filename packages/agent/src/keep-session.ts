// A session kept before its conversation: pi writes a session's file only once it has a user's or an
// assistant's message (SessionManager._hasConversation), so a new session that only got a name, or
// a place in its hub's workspace, would be gone after a restart — its tab naming a file that never
// was. When the session joins the workspace its hub tells its agent (harness_keep), and the file is
// written then: pi's own header and entries, as pi writes them, then read back by pi
// (setSessionFile), which from then on appends to it as to any session's file. A deviation from
// pi's rule, written down in docs/architecture.md (Deviations).

import type { SessionManager } from "@earendil-works/pi-coding-agent";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/** What keeping did: the file written, or why there was nothing to write. */
export type Kept = "written" | "exists" | "in-memory";

/** The session's file, written now if it is not yet. */
export function keepSession(manager: SessionManager): Kept {
  const file = manager.getSessionFile();
  const header = manager.getHeader();
  if (file === undefined || header === null || !manager.isPersisted()) {
    return "in-memory"; // a session that has no file of its own
  } else if (existsSync(file)) {
    return "exists"; // written already (a conversation, or kept before)
  } else {
    mkdirSync(dirname(file), { recursive: true });
    const lines = [header, ...manager.getEntries()].map((entry) => `${JSON.stringify(entry)}\n`).join("");
    // `wx`: pi's own first write of a file, which never overwrites one
    writeFileSync(file, lines, { flag: "wx" });
    manager.setSessionFile(file);
    return "written";
  }
}
