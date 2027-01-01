// What lies around the field, the same in the TUI and the web: after the transcript a blank line,
// the queue, the run going on (a turning spinner and PLANNING / BUILDING, no hint), the window's fresh
// notices, the extensions' widgets next to the field; under it the session's gate line, its place
// and cost, the extensions' statuses. A tool call's arguments show while the model writes them.

import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { WebDriver } from "#testkit/drivers/web.ts";
import { defineScenario, runScenario } from "#testkit/scenario/scenario.ts";

const unavailable = WebDriver.available();

/** A command long enough to be written over a few seconds by the slow model. */
const LONG = `printf '%s\\n' ${Array.from({ length: 24 }, (_, index) => `word${index}`).join(" ")}`;

/** The row of the first line matching, or -1. */
function row(lines: string[], pattern: RegExp, from = 0): number {
  const index = lines.slice(from).findIndex((line) => pattern.test(line));
  return index === -1 ? -1 : index + from;
}

export const scenario = defineScenario({
  name: "around the field",
  // the model writes slowly: a turn is watched while it is written
  stand: { tokensPerSecond: 40 },
  clients: { tui: { kind: "tui", columns: 140, rows: 40 }, web: { kind: "web" } },
  steps: [
    {
      name: "the TUI: a call's arguments show while written; PLANNING under the queue, over the field, its spinner turning",
      async run({ stand, clients: { tui } }) {
        // the queued message steers the run: the turn after the call answers it too
        stand.script([{ toolCalls: [{ name: "bash", args: { command: LONG, timeout_seconds: 600 } }], writing: "tui-args" }, { text: "ran it" }]);
        await tui.type("run the long command");
        await tui.submit();
        // the command's start is drawn before the model has written all of it
        await tui.waitForText((screen) => screen.includes("printf '%s\\n' word0"));
        assert.notEqual(tui.screen().agent?.streaming, undefined, "still being written");
        assert.ok(!tui.text().includes("word23"), "its end not written yet");
        assert.equal(tui.screen().zones.aboveEditor.running, "PLANNING");
        // the spinner turns while the run goes on
        const frameOf = (text: string): string | undefined => /([⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]) PLANNING/.exec(text)?.[1];
        const before = frameOf(await tui.waitForText((text) => frameOf(text) !== undefined));
        await tui.waitForText((text) => frameOf(text) !== undefined && frameOf(text) !== before);

        // a message sent meanwhile waits in the queue with its key's hint, over the run going on
        await tui.type("and then this");
        await tui.submit();
        const lines = (await tui.waitForText((screen) => screen.includes("⤷") && screen.includes("ctrl+u edit"))).split("\n");
        const queued = row(lines, /⤷/);
        const hint = row(lines, /ctrl\+u edit/);
        const running = row(lines, /[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏] PLANNING$|[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏] PLANNING /);
        assert.ok(queued !== -1 && hint === queued + 1 && running === hint + 1, `the queue and its hint right over the run:\n${lines.join("\n")}`);
        assert.ok(!/esc to stop/i.test(lines.join("\n")), "pi's own stop hint is not shown");
        stand.open("tui-args");
        await tui.waitForText((screen) => screen.includes("ran it") && !screen.includes("PLANNING"));
      },
    },
    {
      name: "a thinking begun says so in both clients until its first words, which take its place",
      async run({ stand, clients: { tui, web } }) {
        // the browser may show a folder's choice still: the session came to the hub with its first message.
        // It follows the session before the run it watches: the stream from its start, not a snapshot
        // taken while the scripted model holds the thinking's first words (already in its partial message)
        await web.waitForScreen((screen) => screen.tabs.length > 0);
        if ((await web.screen()).editor !== "editor") {
          await web.page.keyboard.press("Escape");
        } else {
          // on the session already
        }
        await web.waitForText((text) => text.includes("ran it"));
        stand.script([{ thinking: "weighing the two ways", text: "thought it over", mulling: "words" }]);
        await tui.type("think about it");
        await tui.submit();
        await tui.waitForText((screen) => screen.includes("thinking..."));
        await web.waitForText((text) => text.includes("thinking..."));
        stand.open("words");
        await tui.waitForText((screen) => screen.includes("weighing the two ways") && screen.includes("thought it over") && !screen.includes("thinking..."));
        await web.waitForText((text) => text.includes("weighing the two ways") && text.includes("thought it over") && !text.includes("thinking..."));
      },
    },
    {
      name: "the TUI: a blank line after the transcript; a fresh notice over the widgets; under the field the gate, the place, the statuses",
      async run({ clients: { tui } }) {
        await tui.type("/probe-widget one");
        await tui.submit();
        await tui.waitForText((screen) => screen.includes("probe widget one") && screen.includes("probe status one"));
        tui.workbench.notify("warning", "a fresh notice");
        const lines = (await tui.waitForText((screen) => screen.includes("a fresh notice"))).split("\n");
        const notice = row(lines, /a fresh notice/);
        const widget = row(lines, /probe widget one/);
        const border = row(lines, /─{20}/, widget);
        // the gate, the account the hub runs as, the session, the panel's key at its end
        const gate = row(lines, /✻ you shall not pass ✻ alice@harness ✻ session \S+ ✻ \[ctrl\+\\\] for menu/, border + 1);
        const place = row(lines, /scenario\/scripted · ctx/, border + 1);
        const statuses = row(lines, /probe status one/, border + 1);
        assert.ok(widget === notice + 1 && border === widget + 1, `the notice, then the widget, next to the field:\n${lines.join("\n")}`);
        assert.match(lines[notice - 1] ?? "", /^[\s│]*$/, "a blank line after the transcript");
        assert.ok(gate > border && place === gate + 1 && statuses === place + 1, `under the field: the gate, the place, the statuses:\n${lines.join("\n")}`);
      },
    },
    {
      name: "the web: BUILDING over the field; a call's arguments while written; the same lines around the field",
      async run({ stand, clients: { web } }) {
        if (unavailable !== undefined) {
          return; // no browser outside the bundle
        } else {
          // the session reached the web with its first message
          await web.waitForScreen((screen) => screen.tabs.length > 0);
          if ((await web.screen()).editor !== "editor") {
            await web.page.keyboard.press("Escape");
          } else {
            // on the session already
          }
          await web.waitForScreen((screen) => screen.editor === "editor");
          // a read (no gate asks for it in BUILD) of a long path
          const path = `/tmp/${Array.from({ length: 24 }, (_, index) => `item${index}`).join("-")}.txt`;
          stand.script([{ toolCalls: [{ name: "read", args: { path } }], writing: "web-args" }, { text: "built" }]);
          await web.type("!build it");
          await web.submit();
          await web.waitForText((text) => text.includes("/tmp/item0-item1"));
          assert.ok(!(await web.text()).includes("item23"), "its end not written yet");
          await web.waitForText((text) => /[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏] BUILDING/.test(text));
          stand.open("web-args");
          await web.waitForText((text) => text.includes("built") && !text.includes("BUILDING"));

          await web.waitForText((text) => text.includes("probe widget one"));
          const text = await web.text();
          // the lines around the field are the page's last ones
          const at = (needle: string): number => text.lastIndexOf(needle);
          assert.ok(at("probe widget one") !== -1 && at("✻ you shall not pass ✻ alice@harness ✻ session ") > at("probe widget one"), text);
          assert.match(text, /✻ session \S+ ✻ \[ctrl\+\\\] for menu/, "the panel's key at the gate line's end");
          assert.ok(at("/project · scenario/scripted") > at("✻ you shall not pass ✻ alice@harness ✻ session "), "the place after the gate line");
          assert.ok(at("probe status one") > at("/project · scenario/scripted"), "the statuses last");
        }
      },
    },
    {
      name: "a tool running counts its time in both clients, Took once done; the session is named by its folder, not by its first question",
      async run({ stand, clients: { tui, web } }) {
        assert.deepEqual(
          tui.workbench.tabs().map((tab) => tab.title),
          ["project"],
          "no name from a question",
        );
        // the tool runs until both clients have seen its time counting
        const counted = join(stand.root, "counted");
        stand.script([{ toolCalls: [{ name: "bash", args: { command: `while [ ! -e ${counted} ]; do sleep 0.05; done; echo slept`, timeout_seconds: 600 } }] }, { text: "waited" }]);
        await tui.type("wait a little");
        await tui.submit();
        const seconds = (text: string): number => Number(/Elapsed (\d+\.\d)s/.exec(text)?.[1] ?? "-1");
        const first = seconds(await tui.waitForText((text) => seconds(text) >= 0));
        await tui.waitForText((text) => seconds(text) >= first + 1);
        if (unavailable === undefined) {
          const shown = seconds(await web.waitForText((text) => seconds(text) >= 0));
          await web.waitForText((text) => seconds(text) >= shown + 1);
          writeFileSync(counted, "");
          await web.waitForText((text) => /Took \d+\.\ds/.test(text) && text.includes("waited"));
        } else {
          // no browser outside the bundle
          writeFileSync(counted, "");
        }
        await tui.waitForText((text) => /Took \d+\.\ds/.test(text) && text.includes("waited"));
      },
    },
    {
      name: "a notice of several lines shows whole over the field, each line in order, in both clients",
      async run({ clients: { tui, web } }) {
        await tui.type("/probe-notify Servers need attention:|  one: failed to connect|Run /mcp to fix.");
        await tui.submit();
        const lines = (await tui.waitForText((text) => text.includes("Run /mcp to fix."))).split("\n");
        const head = row(lines, /Servers need attention:/);
        assert.ok(head >= 0 && /one: failed to connect/.test(lines[head + 1] ?? "") && /Run \/mcp to fix\./.test(lines[head + 2] ?? ""), `the notice's three lines in order:\n${lines.join("\n")}`);
        if (unavailable === undefined) {
          const page = await web.waitForText((text) => text.includes("Run /mcp to fix."));
          const at = ["Servers need attention:", "one: failed to connect", "Run /mcp to fix."].map((part) => page.indexOf(part));
          assert.ok(at.every((index, place) => index >= 0 && (place === 0 || index > (at[place - 1] ?? -1))), `the web shows them in order:\n${page}`);
        } else {
          // no browser outside the bundle
        }
      },
    },
  ],
});

runScenario(scenario);
