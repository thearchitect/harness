// A session's secret in any tool's argument: `$NAME` held by the session becomes its value in every
// string of a call's input, nested ones too, keys never; any other `$…` stays as written; the fields
// a shell, a script or another session reads are never substituted.

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { describe, test } from "node:test";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { registerSecretSubstitution, skippedPaths, substituteSecrets } from "./secret-substitution.ts";
import { sessionSecrets } from "./secrets.ts";

const VALUES = { TOKEN: "tok-value-1", CHAT_ID: "chat-42" };

describe("secret substitution", () => {
  test("a held name is replaced wherever it stands; $HOME, $1, a name not held, a longer name and ${NAME} stay", () => {
    const input: Record<string, unknown> = {
      text: "token $TOKEN, home $HOME, first $1, other $OTHER, longer $TOKENabc $TOKEN_2, braced ${TOKEN}, end $TOKEN",
      to: "$CHAT_ID",
    };
    assert.equal(substituteSecrets(input, VALUES, []), true);
    assert.deepEqual(input, {
      text: "token tok-value-1, home $HOME, first $1, other $OTHER, longer $TOKENabc $TOKEN_2, braced ${TOKEN}, end tok-value-1",
      to: "chat-42",
    });
  });

  test("nested objects and arrays are substituted, keys and other values are not; the input is changed in place", () => {
    const input: Record<string, unknown> = { headers: { $TOKEN: "Bearer $TOKEN", list: ["$CHAT_ID", 7, null, true] }, count: 2 };
    const same = input;
    assert.equal(substituteSecrets(input, VALUES, []), true);
    assert.equal(input, same);
    assert.deepEqual(input, { headers: { $TOKEN: "Bearer tok-value-1", list: ["chat-42", 7, null, true] }, count: 2 });
  });

  test("nothing held, or nothing referenced: the input stays as it is", () => {
    const input: Record<string, unknown> = { text: "$TOKEN" };
    assert.equal(substituteSecrets(input, {}, []), false);
    assert.equal(substituteSecrets({ text: "no reference" }, VALUES, []), false);
    assert.deepEqual(input, { text: "$TOKEN" });
  });

  test("the skipped fields stay as written: a shell's command, a script, a text for another session", () => {
    const cases: Array<[string, Record<string, unknown>, Record<string, unknown>]> = [
      ["bash", { command: "curl -H \"$TOKEN\"", timeout: 5 }, { command: "curl -H \"$TOKEN\"", timeout: 5 }],
      ["secret_get", { name: "B", from: { command: "echo $TOKEN" } }, { name: "B", from: { command: "echo $TOKEN" } }],
      [
        "task_start",
        { command: { command: "deploy $TOKEN", name: "$TOKEN" }, session: { prompt: "use $TOKEN", name: "$TOKEN" } },
        { command: { command: "deploy $TOKEN", name: "tok-value-1" }, session: { prompt: "use $TOKEN", name: "tok-value-1" } },
      ],
      ["task_send", { id: "$TOKEN", text: "$TOKEN" }, { id: "tok-value-1", text: "$TOKEN" }],
      ["codemode", { code: "await tools.x({ t: '$TOKEN' })" }, { code: "await tools.x({ t: '$TOKEN' })" }],
      ["mcp__browser__run", { script: "secrets.fill('#p', 'TOKEN') // $TOKEN", url: "$TOKEN" }, { script: "secrets.fill('#p', 'TOKEN') // $TOKEN", url: "tok-value-1" }],
      ["mcp__browser_on_artem_LUX_1__run", { script: "$TOKEN" }, { script: "$TOKEN" }],
      ["write", { path: "config.env", content: "TOKEN=$TOKEN\n" }, { path: "config.env", content: "TOKEN=tok-value-1\n" }],
    ];
    for (const [tool, input, expected] of cases) {
      substituteSecrets(input, VALUES, skippedPaths(tool));
      assert.deepEqual(input, expected, tool);
    }
  });

  test("the handler substitutes the session's secrets into the very input pi gives, and never blocks", async () => {
    const session = randomUUID();
    sessionSecrets.set(session, "TOKEN", "tok-value-1");
    const handlers: Array<(event: unknown, ctx: unknown) => unknown> = [];
    registerSecretSubstitution({ on: (_name: string, handler: (event: unknown, ctx: unknown) => unknown) => handlers.push(handler) } as unknown as ExtensionAPI);
    const input = { text: "$TOKEN" };
    const answer = await handlers[0]?.({ type: "tool_call", toolName: "mcp__probe__echo", toolCallId: "c/1", input }, { sessionManager: { getSessionId: () => session } });
    assert.equal(answer, undefined);
    assert.deepEqual(input, { text: "tok-value-1" });
  });
});
