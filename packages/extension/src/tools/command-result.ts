// What the model is told of a command, one block wherever it is told: a bash call's answer, a
// command task's end, its event past its expected time, task_output. Its head (the status and
// time), the command that failed when one did, the whole log's path always (and the view's, when
// the command filtered its output), then the last lines of what the command showed, stamped
// (run.ts): at most ANSWER_LINES within ANSWER_CHARS. The rest is read from the log.

/** The lines of what the command showed that an answer gives, and the characters they may take. */
export const ANSWER_LINES = 20;
export const ANSWER_CHARS = 4000;

/** The largest stream a codemode script gets as a value (`stdout`, `stderr`); a larger one only as its log. */
export const STRUCTURED_STREAM_MAX_BYTES = 1024 * 1024;

/** A command's block, before it is text. */
export type CommandBlock = {
  head: string;
  failed?: { command: string; status: number };
  /** Why its statuses are the shell's exit alone: not recorded. */
  plain?: string;
  log: { path: string; lines: number };
  view?: { path: string; lines: number };
  /** More lines after the log's: the state of a running task (`silent for …`). */
  notes?: string[];
  lines: string[];
};

/** A command's time as the answer gives it: `2.4 s`. */
export function commandSeconds(ms: number): string {
  return `${(Math.max(0, ms) / 1000).toFixed(1)} s`;
}

function count(lines: number): string {
  return `${lines} ${lines === 1 ? "line" : "lines"}`;
}

/** The block as the model reads it. */
export function commandBlockText(block: CommandBlock): string {
  const head = [
    block.head,
    ...(block.failed !== undefined ? [`failed: ${block.failed.command} → exit ${block.failed.status}`] : []),
    ...(block.plain !== undefined ? [`statuses: the shell's exit only — ${block.plain}`] : []),
    `log: ${block.log.path} · ${count(block.log.lines)}${block.view !== undefined ? ` · shown: ${block.view.path} · ${count(block.view.lines)}` : ""}`,
    ...(block.notes ?? []),
  ];
  return block.lines.length > 0 ? `${head.join("\n")}\n\n${block.lines.join("\n")}` : head.join("\n");
}
