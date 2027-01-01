// A task in a terminal, as the model and the operator use it: the model starts the real `harness`
// (HARNESS_BUNDLE's bin/harness on a stand's home of its own) in a tty task, waits until its window
// shows, clicks into it, waits for its answer, keeps its screen as a picture and as text, resizes it
// and stops it. The operator's own window (the bundle's, on the outer home) shows the task, takes it
// over with its key and types into it: the inner screen shows it to the model. A client of the hub
// opens the same screen (tty_open) and gets its numbered changes. Skipped without a bundle.

import assert from "node:assert/strict";
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { PNG } from "pngjs";
import type { HubEvent } from "#protocol/hub.ts";
import type { TtyChange } from "#protocol/tty.ts";
import { ProductTui, productEnv } from "#testkit/drivers/product.ts";
import { createStand, createStandHome, type Stand, type StandHome } from "#testkit/stand/stand.ts";
import { until, untilValue } from "#testkit/wait.ts";

const bundle = process.env.HARNESS_BUNDLE;
const skip = bundle === undefined || bundle === "" ? "HARNESS_BUNDLE is not set (nix/check.nix sets it)" : false;

const stands: Stand[] = [];
const homes: StandHome[] = [];
const windows: ProductTui[] = [];
after(async () => {
  for (const window of windows.splice(0)) {
    await window.stop();
  }
  for (const stand of stands.splice(0)) {
    await stand.down();
  }
  for (const home of homes.splice(0)) {
    home.remove();
  }
});

/** The tool results of a request, as the model got them: each one's text. */
function toolResults(request: unknown): string[] {
  const messages = (request as { context?: { messages?: { role: string; content?: { type: string; text?: string }[] }[] } }).context?.messages ?? [];
  return messages.filter((message) => message.role === "toolResult").map((message) => (message.content ?? []).map((part) => part.text ?? "").join(""));
}

/** A shell script that runs the bundle's window on a home: the window's environment as a test's product window has it. */
function innerWindow(home: StandHome, path: string): string {
  const env = productEnv({ bundle: bundle ?? "", home });
  const exported = Object.entries(env)
    .filter(([name, value]) => process.env[name] !== value)
    .map(([name, value]) => `export ${name}='${value.replace(/'/g, "'\\''")}'`);
  writeFileSync(path, ["#!/bin/sh", ...exported, `cd '${home.project}'`, `exec '${join(bundle ?? "", "bin/harness")}' '${home.project}'`, ""].join("\n"));
  chmodSync(path, 0o755);
  return path;
}

