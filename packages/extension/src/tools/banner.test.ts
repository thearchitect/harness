// The banner tool: a file's markers replaced as one reviewed edit, its line ends kept, the answer a
// line per banner and never the banner; a refusal (PLAN's, a bad request's) writes nothing.

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import type { ExtensionAPI, ToolDefinition } from "@earendil-works/pi-coding-agent";
import { bannerKitOf } from "../banner/draw.ts";
import type { Authorize, ChangeRequest } from "../core/authorize.ts";
import { readManifest } from "../manifest.ts";
import type { TSchema } from "typebox";
import { assertAnswer } from "#testkit/answers.ts";
import { bannerChange, registerBanner } from "./banner.ts";

const bundle = bannerKitOf(readManifest());

/** The tool as registered, with this authorization; the requests it made. */
function tool(authorize: Authorize): ToolDefinition {
  const tools: ToolDefinition[] = [];
  const pi = new Proxy({ registerTool: (definition: ToolDefinition) => tools.push(definition) }, {
    get: (target, property) => (property in target ? target[property as keyof typeof target] : () => undefined),
  }) as unknown as ExtensionAPI;
  registerBanner(pi, bundle, authorize);
  const banner = tools.find((definition) => definition.name === "banner");
  if (banner === undefined) {
    throw new Error("banner was not registered");
  } else {
    return banner;
  }
}

describe("the banner tool", { skip: "problem" in bundle ? bundle.problem : false }, () => {
  const dir = mkdtempSync(join(tmpdir(), "banner-tool-test-"));
  after(() => rmSync(dir, { recursive: true, force: true }));
  const ctx = { cwd: dir } as never;
  const call = (definition: ToolDefinition, params: object) => definition.execute("call-1", params as never, undefined, undefined, ctx);

  test("put in as one edit: the gate's lines, the answer its banner's fields in YAML, the file's CRLF kept", async () => {
    writeFileSync(join(dir, "a.ts"), "a();\r\n// @banner Planner\r\nb();\r\n");
    const requests: ChangeRequest[] = [];
    const result = await call(
      tool(async (_ctx, request) => {
        requests.push(request);
        return { kind: "allowed" };
      }),
      { path: "a.ts" },
    );
    assert.deepEqual(result.content, [{ type: "text", text: "path: a.ts\ndrawn:\n  - text: Planner\n    drawn_in: small\n    row_count: 3\n    column_count: 34\n    first_line: 2\n    last_line: 5" }]);
    assertAnswer(result as never, tool(async () => ({ kind: "allowed" })).outputSchema as TSchema);
    assert.deepEqual(requests.map((request) => [request.tool, request.paths, request.lines]), [["banner", [join(dir, "a.ts")], ["banner: a.ts", '"Planner" (small) at line 2']]]);
    const written = readFileSync(join(dir, "a.ts"), "utf8").split("\r\n");
    assert.equal(written.length, 7);
    assert.equal(written[1], "// banner: Planner · size=small");
    assert.ok(!written.join("").includes("\n"), "CRLF throughout");
  });

  test("refused by the review (PLAN), or a request of source_line without action: nothing written", async () => {
    writeFileSync(join(dir, "b.py"), "# @banner Db\n");
    const blocked = await call(tool(async () => ({ kind: "blocked", reason: "PLAN changes nothing", terminate: false })), { path: "b.py" });
    assert.equal(blocked.isError, true);
    assert.deepEqual(blocked.content, [{ type: "text", text: "PLAN changes nothing" }]);
    assert.equal(readFileSync(join(dir, "b.py"), "utf8"), "# @banner Db\n");
    await assert.rejects(call(tool(async () => ({ kind: "allowed" })), { path: "b.py", source_line: 1 }), /source_line and action go together/);
    await assert.rejects(bannerChange("# @banner Db\n", { path: "b.py", action: "render" }, {} as never), /source_line and action go together/);
  });
});
