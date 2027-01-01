// What a screen's snapshot compares: a value that changes from run to run reads the same whatever it
// was, and takes nothing of what stands beside it.

import assert from "node:assert/strict";
import { test } from "node:test";
import { VirtualTerminal } from "../drivers/terminal.ts";
import { gridSnapshot, normalizeText, styleLine, type GridSnapshot } from "./screens.ts";

async function snapshotOf(line: string, columns = 60): Promise<GridSnapshot> {
  const terminal = new VirtualTerminal(columns, 1);
  terminal.write(line);
  await terminal.flushed();
  return gridSnapshot(terminal.cells());
}

test("a session id cut short compares the same whatever its end: `-29d` is no span of days", async () => {
  const plain = await snapshotOf("session 01a29cdb-1f7…");
  assert.equal(plain.rows[0], "session xxxxxxxx-xxx…");
  assert.deepEqual(await snapshotOf("session 01a29cdb-29d…"), plain);
});

test("a known issue naming a spinner's frame reads the same whatever the frame: a finding and the known list compared alike", () => {
  const finding = (frame: string): string => `subagent-plan.phone.web: contrast: 2.01 < 4.5 for "${frame}" (rgb(255, 139, 61) on rgb(239, 238, 238))`;
  assert.equal(normalizeText(finding("⠙")), normalizeText(finding("⠦")));
  assert.notEqual(normalizeText(finding("⠙")), normalizeText(finding("reviewer")), "its text is still its own");
});

test("a port the system gave reads the same whatever it is", async () => {
  assert.equal((await snapshotOf("listen 127.0.0.1:64822")).rows[0], "listen 127.0.0.1:00000");
  assert.deepEqual(await snapshotOf("http://127.0.0.1:35741"), await snapshotOf("http://127.0.0.1:64822"));
});

test("a span of time reads the same whatever its digits, its row's styles as wide as the screen", async () => {
  assert.deepEqual(await snapshotOf("Took 12.3s / $0.000"), await snapshotOf("Took 0.4s / $0.000"));
  assert.deepEqual(await snapshotOf("\u001b[2mTook 12.3s\u001b[0m"), await snapshotOf("\u001b[2mTook 0.4s\u001b[0m"));
});

test("a value of a changing width keeps the columns after the gap that follows it: the panel beside magic-context's status", async () => {
  const row = async (value: string): Promise<GridSnapshot> => snapshotOf(`mc: ${value} · idle${" ".repeat(24 - value.length)}┃  esc close`);
  const short = await row("11K (5%)");
  assert.equal(short.rows[0]?.trimEnd(), `mc: 00K (00%) · idle${" ".repeat(15)}┃  esc close`);
  assert.equal(short.rows[0]?.indexOf("┃"), "mc:  · idle".length + 24, "the column of the plain row");
  assert.deepEqual(await row("9.8K (12%)"), short);
  assert.deepEqual(await row("10.2K (12%)"), short);
  assert.deepEqual(await snapshotOf("mc: 10.2K (12%)"), await snapshotOf("mc: 11K (5%)"), "a value at the row's end: as wide as the screen");
});

test("a run's time cut short by a narrow column reads the same whatever its digits", async () => {
  assert.deepEqual(await snapshotOf("│ Took 0│ next"), await snapshotOf("│ Took 1│ next"));
  assert.deepEqual(await snapshotOf("\u001b[2mTook 0\u001b[0m│"), await snapshotOf("\u001b[2mTook 1\u001b[0m│"));
  assert.deepEqual(await snapshotOf("Took 12.│"), await snapshotOf("Took 0.4│"));
});

test("a command's output named by its session reads the same whatever the id, wherever its row breaks it", async () => {
  // a random id, and one whose pieces read as spans of days (`1234d`) and counts where a row ends them
  const ids = ["01a2d1f2-e013-75fa-a622-44f4f9519aac", "1234567d-1234-7123-8123-12345671234d"];
  const value = (id: string): string => `harness output ${id}/t3`;
  const rows = async (id: string, at: number): Promise<GridSnapshot[]> => {
    const whole = value(id);
    const cut = "harness output ".length + at;
    return [await snapshotOf(`│ Full output  ${whole.slice(0, cut)}`, 80), await snapshotOf(`│              ${whole.slice(cut)}`, 80)];
  };
  for (let at = 1; at <= ids[0]!.length + 1; at += 1) {
    const [first, second] = await Promise.all(ids.map((id) => rows(id, at)));
    assert.deepEqual(second, first, `broken after ${at} characters of the id`);
    const shown = first!.map((row) => (row.rows[0] ?? "").replace(/t3$/, ""));
    assert.ok(!/[0-9]/.test(shown.join("")), `no digit of the id left, broken after ${at}: ${shown.join(" / ")}`);
  }
  assert.deepEqual(await snapshotOf(value(ids[1]!), 80), await snapshotOf(value(ids[0]!), 80), "on one row");
  assert.equal(normalizeText(value(ids[1]!)), normalizeText(value(ids[0]!)));
});

test("a task's lines are compared as they are (its command prints them); tokens, entries and records are not", () => {
  assert.equal(normalizeText("327 B · 4 lines"), "327 B · 4 lines");
  assert.equal(normalizeText("12 tokens · 3 entries · 7 records"), "00 tokens · 0 entries · 0 records");
});

test("a style's text is masked before it is cut: a workspace path reads the same on any day", () => {
  const line = (dir: string): string => styleLine([`/private/tmp/x/hs-abc123/project/.agent-workspace-tmp/${dir}/tasks/1798738774137-P5sVwtQE/`, "rgb(1, 2, 3)", "none", "400"]);
  const ended = line("2026-12-31--23-59--01a2cd22-f54c-715d-b672-70169c6d28e0");
  assert.equal(ended, "~~~~~~~~~~~~~~~~~~~~~~~~/project/.agent-workspace-tmp/xxxx-x │ rgb(1, 2, 3) │ none │ 400");
  assert.equal(line("2027-01-01--02-07--01a2cd49-6bcc-722b-9512-b858fec76402"), ended);
});
