// The gate of an MCP server's tools (the operator's Telegram): registered with every tool hidden, its
// own configuration once the skill is read whole in the run, hidden again at its end; never for a
// subagent; there only while its configuration is (its secret); a call that still comes refused with
// the skill's name; the opening read answered once the server is there again (pi's change of the
// servers handled); a missing skill named, with the skill that writes it, in the refusal and in a
// failed read of where it goes. (The gate of harness's own tools: tools/settings.test.ts.)

import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { ExtensionAPI, McpServerConfig } from "@earendil-works/pi-coding-agent";
import { registerSkillGate } from "./skill-tools.ts";

/**
 * The extension API as registerSkillGate uses it for a server: its registrations in order, the
 * handlers by event; a registration's change of the servers told once `connect` lets it (pi's MCP
 * extension connecting it first).
 */
function fakePi() {
  const registrations: (McpServerConfig | "unregistered")[] = [];
  const handlers = new Map<string, ((event: unknown, ctx: unknown) => unknown)[]>();
  const held: (() => void)[] = [];
  const tell = (name: string, config: McpServerConfig | undefined): void => {
    held.push(() => void emit("mcp_servers_change", { servers: config !== undefined ? [{ name, config, extensionPath: "harness" }] : [] }));
  };
  const pi = {
    registerMcpServer: (name: string, config: McpServerConfig) => {
      registrations.push(structuredClone(config));
      tell(name, config);
    },
    unregisterMcpServer: (name: string) => {
      registrations.push("unregistered");
      tell(name, undefined);
    },
    on: (event: string, handler: (event: unknown, ctx: unknown) => unknown) => handlers.set(event, [...(handlers.get(event) ?? []), handler]),
  } as unknown as ExtensionAPI;
  const emit = (event: string, payload: unknown): Promise<unknown[]> => Promise.all((handlers.get(event) ?? []).map((handler) => handler(payload, { cwd: "/work" })));
  /** The changes registered so far told, as pi's MCP extension has connected them. */
  const connect = (): void => {
    for (const told of held.splice(0)) {
      told();
    }
  };
  /** The server as pi has it now: hidden, open, or not there. */
  const state = (): "hidden" | "open" | "none" => {
    const last = registrations.at(-1);
    if (last === undefined || last === "unregistered") {
      return "none";
    } else {
      return last.toolExposure?.["*"] === "hidden" ? "hidden" : "open";
    }
  };
  return { pi, emit, state, registrations, connect };
}

const SKILL = "/home/alice/.harness/agent/skills/telegram/SKILL.md";
const CONFIG: McpServerConfig = { command: "/bin/telegram-mcp", env: { TELEGRAM_SESSION_LOCK: "shared" }, exposure: "codemode" };
const read = (input: Record<string, unknown>, isError = false) => ({ toolName: "read", input, isError, content: [{ type: "text", text: "ENOENT" }] });
const call = (toolName: string) => ({ toolName, input: {} });

describe("an MCP server a skill opens", () => {
  test("hidden until the skill is read whole in the run, open until its end, hidden in the next run", async () => {
    const { pi, emit, state, registrations, connect } = fakePi();
    const open = registerSkillGate(pi, { skill: "telegram", path: () => SKILL, allowed: true, gated: { kind: "server", name: "telegram", config: () => CONFIG } });
    assert.equal(state(), "hidden", "registered with every tool hidden");
    assert.deepEqual(registrations.at(-1), { ...CONFIG, toolExposure: { "*": "hidden" } }, "its own configuration but the tools' exposure");
    connect();
    assert.deepEqual(await emit("tool_call", call("mcp__telegram__send_message")), [{ block: true, reason: "mcp__telegram__send_message opens when the telegram skill is read whole in this run" }]);
    assert.deepEqual(await emit("tool_call", call("mcp__lightpanda__goto")), [undefined], "another server's tools pass");

    await emit("tool_result", read({ path: SKILL, offset: 1, limit: 10 }));
    assert.equal(open(), false, "a partial read opens nothing");
    await emit("tool_result", read({ path: "/work/other.md" }));
    assert.equal(open(), false, "another file opens nothing");
    await emit("before_agent_start", {});
    assert.equal(registrations.length, 1, "a run's start with nothing changed registers nothing again (pi would restart it)");

    let answered = false;
    const opening = emit("tool_result", read({ path: SKILL, offset: null, limit: null })).then(() => {
      answered = true;
    });
    assert.equal(open(), true);
    assert.equal(state(), "open");
    assert.deepEqual(registrations.at(-1), CONFIG, "its own configuration");
    await Promise.resolve();
    assert.equal(answered, false, "the read is answered once the server is there again");
    connect();
    await opening;
    assert.deepEqual(await emit("tool_call", call("mcp__telegram__send_message")), [undefined], "a call passes");

    await emit("agent_end", {});
    assert.equal(open(), false);
    assert.equal(state(), "hidden", "hidden again in the next run");
    assert.equal(registrations.length, 3);
  });

  test("a subagent never gets it: not registered at all", async () => {
    const { pi, emit, state, registrations } = fakePi();
    const open = registerSkillGate(pi, { skill: "telegram", path: () => SKILL, allowed: false, gated: { kind: "server", name: "telegram", config: () => CONFIG } });
    await emit("tool_result", read({ path: SKILL }));
    await emit("before_agent_start", {});
    assert.equal(open(), false);
    assert.equal(state(), "none");
    assert.equal(registrations.length, 0);
  });

  test("there only while its configuration is: a session that comes before a run is there, hidden; one that goes takes it away", async () => {
    const { pi, emit, state } = fakePi();
    let config: McpServerConfig | undefined;
    const open = registerSkillGate(pi, { skill: "telegram", path: () => SKILL, allowed: true, gated: { kind: "server", name: "telegram", config: () => config } });
    assert.equal(state(), "none", "no session: no server");
    await emit("tool_result", read({ path: SKILL }));
    assert.equal(open(), false, "the skill opens nothing that is not there");
    config = CONFIG;
    await emit("before_agent_start", {});
    assert.equal(state(), "hidden", "the login's session: the server, hidden");
    config = undefined;
    await emit("session_start", {});
    assert.equal(state(), "none");
  });

  test("its skill not written yet: the refusal and a failed read of where it goes name the skill that writes it", async () => {
    const { pi, emit } = fakePi();
    const open = registerSkillGate(pi, {
      skill: "telegram",
      path: () => undefined,
      missing: { path: SKILL, writtenBy: "telegram-setup" },
      allowed: true,
      gated: { kind: "server", name: "telegram", config: () => CONFIG },
    });
    assert.deepEqual(await emit("tool_call", call("mcp__telegram__get_me")), [
      {
        block: true,
        reason: `mcp__telegram__get_me opens when the telegram skill is read whole in this run; there is no telegram skill yet (${SKILL}): the telegram-setup skill writes it with the operator`,
      },
    ]);
    assert.deepEqual(await emit("tool_result", read({ path: SKILL }, true)), [
      {
        content: [
          { type: "text", text: "ENOENT" },
          { type: "text", text: `There is no telegram skill yet (${SKILL}): the telegram-setup skill writes it with the operator; what it opens stays closed until it is read whole in a run` },
        ],
      },
    ]);
    assert.deepEqual(await emit("tool_result", read({ path: "/work/missing.md" }, true)), [undefined], "another file's failure is its own");
    assert.equal(open(), false);
  });
});
