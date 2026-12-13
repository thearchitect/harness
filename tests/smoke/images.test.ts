// Images in a built bundle (HARNESS_BUNDLE: its directory; skipped without it): an image the model
// reads reaches it as an image, made smaller to the library's limits — the library's resize worker
// and its image codec (a WebAssembly module found beside its package) are where the bundle's
// processes look for them.

import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import type { Message } from "@earendil-works/pi-ai";
import { png } from "#testkit/fixtures/png.ts";
import { createStand, nextRecord, type Stand } from "#testkit/stand/stand.ts";

const bundle = process.env.HARNESS_BUNDLE;
const skip = bundle === undefined || bundle === "" ? "HARNESS_BUNDLE is not set (nix/check.nix sets it)" : false;

type Request = { agent: string; context: { messages: Message[] } };

describe("images in the bundle", { skip }, () => {
  const stands: Stand[] = [];
  after(async () => {
    for (const stand of stands) {
      await stand.down();
    }
  });

  test("an image the model reads reaches it, made smaller", { timeout: 120_000 }, async () => {
    const stand = await createStand({ bundle: bundle ?? "" });
    stands.push(stand);
    writeFileSync(join(stand.project, "large.png"), png(3000, 2000));
    const client = await stand.connect();
    const { sessionId } = await client.request("session_new", { cwd: stand.project });
    const { agent } = await client.request("agent_start", { cwd: stand.project, sessionId });
    await client.request("agent_attach", { agent: agent.id, level: "full" });
    stand.script([{ toolCalls: [{ name: "read", args: { path: "large.png" } }] }, { text: "seen" }]);
    const end = nextRecord(client, agent.id, (record) => record.type === "agent_end");
    await client.call(agent.id, { type: "harness_prompt", text: "look", mode: "build" });
    await end;

    const request = stand.requests().filter((request) => (request as Request).agent === "main").at(-1) as Request;
    const result = request.context.messages.findLast((message) => message.role === "toolResult");
    assert.ok(result !== undefined && Array.isArray(result.content), "the read's result went to the model");
    const blocks = result.content as { type: string; text?: string; mimeType?: string }[];
    const said = blocks.map((block) => (block.type === "text" ? block.text : `<${block.type}>`)).join("\n");
    assert.ok(blocks.some((block) => block.type === "image"), `an image, not its omission:\n${said}`);
    assert.match(said, /original 3000x2000, displayed at \d+x\d+/);
  });
});
