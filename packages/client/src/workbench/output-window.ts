// The window of a task's output shown: the lines in sight and OUTPUT_MARGIN lines above and below
// them, read by line from its hub's store of the session's output (output_lines), never all of it —
// whatever its length, opening it, its start, its end and a page are one read each, and a window let
// go (another task shown, or none) keeps nothing. What lies outside the lines held is a gap of the
// lines it stands for (estimated by their numbers), so the UIs' viewport (transcript-viewport.ts)
// scrolls the whole output by its total. No timer: the end is read on when the task's state tells
// more lines (its `outputLines`, told after they are committed), and only while the view follows the
// end; a view scrolled up keeps its place, its lines read again only when it comes near the edge of
// what is held. Reads are the planner's P0 (store/planner.ts): one in flight for the window.

import type { HubOps, OutputLine } from "#protocol/hub.ts";
import { errorFields, type Logger } from "#protocol/log.ts";
import { stampOf } from "#protocol/terminal-text.ts";
import type { Sight } from "../model/transcript-viewport.ts";
import type { OutputJob } from "../store/planner.ts";

/** The lines held above and below the lines in sight. */
export const OUTPUT_MARGIN = 300;
/** The lines taken for a screen before the view has told what it shows. */
const SCREEN_LINES = 100;
/** Fewer lines than this held beyond what is in sight, with more beyond them: read around the sight again. */
const NEAR = 100;

/**
 * A row of the output: a line (its stamp, channel and text as a terminal's line shows it), the
 * `→ <path>` row before a file's lines, or a gap of the lines not held (`lines`: how many it stands
 * for; `from`–`to`, the numbers, `to` exclusive). `at`: its place, the line's number.
 */
export type OutputRow =
  | { kind: "line"; key: string; at: number; stamp: string; channel: OutputLine["channel"]; text: string }
  | { kind: "path"; key: string; at: number; stamp: string; path: string }
  | { kind: "gap"; key: "above" | "below"; from: number; to: number; lines: number };

/** What a UI draws of a task's output: its rows; `loading` until the first read answers; the read's refusal, if it failed. */
export type TaskOutput = { key: string; rows: readonly OutputRow[]; loading: boolean; error: string | undefined };

type Args = HubOps["output_lines"]["args"];
type Result = HubOps["output_lines"]["result"];

/** A read: of the lines after those held (the end followed), or of a place (the rows held replaced). */
type Read = { args: Args; tail: boolean };

/** The rows of a task's output that has none to show yet (a timer's, a task not read). */
export function emptyOutput(key: string, loading: boolean): TaskOutput {
  return { key, rows: [], loading, error: undefined };
}

/** The lines held as text, a row a line (`<stamp> <text>`, a file's row `<stamp> → <path>`), the gaps left out: what a view shows of them, unwrapped. */
export function outputText(output: TaskOutput): string {
  return output.rows
    .flatMap((row) => (row.kind === "line" ? [`${row.stamp} ${row.text}`] : row.kind === "path" ? [`${row.stamp} → ${row.path}`] : []))
    .join("\n");
}

/** The rows of lines held between the gaps they leave: a file's lines after the row naming it. */
function rowsOf(held: readonly OutputLine[], above: { to: number; lines: number } | undefined, below: { from: number; to: number; lines: number } | undefined): OutputRow[] {
  const rows: OutputRow[] = [];
  if (above !== undefined) {
    rows.push({ kind: "gap", key: "above", from: 1, to: above.to, lines: above.lines });
  } else {
    // from the first line
  }
  let path: string | undefined;
  for (const line of held) {
    const stamp = stampOf(line.ms);
    if (line.channel === "file" && line.path !== path) {
      rows.push({ kind: "path", key: `p${line.n}`, at: line.n, stamp, path: line.path ?? "" });
    } else {
      // the same file's, or no file's
    }
    path = line.channel === "file" ? line.path : undefined;
    rows.push({ kind: "line", key: String(line.n), at: line.n, stamp, channel: line.channel, text: line.text });
  }
  if (below !== undefined) {
    rows.push({ kind: "gap", key: "below", from: below.from, to: below.to, lines: below.lines });
  } else {
    // to the last line
  }
  return rows;
}

export class OutputWindow {
  /** The task's place in the window (screen.ts taskKey); its hub; the session whose store holds it and its id there. */
  readonly key: string;
  readonly hub: string;
  readonly session: string;
  readonly ref: string;
  private readonly request: (args: Args) => Promise<Result>;
  private readonly changed: () => void;
  private readonly log: () => Logger;

  /** The lines held, in their numbers' order, and the numbers they hold every line of (`to` exclusive). */
  private held: OutputLine[] = [];
  private from = 1;
  private to = 1;
  /** The number after the command's last line, and its lines shown, as the last answer had them. */
  private end = 1;
  private total = 0;
  /** Its lines as the task's state tells them (committed). */
  private told = 0;
  private known = false;
  private error: string | undefined;
  private sight: Sight | undefined;
  /** The last read sent: the same is never sent twice in a row. */
  private asked: string | undefined;
  private reading = false;
  private released = false;
  private shown: TaskOutput | undefined;

  constructor(options: { key: string; hub: string; session: string; ref: string; request: (args: Args) => Promise<Result>; changed: () => void; log: () => Logger }) {
    this.key = options.key;
    this.hub = options.hub;
    this.session = options.session;
    this.ref = options.ref;
    this.request = options.request;
    this.changed = options.changed;
    this.log = options.log;
  }

