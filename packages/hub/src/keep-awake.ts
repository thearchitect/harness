// Keep awake: the machine does not sleep while the hub works. Working is any of its agents (a
// subagent is one) not settled — a run going, its events waited for, a command of its own with a
// result running (a background process, `timeout_s: null`, does not hold the machine: a server would
// hold it forever). On by default (`hub.keepAwake`); held, the hub runs one child that keeps the
// system from idle sleep: macOS `caffeinate -i -w <hub>` (gone with the hub, whatever ends it),
// Linux `systemd-inhibit` where logind allows it; elsewhere (no logind: Fly, WSL, a container) it is
// unavailable, and said why. A lid closed without an external display still sleeps a Mac.

import { spawn, type ChildProcess } from "node:child_process";

export type KeepAwakeStatus = {
  enabled: boolean;
  /** Whether the machine is kept awake now. */
  held: boolean;
  available: boolean;
  /** Why it is unavailable. */
  reason?: string;
};

/** What the keep-awake logs: each change of holding, with why; a holder that ended on its own (`again`: started again). */
export type KeepAwakeEvent = { event: "keep_awake"; on: boolean; reason: string; pid?: number } | { event: "keep_awake_failed"; code: number | null; again: boolean };

/** What holds the machine: a child process that holds while it lives. */
export type Holder = { pid: number | undefined; stop: () => void; onExit: (listener: (code: number | null) => void) => void };

export type KeepAwakeOptions = {
  /** Starts the holding process (the platform's; a test's fake). */
  hold: (why: string) => Holder;
  /** Whether holding works here, and why not when it does not. */
  available: () => Promise<{ ok: true } | { ok: false; reason: string }>;
  log: (event: KeepAwakeEvent) => void;
  /** Its status changed (the hub tells its clients). */
  changed: () => void;
};

export class KeepAwake {
  private enabled = true;
  private working = 0;
  private holder: Holder | undefined;
  private availability: { ok: true } | { ok: false; reason: string } | undefined;
  /** A holder that ended on its own was started again once for this stretch of work (never in a loop). */
  private restarted = false;
  private stopped = false;

  private readonly options: KeepAwakeOptions;

  constructor(options: KeepAwakeOptions) {
    this.options = options;
    void options.available().then((availability) => {
      this.availability = availability;
      this.follow();
      options.changed();
    });
  }

  status(): KeepAwakeStatus {
    const available = this.availability?.ok !== false;
    return {
      enabled: this.enabled,
      held: this.holder !== undefined,
      available,
      ...(this.availability !== undefined && !this.availability.ok ? { reason: this.availability.reason } : {}),
    };
  }

  /** The setting: on or off. */
  setEnabled(enabled: boolean): void {
    if (enabled !== this.enabled) {
      this.enabled = enabled;
      this.follow();
      this.options.changed();
    } else {
      // as it is
    }
  }

  /** How many of the hub's agents work now. */
  setWorking(count: number): void {
    if (count !== this.working) {
      const was = this.working > 0;
      this.working = count;
      if (was !== count > 0) {
        this.restarted = false;
        this.follow();
      } else {
        // still working, or still not
      }
    } else {
      // the same
    }
  }

  /** The hub's end: nothing held any more. */
  stop(): void {
    this.stopped = true;
    this.follow();
  }

  private follow(): void {
    const wanted = !this.stopped && this.enabled && this.working > 0 && this.availability?.ok === true;
    if (wanted && this.holder === undefined) {
      this.start();
    } else if (!wanted && this.holder !== undefined) {
      const holder = this.holder;
      this.holder = undefined;
      holder.stop();
      this.options.log({ event: "keep_awake", on: false, reason: this.stopped ? "hub stops" : !this.enabled ? "turned off" : "nothing works" });
      this.options.changed();
    } else {
      // held as it should be, or not
    }
  }

  private start(): void {
    const holder = this.options.hold(`harness: ${this.working} agent${this.working === 1 ? "" : "s"} working`);
    this.holder = holder;
    this.options.log({ event: "keep_awake", on: true, reason: `${this.working} working`, ...(holder.pid !== undefined ? { pid: holder.pid } : {}) });
    holder.onExit((code) => {
      if (this.holder !== holder) {
        return; // stopped by the hub
      } else {
        this.holder = undefined;
        this.options.log({ event: "keep_awake_failed", code, again: !this.restarted });
        if (!this.restarted) {
          this.restarted = true;
          this.follow();
        } else {
          // ended twice in one stretch of work: not started again until the next
        }
        this.options.changed();
      }
    });
    this.options.changed();
  }
}

/**
 * HARNESS_KEEP_AWAKE=none: a hub that holds nothing however it works, shown as one that can (a
 * test stand's: the same rows on every machine, no machine kept awake by tests).
 */
const holdsNothing = (): boolean => process.env.HARNESS_KEEP_AWAKE === "none";

/** The platform's holder: a child process, stopped by SIGTERM. */
export function platformHold(why: string, hubPid: number = process.pid): Holder {
  if (holdsNothing()) {
    return { pid: undefined, stop: () => undefined, onExit: () => undefined };
  } else {
    // the platform's
  }
  const child: ChildProcess =
    process.platform === "darwin"
      ? spawn("caffeinate", ["-i", "-w", String(hubPid)], { stdio: "ignore" })
      : spawn("systemd-inhibit", ["--what=idle:sleep", "--mode=block", "--who=harness", `--why=${why}`, "sleep", "infinity"], { stdio: "ignore" });
  child.on("error", () => undefined); // its exit says it (onExit)
  return {
    pid: child.pid,
    stop: () => child.kill("SIGTERM"),
    onExit: (listener) => child.once("exit", (code) => listener(code)),
  };
}

/** Whether the platform's holder works here: macOS always; Linux when logind lets this user inhibit. */
export function platformAvailable(): Promise<{ ok: true } | { ok: false; reason: string }> {
  if (holdsNothing() || process.platform === "darwin") {
    return Promise.resolve({ ok: true });
  } else if (process.platform !== "linux") {
    return Promise.resolve({ ok: false, reason: `not on ${process.platform}` });
  } else {
    return new Promise((resolve) => {
      const probe = spawn("systemd-inhibit", ["--what=idle:sleep", "--mode=block", "--who=harness", "--why=harness: a check", "true"], { stdio: "ignore" });
      probe.on("error", () => resolve({ ok: false, reason: "no systemd-inhibit here (no logind)" }));
      probe.on("exit", (code) => resolve(code === 0 ? { ok: true } : { ok: false, reason: "logind does not let this user hold the machine awake" }));
    });
  }
}
