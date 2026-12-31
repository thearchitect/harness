import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { describe, test } from "node:test";
import { secretValueProblem } from "#protocol/interactions.ts";
import { SECRET_MASK, secretNameProblem, sessionSecrets } from "./secrets.ts";

describe("session secrets", () => {
  test("a secret's name is a variable name not already in the agent's environment", () => {
    assert.equal(secretNameProblem("GITHUB_TOKEN"), undefined);
    assert.equal(secretNameProblem("_KEY2"), undefined);
    assert.match(secretNameProblem("2KEY") ?? "", /is not a variable name/);
    assert.match(secretNameProblem("github_token") ?? "", /is not a variable name/);
    assert.match(secretNameProblem("PATH") ?? "", /PATH is already set in the agent's environment/);
  });

  test("a value has at least four characters, counted as characters, not UTF-16 units", () => {
    assert.match(secretValueProblem("abc") ?? "", /at least 4 characters/);
    assert.match(secretValueProblem("😀😀😀") ?? "", /at least 4 characters/);
    assert.equal(secretValueProblem("abcd"), undefined);
  });

  test("bash commands of a session get its secrets, the latest value of each, and no other session's", () => {
    const [session, other] = [randomUUID(), randomUUID()];
    sessionSecrets.set(session, "API_KEY", "first-value");
    sessionSecrets.set(session, "API_KEY", "second-value");
    sessionSecrets.set(session, "DB_PASSWORD", "hunter2-db");

    assert.deepEqual(sessionSecrets.env(session), { API_KEY: "second-value", DB_PASSWORD: "hunter2-db" });
    assert.equal(sessionSecrets.has(session, "API_KEY"), true);
    assert.deepEqual(sessionSecrets.env(other), {});
    assert.equal(sessionSecrets.has(other, "API_KEY"), false);
  });

  test("every occurrence of a session's secret in a tool result is masked, longer secrets first; other sessions' results stay as they are", () => {
    const [session, other] = [randomUUID(), randomUUID()];
    sessionSecrets.set(session, "SHORT", "token");
    sessionSecrets.set(session, "LONG", "token-extended");
    const result = {
      content: [{ type: "text", text: "a token-extended and a token, token" }],
      structuredContent: { output: ["token"], exitCode: 0 },
      details: { nested: { fullOutput: "x token-extended y" }, truncated: false, path: null },
    };

    assert.deepEqual(sessionSecrets.mask(session, result), {
      changed: true,
      value: {
        content: [{ type: "text", text: `a ${SECRET_MASK} and a ${SECRET_MASK}, ${SECRET_MASK}` }],
        structuredContent: { output: [SECRET_MASK], exitCode: 0 },
        details: { nested: { fullOutput: `x ${SECRET_MASK} y` }, truncated: false, path: null },
      },
    });
    assert.deepEqual(sessionSecrets.mask(session, { content: [{ type: "text", text: "nothing here" }] }), {
      changed: false,
      value: { content: [{ type: "text", text: "nothing here" }] },
    });
    assert.deepEqual(sessionSecrets.mask(other, result), { changed: false, value: result });
  });

  test("a text masks its session's secrets, every held value whatever its length; an empty one masks nothing", () => {
    const [session, other] = [randomUUID(), randomUUID()];
    sessionSecrets.set(session, "PIN", "4242");
    sessionSecrets.set(session, "EMPTY", "");

    assert.equal(sessionSecrets.maskText(session, "pin 4242."), `pin ${SECRET_MASK}.`);
    assert.equal(sessionSecrets.maskText(session, "nothing"), "nothing");
    assert.equal(sessionSecrets.maskText(other, "pin 4242"), "pin 4242");
  });

  test("a record of the agent's log masks the secrets of every session it holds", () => {
    const [one, two] = [randomUUID(), randomUUID()];
    sessionSecrets.set(one, "ONE", "value-of-one");
    sessionSecrets.set(two, "TWO", "value-of-two");

    assert.deepEqual(sessionSecrets.maskHeld({ event: "tool_end", result: "value-of-one and value-of-two", list: ["value-of-two"], ms: 3 }), {
      event: "tool_end",
      result: `${SECRET_MASK} and ${SECRET_MASK}`,
      list: [SECRET_MASK],
      ms: 3,
    });
  });
});
