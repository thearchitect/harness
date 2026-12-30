// The watchdog of a test process: a hang is caught by silence, never by a duration. No test waits
// for time (AGENTS.md, the testing skill): a wait has no deadline of its own, and a machine under
// load only makes a test slower. What fails a wait is the system under test falling silent — no
// new record in its logs, no request to a fake — while the wait is open. What repeats on a clock is
// no progress: a record told before, a window's frame (its clock redraws it), a process's CPU (a
// loop that spins) are no step toward what the test awaits. Silence is counted in ticks of this process's
// own timer, not on a clock: a test process starved by the load ticks less, so the bound stretches.
//
// Every wait of the testkit registers here (`until`, the drivers' waits, `watched` for a page's or
// a client's own promise): what it waits for and where the test waits. The parties of a stand (its
// hub's home, its windows, its pages) tell their progress and describe themselves. Silence is
// counted while a wait is open or a party is up: a test awaiting a promise of its own (a page's
// click, a request) hangs as surely as one in `until`. When the silence reaches its bound, every
// open wait fails with one report — what was awaited and where, what each party did last, the
// processes and their state — and the parties let go of what the test may wait on outside the
// registry (a page closes, a hub stops), so the test fails at once, with why.
//
// Once a test file's tests are over (`ending`, file-end.ts), its process should end by itself: the
// ticks go on without holding it, and a process that lives on in silence for the same bound is a
// hang of its own — something of the product or the test (a timer, a socket, a child) holds it. A
// party still up then (a window a failed teardown never stopped) is part of that hang: it is told
// and let go, and the file's end fails the process — never a report repeated while nothing ends.

import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { relative } from "node:path";

/**
 * Ticks of silence that make a hang: more than the longest a part of the product works without a
 * word by its own limit (a browser call's 100 s, an MCP request's 120 s), so the product decides
 * first and its decision is what the test sees; a hang is told a minute after.
 */
export const SILENT_TICKS = 180;
/** A tick of the watchdog's own timer. */
const TICK_MS = 1000;

/** A part of the system under test: its progress (anything that changes when it does something) and how it looks. */
export type Party = {
  name: string;
  progress(): string | number;
  /** For the report: its last records, its screen. */
  describe?(): string;
  /** The watchdog fired: let go of waits outside the registry (close a page). */
  onHang?(): void;
};

/** A wait failed by the watchdog: its message is the report. */
export class HangError extends Error {}

type Wait = { what: string; where: string; reject(error: Error): void };

/** The ticks running: their stop, and whether they hold the process alive. */
export type Ticks = { stop(): void; hold(alive: boolean): void };

export type WatchdogOptions = {
  silentTicks?: number;
  /** The processes for the report. */
  processes?: () => string;
  /**
   * Starts the ticks; returns their stop and whether they keep the process alive. Default: this
   * process's timer, holding the process while a wait is open (it is met, or the watchdog fails it).
   */
  ticks?: (tick: () => void) => Ticks;
  /** Off: no tick starts (the stand host of `harness-test up`, whose stand waits for a person); asked at each start. */
  enabled?: () => boolean;
  /** Where a hang no wait carries is told: this process's stderr, which the test runner shows. */
  tell?: (report: string) => void;
};

export class Watchdog {
  private readonly waits = new Set<Wait>();
  private readonly parties = new Set<Party>();
  private silentTicks: number;
  private readonly processes: () => string;
  private readonly ticks: (tick: () => void) => Ticks;
  private running: Ticks | undefined;
  private readonly enabled: () => boolean;
  private readonly tell: (report: string) => void;
  /** The test file's tests are over: who is told when its process lives on in silence (with the parties still up). */
  private end: ((silence: number, parties: string[]) => void) | undefined;
  private silence = 0;
  private lastProgress = "";

  constructor(options: WatchdogOptions = {}) {
    this.silentTicks = options.silentTicks ?? SILENT_TICKS;
    this.enabled = options.enabled ?? (() => true);
    this.tell = options.tell ?? ((report) => void process.stderr.write(`[watchdog] ${report}\n`));
    this.processes = options.processes ?? descendantsTable;
    this.ticks =
      options.ticks ??
      ((tick) => {
        const timer = setInterval(tick, TICK_MS);
        timer.unref();
        return { stop: () => clearInterval(timer), hold: (alive) => void (alive ? timer.ref() : timer.unref()) };
      });
  }