  /** What the UIs draw: the same value until something of it changes. */
  view(): TaskOutput {
    if (this.shown === undefined) {
      this.shown = { key: this.key, rows: this.rows(), loading: !this.known && this.error === undefined, error: this.error };
    } else {
      // as drawn
    }
    return this.shown;
  }

  /** The task's lines as its state tells them: more than held, at the end, is read on while the view follows it. */
  tell(lines: number): void {
    if (lines !== this.told) {
      this.told = lines;
      this.shown = undefined; // the gap below stands for more
    } else {
      // told already
    }
  }

  /** What the view shows, in lines' numbers (a UI tells it after its frame): whether it changed. */
  see(sight: Sight): boolean {
    const before = this.sight;
    if (before !== undefined && before.from === sight.from && before.to === sight.to && before.following === sight.following) {
      return false;
    } else {
      this.sight = sight;
      this.shown = before?.following !== sight.following ? undefined : this.shown; // the gap below follows where the view is
      return true;
    }
  }

  /** The window let go: nothing more is read, an answer on its way is dropped. */
  release(): void {
    this.released = true;
    this.held = [];
  }

  /** The read the window waits on now (the planner's P0), or none. */
  urgent(): OutputJob[] {
    const read = this.reading || this.released ? undefined : this.next();
    const asked = read !== undefined ? JSON.stringify(read.args) : undefined;
    if (read === undefined || asked === this.asked) {
      return []; // nothing to read, or read already and nothing changed since
    } else {
      return [{ hub: this.hub, key: this.key, step: () => this.step(read, asked) }];
    }
  }

  private next(): Read | undefined {
    const sight = this.sight;
    const screen = sight !== undefined && sight.to >= sight.from ? sight.to - sight.from + 1 : SCREEN_LINES;
    const count = screen + OUTPUT_MARGIN;
    const following = sight === undefined || sight.following;
    if (!this.known) {
      return { args: this.args("end", count), tail: false };
    } else if (following && this.to < this.end) {
      return { args: this.args("end", count), tail: false }; // taken to the end from elsewhere
    } else if (following && this.told > this.total) {
      return { args: this.args(this.to, count), tail: true };
    } else if (following || sight === undefined) {
      return undefined; // at the end, all of it held
    } else {
      const above = this.held.filter((line) => line.n < sight.from).length;
      const below = this.held.filter((line) => line.n > sight.to).length;
      // the lines told since the last read are read only once the view reaches them: scrolled up, it reads nothing for them
      const nearAbove = this.from > 1 && above < NEAR;
      const nearBelow = (this.to < this.end && below < NEAR) || (this.told > this.total && sight.to >= this.to);
      if (nearAbove || nearBelow) {
        return { args: this.args(Math.max(1, sight.from), count, OUTPUT_MARGIN), tail: false };
      } else {
        return undefined; // what is in sight has its margins
      }
    }
  }

  private args(from: number | "end", count: number, before?: number): Args {
    return { session: this.session, ref: this.ref, from, count, ...(before !== undefined ? { before } : {}) };
  }

  private async step(read: Read, asked: string | undefined): Promise<void> {
    this.reading = true;
    this.asked = asked;
    try {
      const result = await this.request(read.args);
      if (this.released) {
        return; // let go meanwhile
      } else {
        this.take(read, result);
      }
    } catch (error) {
      this.log().warn("output_lines_failed", { hub: this.hub, session: this.session, ref: this.ref, ...errorFields(error) });
      this.error = error instanceof Error ? error.message : String(error);
    } finally {
      this.reading = false;
      this.shown = undefined;
    }
    if (!this.released) {
      this.changed();
    } else {
      // nobody shows it
    }
  }

  private take(read: Read, result: Result): void {
    this.known = true;
    this.error = undefined;
    this.end = result.end;
    this.total = result.total;
    if (read.tail && result.from <= this.to) {
      // the lines after those held: the end followed keeps a screen and the margin above it
      const added = result.lines.filter((line) => line.n >= this.to);
      const kept = [...this.held, ...added];
      const room = (this.sight !== undefined && this.sight.to >= this.sight.from ? this.sight.to - this.sight.from + 1 : SCREEN_LINES) + OUTPUT_MARGIN;
      this.held = kept.length > room ? kept.slice(kept.length - room) : kept;
      this.from = kept.length > room ? (this.held[0]?.n ?? this.from) : this.from;
      this.to = result.to;
    } else {
      this.held = result.lines;
      this.from = result.from;
      this.to = result.to;
    }
  }

  /**
   * The rows: the gap above what is held, its lines, the gap below — of the lines after them, and of
   * those told since while the view is elsewhere (at the end they are read on: no gap stands for them).
   */
  private rows(): OutputRow[] {
    const perNumber = this.end > 1 ? this.total / (this.end - 1) : 1;
    const aboveLines = this.from > 1 ? Math.max(1, Math.round((this.from - 1) * perNumber)) : 0;
    const belowLines = Math.max(0, Math.max(this.told, this.total) - aboveLines - this.held.length);
    const following = this.sight === undefined || this.sight.following;
    const above = this.from > 1 ? { to: this.from, lines: aboveLines } : undefined;
    const below = this.known && (this.to < this.end || (belowLines > 0 && !following)) ? { from: this.to, to: Math.max(this.end, this.to + 1), lines: Math.max(1, belowLines) } : undefined;
    return rowsOf(this.held, above, below);
  }
}
