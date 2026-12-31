// The update of a hub's harness as every client shows it (hub/updates.ts, protocol/update-run.ts):
// the panel's UPDATE tab and the line over the field while an update is underway. A run harness was
// updated past another way (superseded: bumped from another revision than the hub runs) is no
// update underway: no line, no colour of the tab, no rows of its phases; nor is one that found the
// revision the hub runs (up to date: its start row names it).
// Pure: what the hub's status says, drawn as rows; Workbench acts on them.
//
// Every row fits the panel's row (panel-size.ts) with its hint: a hint grows only by the counts it
// carries (a build's derivations up to 9999/9999, two-digit agents).

import type { BundleNews, HubStatus } from "#protocol/hub.ts";
import { sameRevision, updateReady, updateSuperseded, updateUnderway, type PhaseState, type UpdatePhase, type UpdateRun } from "#protocol/update-run.ts";

export type UpdateRowId = "update" | "update.bump" | "update.build" | "update.switch" | "update.retry" | "update.cancel" | "update.rollback";

export type UpdateRow = { id: UpdateRowId; label: string; hint: string; tone?: "error" | "accent"; disabled?: boolean };

export type UpdateView = {
  /** The hub's status (none yet: it did not tell). */
  status: HubStatus | undefined;
  /** Its agents working now (a switch stops them). */
  working: number;
};

/** The update the hub's configuration has underway, not superseded. */
function underway(status: HubStatus | undefined): UpdateRun | undefined {
  const update = status?.updateRun;
  return update !== undefined && update.recipe && updateUnderway(update.run) && !updateSuperseded(update.run, update.revision) ? update.run : undefined;
}

/** The section's rows. */
export function updateRows(view: UpdateView): UpdateRow[] {
  const update = view.status?.updateRun;
  const run = underway(view.status);
  if (update === undefined || !update.recipe) {
    // an earlier hub, or a configuration that updates harness its own way
    return [{ id: "update", label: "update", hint: "by your config" }];
  } else if (run !== undefined) {
    return underwayRows(run, view.working);
  } else {
    return [startRow(view.status?.update, update), ...(update.run.rollbackTo !== undefined ? [{ id: "update.rollback" as const, label: "rollback", hint: `to ${update.run.rollbackTo}` }] : [])];
  }
}

/**
 * The row that starts an update: its news first; an update that found the revision the hub runs
 * names it (no tone: it asks nothing), until the hub runs another.
 */
function startRow(news: BundleNews | undefined, update: NonNullable<HubStatus["updateRun"]>): UpdateRow {
  if (news !== undefined && news.commits > 0) {
    return { id: "update", label: "update", hint: `${news.commits} new`, tone: "accent" };
  } else if (update.run.outcome === "current" && sameRevision(update.run.to, update.revision)) {
    return { id: "update", label: "update", hint: `${update.run.to} is up to date` };
  } else {
    return { id: "update", label: "update", hint: "up to date" };
  }
}

/** An update underway: its phases, then what can be done now (retry a failed one, cancel before the switch). */
function underwayRows(run: UpdateRun, working: number): UpdateRow[] {
  const bump = run.phases.bump;
  const build = run.phases.build;
  const failed = (["bump", "build", "switch"] as const).find((phase) => run.phases[phase]?.state === "failed");
  const rows: UpdateRow[] = [phaseRow("bump", bump, bump?.state === "done" ? `${run.from ?? "?"} → ${run.to ?? "?"}` : "running"), phaseRow("build", build, buildHint(build)), switchRow(run, working)];
  if (failed !== undefined) {
    rows.push({ id: "update.retry", label: "retry", hint: `from ${failed}` });
  } else {
    // nothing to retry
  }
  if (run.phases.switch === undefined || run.phases.switch.state === "failed") {
    rows.push({ id: "update.cancel", label: "cancel", hint: run.from !== undefined ? `back to ${run.from}` : "the update" });
  } else {
    // switching: past cancelling
  }
  return rows;
}

function phaseRow(phase: "bump" | "build", state: PhaseState | undefined, hint: string): UpdateRow {
  const id = `update.${phase}` as const;
  if (state === undefined) {
    return { id, label: `○ ${phase}`, hint, disabled: true };
  } else if (state.state === "failed") {
    return { id, label: `✗ ${phase}`, hint: "failed · log", tone: "error" };
  } else if (state.state === "running") {
    return { id, label: `◐ ${phase}`, hint };
  } else {
    return { id, label: `✓ ${phase}`, hint };
  }
}

function buildHint(build: PhaseState | undefined): string {
  if (build === undefined) {
    return "after bump";
  } else if (build.progress !== undefined) {
    return `${build.progress.done}/${build.progress.total}`;
  } else {
    return build.state === "done" ? "built" : "running";
  }
}

function switchRow(run: UpdateRun, working: number): UpdateRow {
  const state = run.phases.switch;
  if (state?.state === "failed") {
    return { id: "update.switch", label: "✗ switch", hint: "failed · log", tone: "error" };
  } else if (state?.state === "running") {
    return { id: "update.switch", label: "◐ switch", hint: "running" };
  } else if (updateReady(run)) {
    return { id: "update.switch", label: "● switch", hint: working > 0 ? `stops ${working} agent${working === 1 ? "" : "s"}` : "no agents working", tone: "error" };
  } else {
    return { id: "update.switch", label: "○ switch", hint: "after build", disabled: true };
  }
}

/**
 * Whether the update asks for the operator, in the level of its line over the field (the panel's tab
 * takes its colour): `error` failed, `warning` ready for its switch; none: it asks nothing.
 */
export function updateAsks(status: HubStatus | undefined): "warning" | "error" | undefined {
  const level = updateStatusLine("", status)?.level;
  return level === "warning" || level === "error" ? level : undefined;
}

/** The phase whose failure a row shows (its reason is what Enter shows). */
export function failedPhase(run: UpdateRun, id: UpdateRowId): UpdatePhase | undefined {
  const phase = id === "update.bump" ? "bump" : id === "update.build" ? "build" : id === "update.switch" ? "switch" : undefined;
  return phase !== undefined && run.phases[phase]?.state === "failed" ? phase : undefined;
}

/**
 * The line over the field while a hub's update is underway (no dismissing it: it goes with the
 * update): building, ready for its switch, failed; how to its row in the panel.
 */
export function updateStatusLine(hub: string, status: HubStatus | undefined): { level: "info" | "warning" | "error"; text: string } | undefined {
  const run = underway(status);
  if (run === undefined) {
    return undefined;
  } else {
    const failed = (["bump", "build", "switch"] as const).find((phase) => run.phases[phase]?.state === "failed");
    if (failed !== undefined) {
      return { level: "error", text: `✗ hub ${hub}: update failed at ${failed} · /panel update` };
    } else if (updateReady(run)) {
      return { level: "warning", text: `● hub ${hub}: update ready, harness ${run.to ?? "?"} · /panel update` };
    } else {
      const progress = run.phases.build?.progress;
      const doing = run.phases.build !== undefined ? `building${progress !== undefined ? ` ${progress.done}/${progress.total}` : ""}` : run.phases.switch !== undefined ? "switching" : "bumping";
      return { level: "info", text: `◐ hub ${hub}: update ${doing} · /panel update` };
    }
  }
}