  /** Another bound of silence (a test of the watchdog in a scenario: a hang told in seconds). */
  bound(silentTicks: number): void {
    this.silentTicks = silentTicks;
  }

  /** A party of the system under test, until the returned call lets it go. */
  watch(party: Party): () => void {
    this.parties.add(party);
    this.ticking();
    return () => {
      this.parties.delete(party);
      this.ticking();
    };
  }

  /** `work` as a registered wait: its own outcome, or a HangError when the system falls silent first. */
  wait<T>(work: Promise<T>, what: string): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const wait: Wait = { what, where: callSite(), reject };
      this.open(wait);
      work.then(
        (value) => {
          this.close(wait);
          resolve(value);
        },
        (error: unknown) => {
          this.close(wait);
          reject(error);
        },
      );
    });
  }

  /**
   * The test file's tests are over: its process should end by itself. The ticks go on without
   * holding it; if it lives on in silence for the bound, `hung` is told (with the ticks of silence
   * and the parties still up, each described before it lets go).
   */
  ending(hung: (silence: number, parties: string[]) => void): void {
    this.end = hung;
    this.ticking();
  }

  /** One tick: the silence grows unless something progressed; at its bound, the open waits fail (or, the tests over, the process lives on). */
  tick(): void {
    if (this.waits.size === 0 && this.parties.size === 0 && this.end === undefined) {
      this.silence = 0; // nothing waits, nothing runs: silence is no hang
    } else if (this.progressed()) {
      this.silence = 0;
    } else {
      this.silence += 1;
      if (this.silence < this.silentTicks) {
        // silent, within the bound
      } else if (this.end !== undefined && this.waits.size === 0) {
        // the tests are over and nothing awaits: what lives on is the file's hang, a party left up among it
        const silence = this.silence;
        this.silence = 0;
        const parties = this.described();
        for (const party of [...this.parties]) {
          safely(() => party.onHang?.(), undefined);
        }
        this.end(silence, parties);
      } else {
        this.fire();
      }
    }
  }

  /** The waits open now (what and where), for a report written elsewhere. */
  openWaits(): { what: string; where: string }[] {
    return [...this.waits].map(({ what, where }) => ({ what, where }));
  }

  private open(wait: Wait): void {
    this.waits.add(wait);
    this.ticking();
  }

  private close(wait: Wait): void {
    this.waits.delete(wait);
    this.ticking();
  }

  /** Ticks while a wait is open or a party is up; silence is counted from their start. */
  private ticking(): void {
    const needed = (this.waits.size > 0 || this.parties.size > 0 || this.end !== undefined) && this.enabled();
    if (needed && this.running === undefined) {
      this.silence = 0;
      this.lastProgress = this.fingerprint();
      this.running = this.ticks(() => this.tick());
    } else if (!needed && this.running !== undefined) {
      this.running.stop();
      this.running = undefined;
    } else {
      // as it is
    }
    // an open wait holds the process: what it waits for may come from a source that holds nothing (a
    // file watch); the ticks of a file's end never do: a process free to end ends
    this.running?.hold(this.waits.size > 0);
  }

  private fingerprint(): string {
    return [...this.parties].map((party) => `${party.name}=${String(safely(() => party.progress(), "?"))}`).join("\n");
  }

  private progressed(): boolean {
    const progress = this.fingerprint();
    const changed = progress !== this.lastProgress;
    this.lastProgress = progress;
    return changed;
  }

  private fire(): void {
    const report = this.report();
    this.lastReport = report;
    const waits = [...this.waits];
    this.waits.clear();
    this.silence = 0;
    for (const wait of waits) {
      wait.reject(new HangError(report));
    }
    for (const party of [...this.parties]) {
      safely(() => party.onHang?.(), undefined);
    }
    if (waits.length === 0) {
      // the test awaits something of its own: the parties let it go; the report goes where the runner shows it
      this.tell(report);
    } else {
      // the waits carry it
    }
    this.ticking();
  }

  /** The report of the last hang, for a step's report written after its failure. */
  lastReport: string | undefined;

  /** Each party up, as it tells itself. */
  private described(): string[] {
    return [...this.parties].map((party) => `--- ${party.name}\n${safely(() => party.describe?.() ?? "(nothing to tell)", "(it could not tell)")}`);
  }

  private report(): string {
    const waits = this.waits.size > 0 ? [...this.waits].map((wait) => `  ${wait.what}\n    at ${wait.where}`) : ["  an await of the test's own (outside the testkit's waits): its stack is in the failure"];
    const parties = this.described();
    return [
      `the system under test fell silent for ${this.silence} ticks: no new record, no request`,
      "waiting for:",
      ...waits,
      ...parties,
      "--- the processes",
      safely(() => this.processes(), "(not listed)"),
    ].join("\n");
  }
}

