// A session's terminal on a client: the hub's screen and then its stream give the rows the shell
// drew, with their colors; the cursor stands where the shell's does (the TUI's marker before its
// cell); scrolling the history is the client's own and typing comes back to the bottom.

import assert from "node:assert/strict";
import { test } from "node:test";
import type { HubApi } from "./client-model.ts";
import { TerminalModel } from "./terminal-model.ts";
import { cellAt } from "#terminal/mouse.ts";

const unfailing = (error: unknown): never => assert.fail(String(error));

test("a terminal that cannot be opened says so once and waits for the operator; one whose hub went opens again when it is shown", async () => {
  const failures: string[] = [];
  let answer: () => Promise<{ screen: string; seq: number }> = () => Promise.reject(new Error("no shell"));
  const api = { request: (op: string) => (op === "terminal_open" ? answer() : Promise.resolve({})) } as unknown as HubApi;
  let online = true;
  const model = new TerminalModel(
    "n",
    "s",
    "/w",
    () => {
      if (online) {
        return api;
      } else {
        throw new Error("hub n is offline");
      }
    },
    () => undefined,
    (error) => failures.push(String(error)),
  );
  await model.open(20, 4);
  assert.deepEqual(failures, ["Error: no shell"]);
  assert.equal(model.state, "exited", "a drawing opens a closed one only: the failure does not repeat");

  answer = () => Promise.resolve({ screen: "$ ", seq: 0 });
  await model.open(20, 4); // Enter
  assert.equal(model.state, "open");
  online = false;
  model.lost();
  assert.equal(model.state, "closed");
  model.resize(30, 5); // nobody to tell: nothing thrown
  model.input("typed meanwhile");
  model.dispose();
});

