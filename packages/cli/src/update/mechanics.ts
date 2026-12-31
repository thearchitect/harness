// The update of harness in the configuration that installed it, phase by phase, with no hub and no
// window: `harness update` runs these, the hub starts them as its children and follows their state
// (protocol/update-run.ts). Each phase is the recipe's command (the configuration's own: its
// package's `update`), run in its directory with its output kept in update/<phase>.log; its state
// goes to update/state.json, written here alone, as it changes. One update at a time: a second is
// refused while the first one's process lives (update/run.lock, judged as the hub's lock is).
//
// bump keeps the configuration's lock first (update/lock.saved): a cancel before the switch puts it
// back, a rollback after it; build `git add -A` first where the recipe says (a flake sees only what
// git tracks) and counts the derivations nix builds; switch applies what the build made (its last
// line, HARNESS_UPDATE_BUILT) — the hub, its agents and the windows restart with it. A bump that
// finds the revision that runs ends the update there: nothing built, the lock as it was, nothing to
// switch to (`outcome` "current").

import { spawn } from "node:child_process";
import { createWriteStream, existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { UPDATE_RUN } from "#protocol/documents/kinds.ts";
import { layoutOf } from "#protocol/layout.ts";
import { sameRevision, type PhaseState, type UpdatePhase, type UpdateRecipe, type UpdateRun } from "#protocol/update-run.ts";
import { copyAtomic } from "#store/atomic.ts";
import { DocumentFile } from "#store/document-file.ts";
import { createLock, lockIdentity, lockNonce, removeLock } from "#hub/lockfile.ts";

export class UpdateRefused extends Error {}

/** A failed phase's reason ends with its command's last lines. */
const REASON_LINES = 20;

export type UpdateOptions = {
  home: string;
  recipe: UpdateRecipe;
  /** The revision of harness that runs (its manifest's `harness`): a bump to it is up to date. */
  running: string;
  now?: () => number;
  /** Where a phase's output goes besides its log (a terminal running `harness update`). */
  echo?: (text: string) => void;
  /** Runs the switch on the terminal itself (sudo, Touch ID ask there). */
  terminal?: boolean;
};

/** The configuration's update: its state, its phases, one at a time. */
export class Update {
  private readonly options: UpdateOptions;
  private readonly file: DocumentFile<typeof UPDATE_RUN.schema>;
  private readonly dir: string;
  private readonly now: () => number;

  constructor(options: UpdateOptions) {
    this.options = options;
    this.dir = layoutOf(options.home).update;
    this.file = new DocumentFile(UPDATE_RUN, layoutOf(options.home).updateRun, { report: (problem) => process.stderr.write(`harness update: ${problem.detail}\n`) });
    this.now = options.now ?? Date.now;
  }

  state(): UpdateRun {
    return this.file.read() as UpdateRun;
  }

  /**
   * bump, then build: the update made ready (nothing running changes); or, when the bump found the
   * revision that runs, up to date: nothing built, the lock put back as it was.
   */
  async prepare(): Promise<"current" | "ready"> {
    await this.bump();
    const bumped = this.state();
    if (sameRevision(bumped.to, this.options.running)) {
      this.putLockBackIfChanged(bumped);
      // nothing to cancel or switch to: the lock kept is no longer the update's
      this.file.write({ phases: { ...(bumped.phases.bump !== undefined ? { bump: bumped.phases.bump } : {}) }, ...(bumped.from !== undefined ? { from: bumped.from } : {}), ...(bumped.to !== undefined ? { to: bumped.to } : {}), outcome: "current" });
      return "current";
    } else {
      await this.build();
      return "ready";
    }
  }

  /** The configuration's harness to the newest; its lock kept first. */
  async bump(): Promise<void> {
    await this.phase("bump", async () => {
      const lock = this.lockPath();
      const saved = join(this.dir, "lock.saved");
      if (existsSync(lock)) {
        copyAtomic(lock, saved);
      } else {
        // a configuration without a lock file: nothing to put back
      }
      const from = harnessRevision(lock);
      this.write((run) => ({ phases: { bump: run.phases.bump }, running: run.running, ...(existsSync(saved) ? { savedLock: saved } : {}), ...(from !== undefined ? { from } : {}) }));
      await this.exec("bump", this.options.recipe.bump);
      const to = harnessRevision(lock);
      this.write((run) => ({ ...run, ...(to !== undefined ? { to } : {}) }));
    });
  }

  /** The configuration built; what was made kept for the switch. */
  async build(): Promise<void> {
    await this.phase("build", async () => {
      if (this.options.recipe.stage === true && existsSync(join(this.options.recipe.dir, ".git"))) {
        await this.exec("build", "git add -A");
      } else {
        // not staged: not a git repository, or the recipe does not ask
      }
      const out = await this.exec("build", this.options.recipe.build, (line) => this.progress(line));
      const built = out.trim().split("\n").at(-1)?.trim() ?? "";
      this.write((run) => ({ ...run, ...(built !== "" ? { built } : {}) }));
    });
  }

  /** What the build made applied: harness restarts with it. */
  async switch(): Promise<void> {
    const ready = this.state();
    if (ready.phases.build?.state !== "done") {
      throw new UpdateRefused("nothing built to switch to: run harness update build first");
    } else {
      await this.phase("switch", async () => {
        await this.exec("switch", this.options.recipe.switch, undefined, { HARNESS_UPDATE_BUILT: ready.built ?? "" }, this.options.terminal === true);
      });
      // switched: what can be gone back to is the lock before the bump
      this.write((run) => ({ phases: run.phases, ...(run.savedLock !== undefined ? { savedLock: run.savedLock } : {}), ...(run.from !== undefined ? { rollbackTo: run.from, from: run.from } : {}), ...(run.to !== undefined ? { to: run.to } : {}) }));
    }
  }

  /** Before the switch: what runs stopped, the lock as it was before the bump; the update gone. */
  async cancel(): Promise<void> {
    const run = this.state();
    if (run.phases.switch?.state === "done" || run.running?.what === "switch") {
      throw new UpdateRefused("switched already: harness update rollback goes back");
    } else {
      if (run.running !== undefined && run.running.pid !== process.pid) {
        await stopped(run.running.pid);
      } else {
        // nothing runs
      }
      this.putLockBack(run);
      this.file.write({ phases: {} });
    }
  }

  /** After a switch: the lock as it was before the bump, built and switched to. */
  async rollback(): Promise<void> {
    const run = this.state();
    if (run.rollbackTo === undefined || run.savedLock === undefined) {
      throw new UpdateRefused("nothing to go back to: no update was switched to");
    } else {
      this.putLockBack(run);
      this.file.write({ phases: { bump: { state: "done", at: this.now() } }, ...(run.to !== undefined ? { from: run.to } : {}), to: run.rollbackTo });
      await this.build();
      await this.switch();
      this.file.write({ phases: {} }); // back where it was: nothing to go back to from there
    }
  }

  private putLockBack(run: UpdateRun): void {
    if (run.savedLock !== undefined && existsSync(run.savedLock)) {
      copyAtomic(run.savedLock, this.lockPath());
    } else {
      // no lock was kept
    }
  }

  /** The lock as it was before the bump, when the bump changed its bytes (another input's lock moved too). */
  private putLockBackIfChanged(run: UpdateRun): void {
    const lock = this.lockPath();
    if (run.savedLock === undefined || !existsSync(run.savedLock)) {
      // no lock was kept
    } else if (existsSync(lock) && readFileSync(run.savedLock).equals(readFileSync(lock))) {
      // the bump left it as it was
    } else {
      copyAtomic(run.savedLock, lock);
    }
  }

  private lockPath(): string {
    return this.options.recipe.lock ?? join(this.options.recipe.dir, "flake.lock");
  }

  /** One phase: refused while another update's process lives; its state as it goes. */
  private async phase(phase: UpdatePhase, work: () => Promise<void>): Promise<void> {
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const lock = join(this.dir, "run.lock");
    const own = `${process.pid} ${lockNonce()}`;
    if (!createLock(lock, own)) {
      const identity = lockIdentity(lock);
      const owner = identity !== undefined ? Number.parseInt(identity, 10) : Number.NaN;
      if (identity !== undefined && Number.isInteger(owner) && owner !== process.pid && alive(owner)) {
        throw new UpdateRefused(`an update runs already (pid ${owner}): harness update status`);
      } else {
        if (identity !== undefined) {
          removeLock(lock, identity); // its process is gone
        } else {
          // gone meanwhile
        }
        return this.phase(phase, work);
      }
    } else {
      // this update's own
    }
    try {
      this.setPhase(phase, { state: "running", at: this.now() }, { pid: process.pid, what: phase });
      await work();
      this.setPhase(phase, { state: "done", at: this.now() }, undefined);
    } catch (error) {
      this.setPhase(phase, { state: "failed", at: this.now(), reason: error instanceof Error ? error.message : String(error) }, undefined);
      throw error;
    } finally {
      removeLock(lock, own);
    }
  }

  private setPhase(phase: UpdatePhase, state: PhaseState, running: UpdateRun["running"]): void {
    this.write((run) => {
      const { running: _running, ...rest } = run;
      return { ...rest, phases: { ...run.phases, [phase]: { ...run.phases[phase], ...state, ...(state.state !== "failed" ? { reason: undefined } : {}) } }, ...(running !== undefined ? { running } : {}) };
    });
  }

  private write(change: (run: UpdateRun) => UpdateRun): void {
    const next = change(this.state());
    this.file.write(JSON.parse(JSON.stringify(next)) as typeof next);
  }

  /** nix's lines while it builds: "these N derivations will be built", then one "building '…'" each. */
  private progress(line: string): void {
    const planned = /these (\d+) derivations? will be built/.exec(line);
    const building = /^building '/.test(line.trim()) || /> building '/.test(line);
    if (planned !== null) {
      const total = Number(planned[1]);
      this.write((run) => ({ ...run, phases: { ...run.phases, build: { ...(run.phases.build ?? { state: "running", at: this.now() }), progress: { done: 0, total } } } }));
    } else if (building) {
      this.write((run) => {
        const progress = run.phases.build?.progress;
        return progress !== undefined ? { ...run, phases: { ...run.phases, build: { ...run.phases.build!, progress: { done: Math.min(progress.done + 1, progress.total), total: progress.total } } } } : run;
      });
    } else {
      // another line of the build
    }
  }

  /** The recipe's command in its directory: its output into the phase's log (and echoed); its stdout returned. */
  private exec(phase: UpdatePhase, command: string, line?: (text: string) => void, env: Record<string, string> = {}, terminal = false): Promise<string> {
    return new Promise((resolve, reject) => {
      const log = createWriteStream(join(this.dir, `${phase}.log`), { flags: "a", mode: 0o600 });
      log.write(`$ ${command}\n`);
      const child = spawn("sh", ["-c", command], { cwd: this.options.recipe.dir, env: { ...process.env, ...env }, stdio: terminal ? "inherit" : ["ignore", "pipe", "pipe"], detached: !terminal });
      // stopped (a cancel, the operator's ctrl+c): its command's whole group with it
      const stop = (): void => {
        try {
          process.kill(terminal ? child.pid! : -child.pid!, "SIGTERM");
        } catch {
          // ended meanwhile
        }
      };
      process.once("SIGTERM", stop);
      process.once("SIGINT", stop);
      let out = "";
      let partial = "";
      // the output's last lines: a failure's reason says what the command said last
      const last: string[] = [];
      const take = (chunk: Buffer, stdout: boolean): void => {
        const text = chunk.toString();
        log.write(text);
        this.options.echo?.(text);
        out += stdout ? text : "";
        partial += text;
        const lines = partial.split("\n");
        partial = lines.pop() ?? "";
        for (const each of lines) {
          line?.(each);
          last.push(each);
        }
        last.splice(0, Math.max(0, last.length - REASON_LINES));
      };
      child.stdout?.on("data", (chunk: Buffer) => take(chunk, true));
      child.stderr?.on("data", (chunk: Buffer) => take(chunk, false));
      child.on("error", (error) => {
        log.end();
        reject(error);
      });
      // its end once its output is all read (`exit` may come before the last of it: what a build made is its last line)
      child.on("close", (code, signal) => {
        process.off("SIGTERM", stop);
        process.off("SIGINT", stop);
        log.end(`\n[${signal ?? `exit ${code}`}]\n`);
        if (code === 0) {
          resolve(out);
        } else {
          const said = [...last, ...(partial !== "" ? [partial] : [])].slice(-REASON_LINES);
          reject(new Error([`${phase} failed (${signal ?? `exit ${code}`}); its log: ${join(this.dir, `${phase}.log`)}`, ...said].join("\n")));
        }
      });
    });
  }
}

/** harness's revision in a flake's lock (its node `harness`), short; undefined without one. */
export function harnessRevision(lock: string): string | undefined {
  try {
    const nodes = (JSON.parse(readFileSync(lock, "utf8")) as { nodes?: Record<string, { locked?: { rev?: string } }> }).nodes ?? {};
    return nodes.harness?.locked?.rev?.slice(0, 7);
  } catch {
    return undefined; // no lock, or not a flake's
  }
}

/** A process asked to stop (it stops its command's group itself: exec's stop), and its end. */
async function stopped(pid: number): Promise<void> {
  try {
    process.kill(pid, "SIGTERM");
  } catch {
    return; // ended meanwhile
  }
  // a process's end gives no event to another process: its pid is looked at until it is gone
  while (alive(pid)) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}
