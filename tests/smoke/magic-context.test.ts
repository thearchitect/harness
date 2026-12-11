// magic-context in a built bundle (HARNESS_BUNDLE: its directory; skipped without it): memory is off
// unless turned on, so the model has no ctx_memory; a session started after memory is turned on has
// it. The historian runs as a child of the agent through the library's own CLI, found through its
// package (no `pi` on PATH): /ctx-recomp gets the historian's request to the model.

import assert from "node:assert/strict";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { getCurrentSystemPrompt, getCurrentTools, type Message } from "@earendil-works/pi-ai";
import { createStand, nextRecord, type Stand } from "#testkit/stand/stand.ts";
import { until } from "#testkit/wait.ts";

const bundle = process.env.HARNESS_BUNDLE;
const skip = bundle === undefined || bundle === "" ? "HARNESS_BUNDLE is not set (nix/check.nix sets it)" : false;
const SCENARIO_MODEL = fileURLToPath(new URL("../../packages/testkit/src/stand/scenario-model.ts", import.meta.url));

type Request = { agent: string; context: { messages: Message[] } };

/** What magic-context told the sessions (its ctx-status entries), for a failure's message. */
function said(stand: Stand): string {
  const files = readdirSync(stand.layout.sessions, { recursive: true, encoding: "utf8" }).filter((file) => file.endsWith(".jsonl"));
  return files
    .flatMap((file) => readFileSync(join(stand.layout.sessions, file), "utf8").split("\n"))
    .filter((line) => line.includes('"customType":"ctx-'))
    .join("\n")
    .slice(-4000);
}

describe("magic-context in the bundle", { skip }, () => {
  const stands: Stand[] = [];
  after(async () => {
    for (const stand of stands) {
      await stand.down();
    }
  });

  test("memory off by default, on for sessions started after; the historian runs through the library's CLI", async () => {
    const stand = await createStand({ bundle: bundle ?? "" });
    stands.push(stand);
    // the historian on the scenario's model: its child loads the scenario's provider (user-only setting)
    const userFile = join(stand.env.XDG_CONFIG_HOME ?? "", "cortexkit", "magic-context.jsonc");
    mkdirSync(join(userFile, ".."), { recursive: true });
    writeFileSync(userFile, JSON.stringify({ historian: { pi: { model: "scenario/scripted" } }, pi: { subagent_extensions: [SCENARIO_MODEL] } }, null, 2));
    const client = await stand.connect();

    const tools = async (): Promise<{ agent: string; names: string[] }> => {
      const { sessionId } = await client.request("session_new", { cwd: stand.project });
      const { agent } = await client.request("agent_start", { cwd: stand.project, sessionId });
      await client.request("agent_attach", { agent: agent.id, level: "full" });
      stand.script([{ text: "answered" }]);
      const before = stand.requests().length;
      const end = nextRecord(client, agent.id, (record) => record.type === "agent_end");
      await client.call(agent.id, { type: "harness_prompt", text: "hello", mode: "plan" });
      await end;
      const request = stand.requests().slice(before).at(-1) as Request;
      return { agent: agent.id, names: getCurrentTools(request.context.messages).map((tool) => tool.name) };
    };

    const first = await tools();
    assert.ok(first.names.includes("ctx_reduce"), "magic-context is loaded");
    assert.ok(!first.names.includes("ctx_memory"), "memory is off: no ctx_memory");

    await client.call(first.agent, { type: "harness_mc_set", setting: { key: "memory", on: true } });
    const second = await tools();
    assert.ok(second.names.includes("ctx_memory"), "a session started with memory on has ctx_memory");

    // the historian: its request reaches the scenario's model from a child of the agent
    stand.script([{ text: "<output></output>" }]);
    const before = stand.requests().length;
    // the first asks for confirmation, the second within a minute runs it
    await client.call(second.agent, { type: "harness_prompt", text: "/ctx-recomp", mode: "plan" });
    await client.call(second.agent, { type: "harness_prompt", text: "/ctx-recomp", mode: "plan" });
    await until(
      () => (stand.requests().slice(before) as Request[]).some((request) => /historian/i.test(getCurrentSystemPrompt(request.context.messages))),
      `the historian's request reaches the model; magic-context said: ${said(stand)}`,
      60_000,
    );
  });

  test("a session forked into another folder (session_fork, as pi --fork) takes the original's state: magic-context's own inheritance on its start", async () => {
    const stand = await createStand({ bundle: bundle ?? "" });
    stands.push(stand);
    const client = await stand.connect();
    const { agent } = await client.request("agent_start", { cwd: stand.project });
    await client.request("agent_attach", { agent: agent.id, level: "full" });
    stand.script([{ text: "answered" }]);
    const end = nextRecord(client, agent.id, (record) => record.type === "agent_end");
    await client.call(agent.id, { type: "harness_prompt", text: "before the move", mode: "plan" });
    await end;
    const { agents } = await client.request("agents_list", {});
    const sessionFile = agents.find((candidate) => candidate.id === agent.id)?.sessionFile ?? "";
    await client.request("agent_close", { agent: agent.id });

    const moved = join(stand.project, "..", "moved");
    mkdirSync(moved, { recursive: true });
    const fork = await client.request("session_fork", { sessionFile, cwd: moved });
    await client.request("agent_start", { sessionFile: fork.sessionFile });
    // magic-context's log (its own place under the agents' TMPDIR) tells the inheritance
    const logs = (): string =>
      readdirSync(stand.env.TMPDIR ?? "", { recursive: true, encoding: "utf8" })
        .filter((file) => file.endsWith("magic-context.log"))
        .map((file) => readFileSync(join(stand.env.TMPDIR ?? "", file), "utf8"))
        .join("\n");
    await until(() => new RegExp(`clone-inheritance: migrated .*dest=${fork.sessionId}`).test(logs()), `magic-context took the original's state for ${fork.sessionId}: ${logs().slice(-2000)}`, 60_000);
  });
});
