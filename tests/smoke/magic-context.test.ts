// magic-context in a built bundle (HARNESS_BUNDLE: its directory; skipped without it): harness's own,
// its configuration and its data in ~/.harness/magic-context (the library patched to take its
// configuration's directory: nix/npm/patches/pi-magic-context-config-dir.patch), live compaction
// alone — memory off whatever its file said, so the model has no ctx_memory. The historian runs as a
// child of the agent through the library's own CLI, found through its package (no `pi` on PATH):
// /ctx-recomp gets the historian's request to the model. Its notes (ctx_note) are the project's,
// read and owned through its own session_projects (the same patch), a fork's copies shown once.

import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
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

/** magic-context's log (its own place under the agents' TMPDIR). */
function logs(stand: Stand): string {
  return readdirSync(stand.env.TMPDIR ?? "", { recursive: true, encoding: "utf8" })
    .filter((file) => file.endsWith("magic-context.log"))
    .map((file) => readFileSync(join(stand.env.TMPDIR ?? "", file), "utf8"))
    .join("\n");
}

type Client = Awaited<ReturnType<Stand["connect"]>>;

/** One ctx_note call of an agent, its result as the model got it. */
async function note(stand: Stand, client: Client, agent: string, args: Record<string, unknown>): Promise<string> {
  stand.script([{ toolCalls: [{ name: "ctx_note", args: { content: "", note_ids: [], ...args } }] }, { text: "noted" }]);
  const result = nextRecord(client, agent, (record) => record.type === "tool_execution_end");
  const end = nextRecord(client, agent, (record) => record.type === "agent_end");
  await client.call(agent, { type: "harness_prompt", text: "notes", mode: "build" });
  const text = JSON.stringify((await result).result);
  await end;
  return text;
}

/** An agent of a new session in a folder. */
async function agentIn(client: Client, cwd: string): Promise<string> {
  const { sessionId } = await client.request("session_new", { cwd });
  const { agent } = await client.request("agent_start", { cwd, sessionId });
  await client.request("agent_attach", { agent: agent.id, level: "full" });
  return agent.id;
}

/** How many times a text occurs in another. */
function occurrences(text: string, of: string): number {
  return text.split(of).length - 1;
}

