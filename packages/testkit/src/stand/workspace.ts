// The tabs a stand's home has open before its hub starts: its workspace written as the hub keeps it
// (hub/workspace.json, through its declaration), one tab a session, in order — a window started on
// the home opens them as the operator left them.

import { WORKSPACE } from "#protocol/documents/kinds.ts";
import { DocumentFile } from "#store/document-file.ts";
import type { StandHome } from "./stand.ts";

/** A session the workspace opens as a tab: its id and its file (generateSession's). */
export type TabSession = { id: string; path: string };

/** The home's workspace: these sessions' tabs, in order, in the stand's project. */
export function openTabs(home: StandHome, sessions: readonly TabSession[]): void {
  const file = new DocumentFile(WORKSPACE, home.layout.workspace, {
    report: (problem) => {
      throw new Error(`the stand's workspace: ${problem.problem}: ${problem.detail}`);
    },
  });
  file.write({ revision: 1, entries: sessions.map((session) => ({ kind: "session" as const, sessionId: session.id, sessionFile: session.path, cwd: home.project })) });
}
