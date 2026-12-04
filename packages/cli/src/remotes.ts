// The client's remote hubs (~/.harness/client/remotes.json, 0600, the `remotes` document), by name:
// over the network (the hub's address and this device's token) or over SSH (`[user@]host[:port]` and
// the harness there). `harness connect` adds them, `harness remote list|remove` shows and removes
// them; the TUI connects to each.

import type { DocumentProblem } from "#protocol/documents/document.ts";
import { REMOTES } from "#protocol/documents/kinds.ts";
import { layoutOf } from "#protocol/layout.ts";
import { DocumentFile } from "#store/document-file.ts";

export type Remote = { name: string; url: string; token: string } | { name: string; ssh: string; command?: string };

function file(home: string, report: (problem: DocumentProblem) => void): DocumentFile<typeof REMOTES.schema> {
  return new DocumentFile(REMOTES, layoutOf(home).remotes, { report });
}

export function readRemotes(home: string, report: (problem: DocumentProblem) => void): Remote[] {
  return file(home, report).read().remotes;
}

/** Changes the remotes as they are now (another window may have added one). */
export function updateRemotes(home: string, report: (problem: DocumentProblem) => void, change: (remotes: Remote[]) => Remote[]): void {
  file(home, report).update((current) => ({ remotes: change(current.remotes) }));
}

/** Adds a remote, replacing one of the same name. */
export function addRemote(home: string, report: (problem: DocumentProblem) => void, remote: Remote): void {
  updateRemotes(home, report, (remotes) => [...remotes.filter((known) => known.name !== remote.name), remote]);
}
