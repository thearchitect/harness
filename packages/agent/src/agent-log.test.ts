// The agent's log (agent-log.ts): every record goes to the hub with the session's secrets masked,
// whatever field holds one.

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { SECRET_MASK, sessionSecrets } from "#extension/tools/secrets.ts";
import type { LogRecord } from "#protocol/log.ts";
import { agentLogger } from "./agent-log.ts";

test("a record of the agent's log holds the mask in place of a session's secret", () => {
  sessionSecrets.set(randomUUID(), "TOKEN", "agent-log-secret-1");
  const records: LogRecord[] = [];
  const log = agentLogger((record) => records.push(...record.records));

  log.info("tool_end", { tool: "mcp__probe__echo", result: "echo: agent-log-secret-1", args: { text: "$TOKEN" } });

  const line = JSON.stringify(records);
  assert.ok(!line.includes("agent-log-secret-1"), line);
  assert.ok(line.includes(`echo: ${SECRET_MASK}`), line);
  assert.ok(line.includes("$TOKEN"), "the name as written");
});
