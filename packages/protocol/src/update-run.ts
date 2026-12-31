// An update of harness in the configuration that installed it, as `harness update` runs it
// (cli/src/update/): three phases — bump (the configuration's harness to the newest), build (the
// configuration built: nothing running changes), switch (the configuration applied: the hub and
// every window restart) — and a rollback (the configuration's lock as it was before the bump, built
// and applied). Its state is one document, ~/.harness/update/state.json, written by the update's
// process alone; the hub follows the file and tells its clients (hub_status `updateRun`), so the
// panel, the line above the field and `harness update status` show the same, whoever started it.
//
// The recipe is the configuration's: the package's `update` (nix/package.nix, harness.lib.update),
// in the bundle's manifest — the directory its commands run in and the command of each phase.

/** The configuration's way to update harness, as its package declares it. */
export type UpdateRecipe = {
  /** Where the commands run (the configuration's directory). */
  dir: string;
  bump: string;
  /** Its output's last line is what was built: the switch gets it as HARNESS_UPDATE_BUILT. */
  build: string;
  switch: string;
  /** The file kept before the bump and put back by a rollback (default `<dir>/flake.lock`). */
  lock?: string;
  /** `git add -A` in `dir` before the build, when it is a git repository (a flake sees only what git tracks). */
  stage?: boolean;
};

export const UPDATE_PHASES = ["bump", "build", "switch"] as const;
export type UpdatePhase = (typeof UPDATE_PHASES)[number];

export type PhaseState = {
  state: "running" | "done" | "failed";
  /** When it started (running) or ended. */
  at: number;
  /** Why it failed. */
  reason?: string;
  /** A build's derivations: built of those to build. */
  progress?: { done: number; total: number };
};

export type UpdateRun = {
  /** What runs now: its process and what it does (a phase, or a rollback's). */
  running?: { pid: number; what: UpdatePhase | "rollback" | "cancel" };
  phases: Partial<Record<UpdatePhase, PhaseState>>;
  /** harness's revision in the configuration before the bump and after it. */
  from?: string;
  to?: string;
  /** What the build made (the switch applies it). */
  built?: string;
  /**
   * The lock as it was before the bump (a copy beside the state): a cancel puts it back before the
   * switch, a rollback after it; `rollbackTo` names harness's revision in it once switched.
   */
  savedLock?: string;
  rollbackTo?: string;
  /** The bump found the revision that runs: nothing built, the lock as it was, nothing to switch to. */
  outcome?: "current";
};

export function initialUpdateRun(): UpdateRun {
  return { phases: {} };
}

/** Whether a prepared update waits for its switch: bumped and built, not switched. */
export function updateReady(run: UpdateRun): boolean {
  return run.phases.bump?.state === "done" && run.phases.build?.state === "done" && run.phases.switch === undefined && run.running === undefined;
}

/**
 * Whether an update was overtaken: harness was updated past it another way, so the revision the hub
 * runs (`running`: a commit; anything else tells nothing) is not the one it was bumped from. Only an
 * update that waits counts (nothing of it runs, not switched: a switch restarts the hub on its `to`).
 * It waits for nothing then: its switch would take harness back; the hub removes it when it starts.
 */
export function updateSuperseded(run: UpdateRun, running: string | undefined): boolean {
  if (!isCommit(running) || run.from === undefined) {
    return false;
  } else {
    return !sameRevision(run.from, running) && run.running === undefined && updateUnderway(run);
  }
}

/** Whether an update was started and not ended (cancel and switch end it; so does a bump that found the revision that runs). */
export function updateUnderway(run: UpdateRun): boolean {
  if (run.outcome === "current") {
    return false;
  } else {
    return run.running !== undefined || (run.phases.bump !== undefined && run.phases.switch?.state !== "done");
  }
}

/** Whether a revision is a commit (short or whole); a build of a working tree ("dev", "…-dirty") is none. */
export function isCommit(revision: string | undefined): revision is string {
  return revision !== undefined && /^[0-9a-f]{7,40}$/.test(revision);
}

/** Whether two revisions name the same commit (one the other's prefix); anything but commits is never the same. */
export function sameRevision(a: string | undefined, b: string | undefined): boolean {
  return isCommit(a) && isCommit(b) && (a.startsWith(b) || b.startsWith(a));
}
