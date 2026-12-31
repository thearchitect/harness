/**
 * The UPDATE section's rows and the line over the field (update-section.ts), in every state of an
 * update — and each row fits the panel's narrowest row, on the longest values it can carry.
 *   node --test update-section.test.ts
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import type { HubStatus } from "#protocol/hub.ts";
import type { UpdateRun } from "#protocol/update-run.ts";
import { PANEL_ROW_COLUMNS } from "./panel-size.ts";
import { updateAsks, updateRows, updateStatusLine, type UpdateRow } from "./update-section.ts";

const status = (run: UpdateRun | undefined, commits = 0, recipe = true, revision?: string): HubStatus =>
  ({
    network: {},
    devices: [],
    pairings: [],
    providerProxy: { enabled: false, credentials: false, source: "settings", webrtc: true },
    ...(commits > 0 ? { update: { installed: false, commits } } : {}),
    ...(run !== undefined ? { updateRun: { recipe, run, ...(revision !== undefined ? { revision } : {}) } } : {}),
  }) as unknown as HubStatus;

const shown = (rows: UpdateRow[]): string[] => rows.map((row) => `${row.label} | ${row.hint}${row.tone !== undefined ? ` (${row.tone})` : ""}${row.disabled === true ? " (disabled)" : ""}`);

const at = 1;
const long = { from: "3bcab11", to: "f7e85a2" };

/** Every state of an update the section draws, on its longest values. */
const STATES: Record<string, UpdateRun> = {
  idle: { phases: {} },
  bumping: { running: { pid: 1, what: "bump" }, phases: { bump: { state: "running", at } } },
  building: { running: { pid: 1, what: "build" }, ...long, phases: { bump: { state: "done", at }, build: { state: "running", at, progress: { done: 9999, total: 9999 } } } },
  ready: { ...long, built: "/nix/store/x", phases: { bump: { state: "done", at }, build: { state: "done", at } } },
  bumpFailed: { phases: { bump: { state: "failed", at, reason: "no network" } } },
  buildFailed: { ...long, phases: { bump: { state: "done", at }, build: { state: "failed", at, reason: "error: …" } } },
  switching: { running: { pid: 1, what: "switch" }, ...long, phases: { bump: { state: "done", at }, build: { state: "done", at }, switch: { state: "running", at } } },
  switchFailed: { ...long, phases: { bump: { state: "done", at }, build: { state: "done", at }, switch: { state: "failed", at, reason: "sudo: a terminal is required" } } },
  switched: { ...long, rollbackTo: "3bcab11", phases: { bump: { state: "done", at }, build: { state: "done", at }, switch: { state: "done", at } } },
  current: { from: "c457aac", to: "c457aac", outcome: "current", phases: { bump: { state: "done", at } } },
};

test("every row of every state fits the panel's narrowest row, with 9999 news and 99 agents", () => {
  for (const [name, run] of Object.entries(STATES)) {
    for (const row of [...updateRows({ status: status(run, 9999), working: 99 }), ...updateRows({ status: status(undefined), working: 0 })]) {
      const width = [...`${row.label} ${row.hint}`].length;
      assert.ok(width <= PANEL_ROW_COLUMNS, `${name}: "${row.label} ${row.hint}" takes ${width} columns, the row has ${PANEL_ROW_COLUMNS}`);
    }
  }
});

test("no recipe, or a hub that tells none: the configuration updates harness its own way", () => {
  assert.deepEqual(shown(updateRows({ status: status(undefined), working: 0 })), ["update | by your config"]);
  assert.deepEqual(shown(updateRows({ status: status({ phases: {} }, 3, false), working: 0 })), ["update | by your config"]);
});

test("nothing underway: news in accent, or up to date", () => {
  assert.deepEqual(shown(updateRows({ status: status(STATES.idle!, 12), working: 0 })), ["update | 12 new (accent)"]);
  assert.deepEqual(shown(updateRows({ status: status(STATES.idle!), working: 0 })), ["update | up to date"]);
});

test("underway: the phases, the switch waiting for the build, cancel back to where it was", () => {
  assert.deepEqual(shown(updateRows({ status: status(STATES.building!), working: 2 })), [
    "✓ bump | 3bcab11 → f7e85a2",
    "◐ build | 9999/9999",
    "○ switch | after build (disabled)",
    "cancel | back to 3bcab11",
  ]);
});

test("ready: the switch in red, with the agents it stops", () => {
  assert.deepEqual(shown(updateRows({ status: status(STATES.ready!), working: 3 })).slice(2), ["● switch | stops 3 agents (error)", "cancel | back to 3bcab11"]);
  assert.deepEqual(shown(updateRows({ status: status(STATES.ready!), working: 0 }))[2], "● switch | no agents working (error)");
});