test("the screen and the stream, the cursor, the client's own history", async () => {
  const requests: { op: string; args: unknown }[] = [];
  const api = {
    request: async (op: string, args: unknown) => {
      requests.push({ op, args });
      return op === "terminal_open" ? { screen: "\x1b[31mred\x1b[0m line\r\n$ ", seq: 0 } : {};
    },
  } as unknown as HubApi;
  const model = new TerminalModel("n", "s", "/w", () => api, () => undefined, unfailing);
  await model.open(20, 4);
  await model.written();
  assert.equal(model.state, "open");
  assert.deepEqual(requests[0], { op: "terminal_open", args: { session: "s", cwd: "/w", cols: 20, rows: 4 } });

  model.output("echo hi\r\nhi\r\n$ ", 1);
  await model.written();
  const plain = (lines: string[]): string[] => lines.map((line) => line.replace(/\x1b\[[0-9;]*m/g, "").trimEnd());
  const view = model.view("|");
  assert.deepEqual(plain(view.lines), ["red line", "$ echo hi", "hi", "$ |"]);
  assert.match(view.lines[0] ?? "", /\x1b\[0;38;5;1mred/);
  assert.deepEqual(view.cursor, { x: 2, y: 3 });

  // the history: up a line shows the one above, typing comes back down
  model.output("a\r\nb\r\nc\r\n", 2);
  await model.written();
  assert.equal(model.scroll(2), true);
  assert.equal(plain(model.view().lines)[0], "$ echo hi");
  assert.equal(model.view().cursor, undefined);
  model.input("x");
  assert.equal(model.view().cursor !== undefined, true);
  assert.deepEqual(requests.at(-1), { op: "terminal_input", args: { session: "s", data: "x" } });

  model.resize(30, 5);
  assert.deepEqual(requests.at(-1), { op: "terminal_resize", args: { session: "s", cols: 30, rows: 5 } });
  model.exited(0, 3);
  assert.equal(model.state, "exited");
  model.dispose();
});

test("its screen and the output after it make one screen, whatever turn the answer is handled in: output it includes is not drawn twice, output after it is not lost", async () => {
  let answer: ((value: { screen: string; seq: number }) => void) | undefined;
  const api = {
    request: (op: string) => (op === "terminal_open" ? new Promise((resolve) => (answer = resolve)) : Promise.resolve({})),
  } as unknown as HubApi;
  const model = new TerminalModel("n", "s", "/w", () => api, () => undefined, unfailing);
  const opened = model.open(20, 4);
  // the hub sent output 1 and 2 before its answer was handled here (1 is in the screen), 3 after it
  model.output("one\r\n", 1);
  model.output("two\r\n", 2);
  answer?.({ screen: "one\r\n", seq: 1 });
  model.output("three\r\n", 3);
  await opened;
  await model.written();
  const plain = model.view().lines.map((line) => line.replace(/\x1b\[[0-9;]*m/g, "").trimEnd());
  assert.deepEqual(plain.slice(0, 3), ["one", "two", "three"]);
  model.dispose();
});

test("what is typed while the shell starts reaches it, in order, once it runs", async () => {
  const requests: { op: string; args: unknown }[] = [];
  let started: () => void = () => undefined;
  const api = {
    request: async (op: string, args: unknown) => {
      if (op === "terminal_open") {
        await new Promise<void>((resolve) => (started = resolve));
        requests.push({ op, args });
        return { screen: "$ ", seq: 0 };
      } else {
        requests.push({ op, args });
        return {};
      }
    },
  } as unknown as HubApi;
  const model = new TerminalModel("n", "s", "/w", () => api, () => undefined, unfailing);
  model.input("ec"); // shown, not measured yet
  const opening = model.open(20, 4);
  model.input("ho");
  assert.equal(requests.length, 0, "nothing goes before the shell runs");
  started();
  await opening;
  assert.deepEqual(
    requests.map((request) => request.op),
    ["terminal_open", "terminal_input", "terminal_input"],
  );
  assert.deepEqual(
    requests.slice(1).map((request) => (request.args as { data: string }).data),
    ["ec", "ho"],
  );
  model.dispose();
});

test("a task in a terminal: its own size, never a window's; its changes in order, a resize among them; input to its agent; a view cut to its room keeps the cursor", async () => {
  const requests: { op: string; args: unknown }[] = [];
  const calls: { agent: string; record: unknown }[] = [];
  const api = {
    request: async (op: string, args: unknown) => {
      requests.push({ op, args });
      return op === "tty_open" ? { screen: "top\r\n", seq: 2, cols: 30, rows: 6 } : {};
    },
    call: async (agent: string, record: unknown) => {
      calls.push({ agent, record });
      return {};
    },
  } as unknown as HubApi;
  const model = new TerminalModel("n", "t3", "/w", () => api, () => undefined, unfailing, { kind: "task", agent: "a1", task: "t3" });
  assert.equal(model.session, "tty:a1/t3");
  assert.equal(model.fixed, true);
  await model.open(80, 24);
  assert.deepEqual(requests, [{ op: "tty_open", args: { agent: "a1", task: "t3" } }]);
  assert.deepEqual([model.cols, model.rows], [30, 6]);
  model.resize(100, 50);
  assert.deepEqual([model.cols, model.rows], [30, 6], "a window's size is not the task's");
  assert.equal(requests.length, 1, "nothing asked of the hub");

  model.change({ seq: 2, kind: "output", data: "included already" });
  model.change({ seq: 3, kind: "output", data: "a\r\nb\r\nc\r\nd\r\ne" });
  model.change({ seq: 4, kind: "resize", cols: 40, rows: 6 });
  await model.written();
  assert.deepEqual([model.cols, model.rows], [40, 6]);
  const view = model.view(undefined, 3);
  assert.equal(view.lines.length, 3);
  assert.equal(view.top, 3, "the rows around the cursor");
  assert.deepEqual(view.cursor, { x: 1, y: 2 });
  assert.doesNotMatch(model.view().lines.join("\n"), /included already/);

  model.input("q");
  assert.deepEqual(calls, [{ agent: "a1", record: { type: "harness_task_send", taskId: "t3", text: "q" } }]);
  model.change({ seq: 5, kind: "exit", code: 0 });
  assert.equal(model.state, "exited");
  model.detach();
  model.dispose();
});

test("a click into a task taken over, as the web sends it: the cell under the pointer, in the encoding its program asked for; none asked for, nothing", async () => {
  const calls: { agent: string; record: unknown }[] = [];
  const api = {
    request: async (op: string) => (op === "tty_open" ? { screen: "", seq: 0, cols: 40, rows: 10 } : {}),
    call: async (agent: string, record: unknown) => {
      calls.push({ agent, record });
      return {};
    },
  } as unknown as HubApi;
  const model = new TerminalModel("n", "t3", "/w", () => api, () => undefined, unfailing, { kind: "task", agent: "a1", task: "t3" });
  await model.open(40, 10);
  // a cell 8×16 pixels, the screen's padding of 2 before its first column (TerminalView.tsx)
  const cell = { width: 8, height: 16 };
  const at = cellAt({ x: 2 + 8 * 4 + 3, y: 16 * 2 + 5 }, cell, { x: 2, y: 0 });
  assert.deepEqual(at, { col: 5, row: 3 });

  assert.equal(model.pointer({ kind: "click", ...at }), false, "the program asked for no mouse: nothing sent");
  assert.equal(calls.length, 0);

  model.change({ seq: 1, kind: "output", data: "\x1b[?1000h\x1b[?1006h" });
  await model.written();
  assert.equal(model.pointer({ kind: "click", ...at }), true);
  assert.deepEqual(calls, [{ agent: "a1", record: { type: "harness_task_send", taskId: "t3", text: "\x1b[<0;5;3M\x1b[<0;5;3m" } }]);

  model.change({ seq: 2, kind: "output", data: "\x1b[?1006l" });
  await model.written();
  model.pointer({ kind: "click", ...at });
  assert.deepEqual(calls[calls.length - 1]?.record, { type: "harness_task_send", taskId: "t3", text: `\x1b[M${String.fromCharCode(32, 37, 35)}\x1b[M${String.fromCharCode(35, 37, 35)}` }, "the default encoding once SGR is off");
  model.dispose();
});
