// A command's output as the model reads it, one object wherever it is told: a bash call's answer, a
// command task's end and its event past its expected time, output_get. Its fields are named as the
// model reads them (snake_case, whole words, units): the same object codemode receives, written as
// YAML for the model; `text` is a block of lines, each `<number> <stamp> <channel> <text>` — or, a
// task in a terminal, its screen's rows.

/** A command's state as its output tells it. */
export type OutputState = "running" | "done" | "failed" | "stopped" | "timed-out";

export type OutputView = {
  /** `b57`, `t12`, `<session>/t12`. */
  id: string;
  state: OutputState;
  exit_code?: number;
  /** The command in it that failed, as written (its verdict). */
  failed_command?: string;
  /** The signal that ended it, when one did. */
  signal?: string;
  /** Why its statuses are the shell's exit alone: not recorded. */
  statuses_not_recorded?: string;
  wall_time_seconds?: number;
  /** Its lines on the channels read by default (stdout, stderr, file). */
  line_count: number;
  line_count_by_channel: { stdout: number; stderr: number; file: number; shown: number };
  /** The numbers of the first and last line `text` holds. */
  first_line?: number;
  last_line?: number;
  /** The lines the asked selection holds; and those `text` holds (fewer: the answer's bound cut it). */
  selected_line_count?: number;
  returned_line_count?: number;
  /** A grep's matches in the selection. */
  match_count?: number;
  text?: string;
  /** The selection written whole into a file (`file: true`). */
  file?: { path: string; size_bytes: number; line_count: number };
  /** A task in a terminal: its screen. */
  screen?: { columns: number; rows: number; cursor_column: number; cursor_row: number; alternate_screen_shown: boolean };
  /** A screen's spans of style, by row. */
  styles?: string;
  /** A screen drawn into a picture. */
  image?: { path: string; size_bytes: number };
  /** wait_until_screen_matches: whether the screen showed a match (false: its program exited first). */
  screen_matched?: boolean;
  /** A task past its expected time: how long it is quiet, its lines of the last minutes, a word on its silence. */
  quiet_seconds?: number;
  recent_line_count?: number;
  note?: string;
};