test("failed: the phase in red, retry from it, cancel", () => {
  assert.deepEqual(shown(updateRows({ status: status(STATES.buildFailed!), working: 0 })), [
    "✓ bump | 3bcab11 → f7e85a2",
    "✗ build | failed · log (error)",
    "○ switch | after build (disabled)",
    "retry | from build",
    "cancel | back to 3bcab11",
  ]);
  assert.deepEqual(shown(updateRows({ status: status(STATES.switchFailed!), working: 0 })).slice(2), ["✗ switch | failed · log (error)", "retry | from switch", "cancel | back to 3bcab11"]);
});

test("switched: a new update can start, and the rollback goes back to what it was", () => {
  assert.deepEqual(shown(updateRows({ status: status(STATES.switched!, 1), working: 0 })), ["update | 1 new (accent)", "rollback | to 3bcab11"]);
});

test("the line over the field: building, ready, failed; none when nothing is underway", () => {
  assert.deepEqual(updateStatusLine("local", status(STATES.building!)), { level: "info", text: "◐ hub local: update building 9999/9999 · /panel update" });
  assert.deepEqual(updateStatusLine("local", status(STATES.ready!)), { level: "warning", text: "● hub local: update ready, harness f7e85a2 · /panel update" });
  assert.deepEqual(updateStatusLine("local", status(STATES.buildFailed!)), { level: "error", text: "✗ hub local: update failed at build · /panel update" });
  assert.equal(updateStatusLine("local", status(STATES.switched!)), undefined);
  assert.equal(updateStatusLine("local", status(undefined)), undefined);
});

test("the panel's tab takes the colour of the line while the update asks: ready, or failed", () => {
  const asking = Object.fromEntries(Object.keys(STATES).flatMap((name) => {
    const level = updateAsks(status(STATES[name]!));
    return level !== undefined ? [[name, level]] : [];
  }));
  assert.deepEqual(asking, { ready: "warning", bumpFailed: "error", buildFailed: "error", switchFailed: "error" });
  for (const run of Object.values(STATES)) {
    const line = updateStatusLine("local", status(run));
    assert.equal(updateAsks(status(run)), line?.level === "info" ? undefined : line?.level);
  }
  assert.equal(updateAsks(undefined), undefined);
});

test("a bump that found the revision the hub runs: up to date, naming it, asking nothing", () => {
  const current = status(STATES.current!, 0, true, "c457aac");
  const rows = updateRows({ status: current, working: 3 });
  assert.deepEqual(shown(rows), ["update | c457aac is up to date"]);
  assert.ok([...`${rows[0]!.label} ${rows[0]!.hint}`].length <= PANEL_ROW_COLUMNS);
  assert.equal(updateStatusLine("local", current), undefined);
  assert.equal(updateAsks(current), undefined);
  // news wins; the hub on another revision since: the outcome tells nothing of it
  assert.deepEqual(shown(updateRows({ status: status(STATES.current!, 1, true, "c457aac"), working: 0 })), ["update | 1 new (accent)"]);
  assert.deepEqual(shown(updateRows({ status: status(STATES.current!, 0, true, "88c218f"), working: 0 })), ["update | up to date"]);
  assert.equal(updateAsks(status(STATES.current!, 0, true, "88c218f")), undefined);
});

test("a run harness was updated past (bumped from another revision than the hub runs) waits no more", () => {
  // the hub runs 88c218f; the run was bumped from 3bcab11 and waits for its switch
  const superseded = status(STATES.ready!, 0, true, "88c218f");
  assert.equal(updateAsks(superseded), undefined);
  assert.equal(updateStatusLine("local", superseded), undefined);
  assert.deepEqual(shown(updateRows({ status: superseded, working: 0 })), ["update | up to date"]);
  assert.equal(updateAsks(status(STATES.buildFailed!, 0, true, "88c218f")), undefined);
  // the hub on the revision it was bumped from (a full one too): it waits
  assert.equal(updateAsks(status(STATES.ready!, 0, true, "3bcab11")), "warning");
  assert.equal(updateAsks(status(STATES.ready!, 0, true, "3bcab11aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa")), "warning");
  // a process of it still runs, or the hub's revision is no commit (a build of a working tree): it waits as it is
  assert.equal(updateStatusLine("local", status(STATES.building!, 0, true, "88c218f"))?.level, "info");
  assert.equal(updateAsks(status(STATES.ready!, 0, true, "dev")), "warning");
});
