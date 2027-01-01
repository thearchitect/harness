// A terminal's screen as it crosses processes (terminal/src/stream.ts): its snapshot, then the
// changes after it, numbered in one stream — what the program wrote, the size it was given, its
// exit. The session's terminal (hub) and a task in a terminal (agent) tell theirs alike; a client's
// copy keeps it by sequence (replica.ts).

/** A change of a terminal's screen, numbered: `seq` 1, 2, 3… within its stream. */
export type TtyChange = { seq: number } & ({ kind: "output"; data: string } | { kind: "resize"; cols: number; rows: number } | { kind: "exit"; code: number; signal?: string });

/** A terminal's screen as it is: ANSI with its history and the modes its program set, its size, the last change it includes. */
export type TtySnapshot = { screen: string; seq: number; cols: number; rows: number };
