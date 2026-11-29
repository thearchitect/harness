// A Claude Code process's life on a stand-in child and a hand-moved clock: close() ends stdin, sends
// SIGTERM to its group and SIGKILL after the grace period, and resolves on its exit; an interrupt
// goes as a control request, falling back to SIGTERM when the turn has not ended in time; without
// the interrupt capability it is SIGTERM at once; lines come out parsed.

import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import type { ChildProcess } from "node:child_process";
import { ManualClock } from "#protocol/clock.ts";
import { ClaudeProcess, STOP_GRACE_MS, type Spawn } from "./process.ts";

/** A child that records the signals sent to its group (it has no pid: they go to it directly). */
function standIn(): { spawn: Spawn; child: ChildProcess & EventEmitter; signals: string[]; written: () => string[]; stdout: PassThrough; stdinEnded: () => boolean } {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const signals: string[] = [];
  const lines: string[] = [];
  let ended = false;
  stdin.on("data", (chunk: Buffer) => lines.push(...String(chunk).split("\n").filter((line) => line !== "")));
  stdin.on("finish", () => (ended = true));
  const child = Object.assign(new EventEmitter(), {
    stdin,
    stdout,
    stderr,
    pid: undefined,
    kill(signal: NodeJS.Signals) {
      signals.push(signal);
      return true;
    },
  }) as unknown as ChildProcess & EventEmitter;
  return { spawn: () => child, child, signals, written: () => lines, stdout, stdinEnded: () => ended };
}

const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

test("close: stdin ended, SIGTERM, SIGKILL after the grace period, resolved on exit", async () => {
  const clock = new ManualClock();
  const fake = standIn();
  const claude = new ClaudeProcess("claude", [], { cwd: "/", env: {}, spawn: fake.spawn, clock });
  let closed = false;
  const closing = claude.close().then(() => (closed = true));
  await settle();
  assert.ok(fake.stdinEnded());
  assert.deepEqual(fake.signals, ["SIGTERM"]);
  clock.advance(STOP_GRACE_MS - 1);
  assert.deepEqual(fake.signals, ["SIGTERM"]);
  clock.advance(1);
  assert.deepEqual(fake.signals, ["SIGTERM", "SIGKILL"]);
  assert.equal(closed, false, "not before it exits");
  fake.child.emit("exit", null, "SIGKILL");
  await closing;
  assert.ok(claude.exited);
  assert.throws(() => claude.write({ type: "control_request", request_id: "x", request: { subtype: "interrupt" } }), /exited/);
});

test("an interrupt is a control request; SIGTERM when the turn has not ended after the grace period; without the capability, SIGTERM at once", async () => {
  const clock = new ManualClock();
  const fake = standIn();
  const claude = new ClaudeProcess("claude", [], { cwd: "/", env: {}, spawn: fake.spawn, clock });
  const seen: string[] = [];
  claude.onLine((line) => seen.push(line.type));
  fake.stdout.write(`${JSON.stringify({ type: "system", subtype: "init", session_id: "s", model: "m", capabilities: ["interrupt_receipt_v1"] })}\nnot json\n`);
  await settle();
  assert.deepEqual(seen, ["system"], "lines come parsed; others are left out");

  let ended = false;
  claude.interrupt(() => ended);
  await settle();
  assert.match(fake.written().at(-1) ?? "", /"subtype":"interrupt"/);
  clock.advance(STOP_GRACE_MS);
  assert.deepEqual(fake.signals, ["SIGTERM"], "the turn did not end");

  const other = standIn();
  const plain = new ClaudeProcess("claude", [], { cwd: "/", env: {}, spawn: other.spawn, clock });
  plain.interrupt(() => ended);
  assert.deepEqual(other.signals, ["SIGTERM"]);
  ended = true;
  fake.child.emit("exit", 0, null);
  other.child.emit("exit", 0, null);
});
