// A Claude Code process: started in its own process group, its stream-json lines read as they come,
// messages and control requests written to its stdin. It stops with an interrupt (SIGTERM to its
// group when the interrupt is not answered in time) and ends with close(): stdin closed, SIGTERM to
// its group, SIGKILL after the grace period, resolved when it has exited. None outlives the agent:
// the agent's exit, however it exits, kills every one still running.

import { spawn as spawnProcess, type ChildProcess, type SpawnOptions } from "node:child_process";
import type { ClaudeInput, ClaudeOutput } from "#protocol/claude.ts";
import { systemClock, type Clock } from "#protocol/clock.ts";
import { LineDecoder } from "#protocol/framing.ts";

/** SIGKILL this long after SIGTERM; an interrupt without an answer falls back to SIGTERM after this long. */
export const STOP_GRACE_MS = 5_000;

export type Spawn = (command: string, args: string[], options: SpawnOptions) => ChildProcess;

/** Live Claude processes of this agent: killed when the agent's process exits however it exits. */
const groups = new Set<ChildProcess>();
let exitHooked = false;

function hookExit(): void {
  if (!exitHooked) {
    exitHooked = true;
    process.once("exit", () => {
      for (const child of groups) {
        signalGroup(child, "SIGKILL");
      }
    });
  } else {
    // hooked by an earlier start
  }
}

function signalGroup(child: ChildProcess, signal: NodeJS.Signals): void {
  try {
    if (child.pid !== undefined) {
      process.kill(-child.pid, signal);
    } else {
      child.kill(signal);
    }
  } catch {
    // the group is gone
  }
}

export type ClaudeExit = { code: number | null; signal: NodeJS.Signals | null; stderr: string };

export class ClaudeProcess {
  private readonly child: ChildProcess;
  private readonly clock: Clock;
  private readonly lineListeners = new Set<(line: ClaudeOutput) => void>();
  private readonly exitListeners = new Set<(exit: ClaudeExit) => void>();
  private readonly exit: Promise<void>;
  private stderr = "";
  private requests = 0;
  /** What its init said it can do (interrupt_receipt_v1 and others). */
  capabilities = new Set<string>();
  exited = false;

  constructor(command: string, args: string[], options: { cwd: string; env: Record<string, string | undefined>; spawn?: Spawn; clock?: Clock }) {
    hookExit();
    this.clock = options.clock ?? systemClock;
    this.child = (options.spawn ?? spawnProcess)(command, args, { cwd: options.cwd, env: options.env, detached: true, stdio: ["pipe", "pipe", "pipe"] });
    groups.add(this.child);
    const decoder = new LineDecoder();
    this.child.stdout?.on("data", (chunk: Buffer) => {
      for (const line of decoder.push(chunk)) {
        const parsed = ((): ClaudeOutput | undefined => {
          try {
            return JSON.parse(line) as ClaudeOutput;
          } catch {
            return undefined; // not a JSON line: Claude's stream has nothing else
          }
        })();
        if (parsed !== undefined) {
          if (parsed.type === "system" && parsed.subtype === "init") {
            this.capabilities = new Set(parsed.capabilities ?? []);
          } else {
            // not its init
          }
          for (const listener of this.lineListeners) {
            listener(parsed);
          }
        } else {
          // left out
        }
      }
    });
    this.child.stderr?.on("data", (chunk: Buffer) => {
      this.stderr = `${this.stderr}${String(chunk)}`.slice(-4000);
    });
    this.child.stdin?.on("error", () => undefined); // its end shows in exit
    this.exit = new Promise((resolve) => {
      this.child.on("exit", (code, signal) => {
        this.exited = true;
        groups.delete(this.child);
        for (const listener of this.exitListeners) {
          listener({ code, signal, stderr: this.stderr });
        }
        resolve();
      });
    });
  }

  onLine(listener: (line: ClaudeOutput) => void): () => void {
    this.lineListeners.add(listener);
    return () => this.lineListeners.delete(listener);
  }

  onExit(listener: (exit: ClaudeExit) => void): () => void {
    this.exitListeners.add(listener);
    return () => this.exitListeners.delete(listener);
  }

  write(input: ClaudeInput): void {
    if (!this.exited && this.child.stdin !== null && !this.child.stdin.destroyed) {
      this.child.stdin.write(`${JSON.stringify(input)}\n`);
    } else {
      throw new Error("Claude Code has exited");
    }
  }

  /** Stops the turn in flight: an interrupt request; SIGTERM to its group when it has not ended the turn after the grace period. */
  interrupt(turnEnded: () => boolean): void {
    if (this.exited) {
      return;
    } else if (this.capabilities.has("interrupt_receipt_v1")) {
      this.requests += 1;
      this.write({ type: "control_request", request_id: `harness-${this.requests}`, request: { subtype: "interrupt" } });
      const timer = this.clock.setTimeout(() => (!turnEnded() && !this.exited ? this.terminate() : undefined), STOP_GRACE_MS);
      void this.exit.then(() => this.clock.clearTimeout(timer));
    } else {
      this.terminate();
    }
  }

  /** SIGTERM to its process group; SIGKILL when it has not exited after the grace period. */
  private terminate(): void {
    signalGroup(this.child, "SIGTERM");
    const timer = this.clock.setTimeout(() => (this.exited ? undefined : signalGroup(this.child, "SIGKILL")), STOP_GRACE_MS);
    void this.exit.then(() => this.clock.clearTimeout(timer));
  }

  /** Ends the process: stdin closed, SIGTERM to its group, SIGKILL after the grace period; resolves when it has exited. */
  async close(): Promise<void> {
    if (!this.exited) {
      this.child.stdin?.end();
      this.terminate();
      await this.exit;
    } else {
      // gone already
    }
  }
}