/** The test process's watchdog; off in the stand host of `harness-test up` (scenario.ts), where a person looks between steps. */
export const watchdog = new Watchdog({ enabled: () => process.env.HARNESS_TEST_HOST !== "1" });

/** A promise of a page, a client or a process as a registered wait (`what`: what it waits for). */
export function watched<T>(work: Promise<T>, what: string): Promise<T> {
  return watchdog.wait(work, what);
}

function safely<T>(read: () => T, otherwise: T): T {
  try {
    return read();
  } catch {
    return otherwise;
  }
}

/** Where the test waits: its test file's frame, else the first frame of a file outside the testkit. */
function callSite(): string {
  const locations = (new Error().stack ?? "")
    .split("\n")
    .slice(1)
    .map((line) => /\(?((?:file:\/\/)?\/[^()]+:\d+:\d+)\)?\s*$/.exec(line.trim())?.[1]?.replace(/^file:\/\//, ""))
    .filter((location): location is string => location !== undefined);
  const location = locations.find((path) => /\.test\.ts:\d+/.test(path)) ?? locations.find((path) => !path.includes("/packages/testkit/src/")) ?? locations[0] ?? "(unknown)";
  return relative(process.cwd(), location);
}

type Proc = { pid: number; ppid: number; line: string };

/** Every process of the system, with its parent, its state and its CPU time (for the report). */
function processList(): Proc[] {
  if (process.platform === "linux") {
    const procs: Proc[] = [];
    for (const name of readdirSync("/proc")) {
      if (/^\d+$/.test(name)) {
        const stat = safely(() => readFileSync(`/proc/${name}/stat`, "utf8"), "");
        // pid (comm) state ppid … utime stime: comm may hold spaces and parentheses, the rest follows its last ")"
        const close = stat.lastIndexOf(")");
        if (close !== -1) {
          const fields = stat.slice(close + 2).split(" ");
          const ticks = Number(fields[11] ?? 0) + Number(fields[12] ?? 0);
          const comm = stat.slice(stat.indexOf("(") + 1, close);
          procs.push({ pid: Number(name), ppid: Number(fields[1] ?? 0), line: `${name} ${fields[1] ?? "?"} ${fields[0] ?? "?"} ${ticks * 10}ms ${comm}` });
        } else {
          // gone while read
        }
      } else {
        // not a process
      }
    }
    return procs;
  } else {
    // the columns macOS gives a sandboxed process (its state and memory need an entitlement)
    const listed = spawnSync("ps", ["-A", "-o", "pid=,ppid=,pcpu=,etime=,command="], { encoding: "utf8" });
    return (listed.stdout ?? "")
      .split("\n")
      .map((line) => /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(\S+)\s+(.*)$/.exec(line))
      .filter((match): match is RegExpExecArray => match !== null)
      .map((match) => ({ pid: Number(match[1]), ppid: Number(match[2]), line: `${match[1]} ${match[2]} ${match[3]}% ${match[4]} ${(match[5] ?? "").slice(0, 160)}` }));
  }
}

function descendants(): Proc[] {
  const procs = processList();
  const below = new Set([process.pid]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const proc of procs) {
      if (!below.has(proc.pid) && below.has(proc.ppid)) {
        below.add(proc.pid);
        grew = true;
      } else {
        // known, or not ours
      }
    }
  }
  return procs.filter((proc) => proc.pid !== process.pid && below.has(proc.pid));
}

/** The processes below this one, a line each (for a report). */
export function descendantsTable(): string {
  const procs = descendants();
  return procs.length > 0 ? [process.platform === "linux" ? "pid ppid state cpu command" : "pid ppid cpu elapsed command", ...procs.map((proc) => proc.line)].join("\n") : "(none)";
}
