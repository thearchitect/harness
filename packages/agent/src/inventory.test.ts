// The tools the schema standard finds something in (core/tool-schemas.ts), as the session's resources
// and the agent's log tell them: only the tools that may be declared, each by where it comes from.

import assert from "node:assert/strict";
import { test } from "node:test";
import { toolSchemaFindings, toolSchemaProblems, type SessionTool } from "./inventory.ts";
import type { NameRoots } from "./names.ts";

const ROOTS: NameRoots = { home: "/home/u", cwd: "/work/p", extensions: ["/home/u/.harness/agent/extensions", "/work/p/.harness/extensions"] };

const TUPLE = { type: "object", properties: { at: { type: "array", items: [{ type: "integer" }, { type: "integer" }] } } };
const ONE_OF = { type: "object", properties: { choice: { oneOf: [{ type: "string" }, { type: "integer" }] } } };
const CORE = { type: "object", properties: { text: { type: "string" } } };

function tool(name: string, parameters: object, exposure: SessionTool["exposure"], path: string, origin: "top-level" | "package" = "top-level", source = ""): SessionTool {
  return { name, parameters: parameters as SessionTool["parameters"], exposure, sourceInfo: { path, source, scope: origin === "package" ? "user" : "project", origin } };
}

test("the tools that may be declared, with findings, by name; each by its extension or its package", () => {
  const findings = toolSchemaFindings(
    [
      tool("tuple_probe", TUPLE, "direct", "/work/p/.harness/extensions/tuple-tool.ts"),
      tool("clean", CORE, "direct", "/work/p/.harness/extensions/clean.ts"),
      tool("mcp__x__one", ONE_OF, "codemode", "<builtin:mcp>"),
      tool("activated", ONE_OF, "codemode", "/work/p/.harness/extensions/activated.ts"),
      tool("packaged", ONE_OF, "model-only", "/home/u/.harness/agent/npm/node_modules/pkg/index.ts", "package", "npm:pkg@1.0.0"),
    ],
    new Set(["activated"]),
    ROOTS,
  );
  assert.deepEqual(
    findings.map(({ tool, source, invalid, outsideCore }) => ({ tool, source, invalid: invalid.length, outsideCore })),
    [
      { tool: "activated", source: "activated.ts", invalid: 0, outsideCore: ["/properties/choice: oneOf"] },
      { tool: "packaged", source: "pkg@1.0.0", invalid: 0, outsideCore: ["/properties/choice: oneOf"] },
      { tool: "tuple_probe", source: "tuple-tool.ts", invalid: 1, outsideCore: ["/properties/at: items (an array)"] },
    ],
  );
});

test("a finding's problems, one per line", () => {
  assert.deepEqual(toolSchemaProblems({ tool: "t", source: "s", invalid: ["/properties/at/items: must be object,boolean"], outsideCore: ["/properties/at: items (an array)"] }), {
    invalid: ["schema invalid at /properties/at/items: must be object,boolean"],
    outsideCore: ["outside the portable schema core at /properties/at: items (an array)"],
  });
});
