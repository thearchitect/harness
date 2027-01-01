// Error codes every harness endpoint answers with. A code names what the peer can act on; the
// message says the rest for a human.

export const ERROR_CODES = [
  "unauthorized",
  "forbidden",
  "not_found",
  "version_mismatch",
  "session_locked",
  "invalid_record",
  "agent_failed",
  /** A wait on an agent that exited before it answered: the hub answers what it held for it (an attach), the client fails its calls to it. */
  "agent_gone",
  /** A change made from a value another client changed meanwhile (settings_set ifRevision, workspace_draft_set base). */
  "conflict",
  /** A draft open in a prompt editor: written when the editor closes, by no client meanwhile (workspace_draft_set). */
  "draft_locked",
  /** A stored session whose folder is gone (moved, removed): it goes on only forked into another (session_fork). */
  "folder_gone",
  /** Nothing listens on the loopback port a sign-in's way back names (callback_relay). */
  "not_listening",
  /** An operation this hub cannot do on its machine (permissions_request where it is not macOS). */
  "unsupported",
  /** A journal read under a generation its file no longer has (journal_read): `generation` names the file's. */
  "generation_changed",
  "internal",
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

/** `generation`: the journal's generation now (generation_changed). */
export type ProtocolError = { code: ErrorCode; message: string; generation?: string };

export function protocolError(code: ErrorCode, message: string): ProtocolError {
  return { code, message };
}

/** An Error carrying a protocol code, thrown inside endpoints and turned into a response. */
export class HarnessError extends Error {
  readonly code: ErrorCode;
  /** What the code names besides its message (generation_changed: the journal's generation now). */
  readonly generation: string | undefined;

  constructor(code: ErrorCode, message: string, details?: { generation?: string }) {
    super(message);
    this.code = code;
    this.generation = details?.generation;
  }
}

export function toProtocolError(error: unknown): ProtocolError {
  if (error instanceof HarnessError) {
    return { code: error.code, message: error.message, ...(error.generation !== undefined ? { generation: error.generation } : {}) };
  } else if (error instanceof Error) {
    return { code: "internal", message: error.message };
  } else {
    return { code: "internal", message: String(error) };
  }
}