describe("magic-context in the bundle", { skip }, () => {
  const stands: Stand[] = [];
  after(async () => {
    for (const stand of stands) {
      await stand.down();
    }
  });

  test("harness's own: its configuration and data in its home, memory off whatever its file said; the historian runs through the library's CLI", async () => {
    const stand = await createStand({ bundle: bundle ?? "" });
    stands.push(stand);
    // the historian on the scenario's model: its child loads the scenario's provider (user-only setting)
    const userFile = join(stand.layout.magicContext, "magic-context.jsonc");
    mkdirSync(join(userFile, ".."), { recursive: true });
    writeFileSync(userFile, JSON.stringify({ historian: { pi: { model: "scenario/scripted" } }, memory: { enabled: true }, pi: { subagent_extensions: [SCENARIO_MODEL] } }, null, 2));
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

    const session = await tools();
    assert.ok(session.names.includes("ctx_reduce"), "magic-context is loaded");
    assert.ok(!session.names.includes("ctx_memory"), "memory is off: no ctx_memory");
    // its configuration is harness's file, its data harness's directory, never the machine's shared ones
    await until(() => logs(stand).includes(`config loaded from: ${userFile}`), `magic-context reads harness's file: ${logs(stand).slice(-2000)}`);
    assert.ok(existsSync(join(stand.layout.magicContext, "context.db")), "its data in harness's home");
    assert.ok(!existsSync(join(stand.env.XDG_DATA_HOME ?? "", "cortexkit")), "nothing in the machine's shared place");

    // the historian: its request reaches the scenario's model from a child of the agent
    stand.script([{ text: "<output></output>" }]);
    const before = stand.requests().length;
    // the first asks for confirmation, the second within a minute runs it
    await client.call(session.agent, { type: "harness_prompt", text: "/ctx-recomp", mode: "plan" });
    await client.call(session.agent, { type: "harness_prompt", text: "/ctx-recomp", mode: "plan" });
    await until(
      () => (stand.requests().slice(before) as Request[]).some((request) => /historian/i.test(getCurrentSystemPrompt(request.context.messages))),
      `the historian's request reaches the model; magic-context said: ${said(stand)}`,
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
    // magic-context's log tells the inheritance
    await until(() => new RegExp(`clone-inheritance: migrated .*dest=${fork.sessionId}`).test(logs(stand)), `magic-context took the original's state for ${fork.sessionId}: ${logs(stand).slice(-2000)}`);
  });

  test("notes are the project's: read and dismissed by every session of its folder, never by another project's; a fork's copies are one note", async () => {
    const stand = await createStand({ bundle: bundle ?? "" });
    stands.push(stand);
    const client = await stand.connect();
    const other = join(stand.project, "..", "other");
    mkdirSync(other, { recursive: true });

    const a = await agentIn(client, stand.project);
    const first = await note(stand, client, a, { action: "write", content: "Parked mango-first\nits detail" });
    const second = await note(stand, client, a, { action: "write", content: "Parked mango-second\nits detail" });
    const firstId = Number(/note #(\d+)/.exec(first)?.[1]);
    assert.ok(firstId > 0, `the note is saved: ${first}`);
    assert.match(second, /note #\d+/);

    // another session of the project reads both; a session of another project neither
    const b = await agentIn(client, stand.project);
    const read = await note(stand, client, b, { action: "read" });
    assert.ok(read.includes("mango-first") && read.includes("mango-second"), `the project's notes in another session: ${read}`);
    const c = await agentIn(client, other);
    const elsewhere = await note(stand, client, c, { action: "read" });
    assert.ok(!elsewhere.includes("mango"), `no note of another project: ${elsewhere}`);

    // another session of the project dismisses it: its writer sees it dismissed
    assert.match(await note(stand, client, b, { action: "dismiss", note_ids: [firstId] }), new RegExp(`Note #${firstId} dismissed`));
    assert.ok(!(await note(stand, client, a, { action: "read" })).includes("mango-first"), "no longer active for its writer");
    assert.ok((await note(stand, client, a, { action: "read", filter: "dismissed" })).includes("mango-first"), "dismissed for its writer");

    // a fork in the same folder takes copies of the notes: the project shows each once
    const { agents } = await client.request("agents_list", {});
    const sessionFile = agents.find((candidate) => candidate.id === a)?.sessionFile ?? "";
    await client.request("agent_close", { agent: a });
    const fork = await client.request("session_fork", { sessionFile, cwd: stand.project });
    const { agent: forked } = await client.request("agent_start", { sessionFile: fork.sessionFile });
    await client.request("agent_attach", { agent: forked.id, level: "full" });
    await until(() => new RegExp(`clone-inheritance: migrated .*dest=${fork.sessionId}`).test(logs(stand)), `magic-context took the original's notes for ${fork.sessionId}: ${logs(stand).slice(-2000)}`);
    const inFork = await note(stand, client, forked.id, { action: "read" });
    assert.equal(occurrences(inFork, "mango-second"), 1, `the fork's copy and the original are one note: ${inFork}`);
    assert.ok(!inFork.includes("mango-first"), `the dismissed note stays dismissed: ${inFork}`);

    // dismissed from the fork, no copy of it stays active anywhere in the project
    const secondId = Number(/#(\d+) · \w+ · Parked mango-second/.exec(inFork)?.[1]);
    assert.match(await note(stand, client, forked.id, { action: "dismiss", note_ids: [secondId] }), new RegExp(`Note #${secondId} dismissed`));
    assert.ok(!(await note(stand, client, b, { action: "read" })).includes("mango-second"), "no active copy left in the project");
    assert.equal(occurrences(await note(stand, client, b, { action: "read", filter: "all" }), "mango-second"), 1, "one note, dismissed");
  });
});