describe("a task in a terminal", { skip }, () => {
  test("the model drives the real harness in a tty task; the operator's window shows it, takes it over and types into it", async () => {
    // the operator's window holds the outer hub, the bundle's agents with it (their manifest draws the picture)
    const outer = createStandHome();
    homes.push(outer);
    const inner = await createStand({});
    stands.push(inner);
    const script = innerWindow(inner, join(outer.root, "inner-window.sh"));
    outer.script([
      { toolCalls: [{ name: "task_start", args: { command: { command: script, name: "inner", timeout_seconds: null, expected_seconds: null, terminal: { columns: 100, rows: 30 } } } }], on: "operator" },
      { toolCalls: [{ name: "output_get", args: { id: "t1", wait_until_screen_matches: "\\+ add" } }], on: "operator" },
      // the operator types while this turn waits for the screen to show it
      { toolCalls: [{ name: "output_get", args: { id: "t1", wait_until_screen_matches: "hello-operator" } }], on: "operator" },
      { toolCalls: [{ name: "task_send", args: { id: "t1", mouse: { action: "click", cell: [3, 3] } } }], on: "operator" },
      { toolCalls: [{ name: "output_get", args: { id: "t1", wait_until_settled: true } }], on: "operator" },
      { toolCalls: [{ name: "output_get", args: { id: "t1", as_image: true, file: true } }], on: "operator" },
      { toolCalls: [{ name: "task_send", args: { id: "t1", resize: { columns: 90, rows: 28 } } }], on: "operator" },
      { toolCalls: [{ name: "output_get", args: { id: "t1", wait_until_settled: true } }], on: "operator" },
      { toolCalls: [{ name: "task_stop", args: { id: "t1" } }], on: "operator" },
      { text: "done driving it", on: "operator" },
      // the task's end, handled in the mode it was started in
      { text: "its end seen", on: "event" },
    ]);
    const window = await ProductTui.start({ bundle: bundle ?? "", home: outer, columns: 120, rows: 40 });
    windows.push(window);
    await window.type("drive the inner window");
    await window.submit();

    // the window's screen once the model saw it (its third request holds the wait's answer)
    await until(() => outer.requests().length >= 3, "the model saw the inner window");
    const [, shown] = toolResults(outer.requests().at(-1));
    assert.match(shown ?? "", /\nscreen:\n {2}columns: 100\n {2}rows: 30\n/);
    assert.match(shown ?? "", /\+ add/);

    // a client of the hub opens the same screen and follows its changes
    const client = await window.hub();
    const { agents } = await client.request("agents_list", {});
    const agent = agents[0]?.id ?? assert.fail("the session's agent");
    const changes: TtyChange[] = [];
    client.onEvent((event: HubEvent) => {
      if (event.ev === "tty" && event.agent === agent && event.task === "t1") {
        changes.push(event.change);
      } else {
        // another event
      }
    });
    const opened = await client.request("tty_open", { agent, task: "t1" });
    assert.deepEqual([opened.cols, opened.rows], [100, 30]);
    assert.match(opened.screen, /\+ add/);

    // the operator: the task shown in the window, taken over with its key, typed into
    await window.act("items.next");
    await window.waitForText((text) => text.includes("t1 · inner · 100×30") && text.includes("takes it over"));
    await window.act("terminal.toggle");
    await window.waitForText((text) => text.includes("gives it back"));
    await window.type("hello-operator");
    // the model sees it and drives on to its end; the window's copy of the task's screen shows it too
    await until(() => outer.requests().some((request) => toolResults(request).some((result) => result.includes("screen_matched: true") && result.includes("hello-operator"))), "the model saw what the operator typed");
    await window.waitForText((text) => text.includes("hello-operator"));
    // given back, the session shown again: its last answer
    await window.act("terminal.toggle");
    await window.act("items.prev");
    await window.waitForText((text) => text.includes("done driving it"));

    const results = toolResults(outer.requests().at(-1));
    const [, , typed, clicked, settled, kept, resized, afterResize, stopped] = results;
    assert.match(typed ?? "", /\nscreen_matched: true/, "the model sees what the operator typed in its window");
    assert.match(typed ?? "", /hello-operator/);
    assert.doesNotMatch(clicked ?? "", /refused|outside the screen/, `the window asked for the mouse: ${clicked}`);
    assert.match(settled ?? "", /\nscreen:\n {2}columns: 100\n {2}rows: 30\n/);
    const image = /\nimage:\n {2}path: (\S+\.png)/.exec(kept ?? "")?.[1] ?? "";
    const snapshot = /\nfile:\n {2}path: (\S+\.txt)/.exec(kept ?? "")?.[1] ?? "";
    assert.ok(existsSync(image) && existsSync(snapshot), kept);
    const picture = PNG.sync.read(readFileSync(image));
    assert.ok(picture.width > 100 && picture.height > 30, "the PNG decodes");
    assert.match(readFileSync(snapshot, "utf8"), /\+ add/);
    assert.match(resized ?? "", /t1/);
    assert.match(afterResize ?? "", /\nscreen:\n {2}columns: 90\n {2}rows: 28\n/);
    assert.match(stopped ?? "", /state: stopped/);

    // the client's copy: every change after its screen, numbered without a gap, the resize among them
    await until(() => changes.some((change) => change.kind === "exit"), "the task's exit reached the client");
    const followed = changes.filter((change) => change.seq > opened.seq);
    assert.deepEqual(followed.map((change) => change.seq), followed.map((_, index) => opened.seq + 1 + index));
    assert.ok(followed.some((change) => change.kind === "resize" && change.cols === 90 && change.rows === 28));
    const typedChange = await untilValue(() => changes.find((change) => change.kind === "output" && change.data.includes("hello-operator")), "what the operator typed drawn in the stream");
    assert.ok(typedChange.seq > opened.seq);
    client.close();
  });
});
