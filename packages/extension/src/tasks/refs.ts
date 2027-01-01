// References of the model's tools, one grammar for every tool: a task or an event of this session
// (`t3`, `e12`) — or a command's output, a task's or a bash call's (`b57`) —, of one of its subagents (`t3/t1`: task `t1` of the subagent of task `t3`), or of
// any session of the hub (`<session>/t1`); a session by its id, a unique prefix of it (at least
// MIN_PREFIX characters), or the task of one of this session's subagents (`t3`: its session).

import type { SessionListItem } from "#protocol/hub.ts";

/** At least this many characters of a session's id name it, when no other session's id starts with them. */
export const MIN_PREFIX = 8;

/** What a task's or an event's reference names: one of this session's own, or of another session (a subagent's of `via`, or `session`'s). */
export type ItemRef = { kind: "own"; id: string } | { kind: "subagent"; via: string; id: string } | { kind: "session"; session: string; id: string };

const TASK_ID = /^t\d+$/;
const EVENT_ID = /^e\d+$/;
const OUTPUT_ID = /^[tb]\d+$/;

/** What each kind of item's reference takes: its own ids, and the forms its message names. */
const ITEMS = {
  task: { own: TASK_ID, forms: "a task (t3, t3/t1, <session>/t1)" },
  event: { own: EVENT_ID, forms: "an event (e12, t3/e2, <session>/e2)" },
  output: { own: OUTPUT_ID, forms: "a command's output (b57, t3, t3/t1, <session>/t1, <session>/b57)" },
} as const;

/** A task's (`t`), an event's (`e`) or a command's output's (`t`, `b`) reference read; a message saying what it takes when it is none. */
export function parseItemRef(ref: string, item: keyof typeof ITEMS): ItemRef {
  const own = ITEMS[item].own;
  const slash = ref.lastIndexOf("/");
  const head = slash >= 0 ? ref.slice(0, slash) : "";
  const id = slash >= 0 ? ref.slice(slash + 1) : ref;
  if (!own.test(id)) {
    throw new Error(`${ref}: not a reference of ${ITEMS[item].forms}`);
  } else if (slash < 0) {
    return { kind: "own", id };
  } else if (TASK_ID.test(head)) {
    return { kind: "subagent", via: head, id };
  } else if (head !== "") {
    return { kind: "session", session: head, id };
  } else {
    throw new Error(`${ref}: a session or a subagent's task before the "/"`);
  }
}

/**
 * The session a reference names among the hub's: its whole id, or a prefix of at least MIN_PREFIX
 * characters no other id starts with. A subagent's task (`t3`) is resolved by the caller first.
 */
export function findSession<S extends Pick<SessionListItem, "id">>(ref: string, sessions: readonly S[]): S {
  const exact = sessions.find((session) => session.id === ref);
  const matching = sessions.filter((session) => session.id.startsWith(ref));
  if (exact !== undefined) {
    return exact;
  } else if (ref.length < MIN_PREFIX) {
    throw new Error(`${ref}: a session by its id, or at least ${MIN_PREFIX} of its first characters (session_list lists the sessions)`);
  } else if (matching.length === 1 && matching[0] !== undefined) {
    return matching[0];
  } else if (matching.length === 0) {
    throw new Error(`no session ${ref} on this hub: session_list lists the sessions`);
  } else {
    throw new Error(`${ref} starts ${matching.length} sessions' ids: ${matching.map((session) => session.id).join(", ")}`);
  }
}

/** Whether a reference names a task of this session (`t3`): a subagent's task names its session. */
export function isTaskId(ref: string): boolean {
  return TASK_ID.test(ref);
}
