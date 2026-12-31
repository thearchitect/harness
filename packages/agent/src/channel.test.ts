// The agent's channel is closed by a request: after the hub ends its side, the agent's records still
// reach it — written at once, in the next microtask or later — and the agent exits cleanly. (Without
// a half-open socket, a write in the next microtask dies of EPIPE and a later one is lost.)

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { join } from "node:path";
import { test } from "node:test";
import type { Readable, Writable } from "node:stream";

const channel = join(import.meta.dirname, "channel.ts");

/** A child on the channel: when the hub ends its side, it writes one record (`when`), closes the channel and exits. */
function child(when: "now" | "microtask" | "later"): Promise<{ code: number | null; got: string; stderr: string }> {
  const script = `
    const { openChannel } = await import(process.argv[1]);
    const ch = openChannel(false);
    ch.input.on("data", () => undefined);
    ch.input.on("end", () => {
      const last = async () => { ch.sink.write("last record\\n"); await ch.close(); process.exit(0); };
      ${when === "now" ? "void last();" : when === "microtask" ? "queueMicrotask(() => void last());" : "setImmediate(() => void last());"}
    });`;
  const process_ = spawn(process.execPath, ["--input-type=module", "-e", script, channel], { stdio: ["ignore", "ignore", "pipe", "pipe"] });
  const stream = process_.stdio[3] as unknown as Readable & Writable;
  let got = "";
  let stderr = "";
  stream.on("data", (chunk: Buffer) => (got += chunk.toString()));
  stream.on("error", () => undefined);
  process_.stderr?.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
  stream.end();
  return new Promise((resolve) => process_.on("close", (code) => resolve({ code, got, stderr })));
}

for (const when of ["now", "microtask", "later"] as const) {
  test(`a record written ${when} after the hub's end reaches the hub, and the agent exits with 0`, async () => {
    const { code, got, stderr } = await child(when);
    assert.equal(code, 0, stderr);
    assert.equal(got, "last record\n");
  });
}
