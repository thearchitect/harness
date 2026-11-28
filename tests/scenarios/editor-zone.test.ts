// What lies around the field, the same in the TUI and the web: after the transcript a blank line,
// the queue, the run going on (planning… / building… / working…, no hint), the window's fresh
// notices, the extensions' widgets next to the field; under it the session's gate line, its place
// and cost, the extensions' statuses. A tool call's arguments show while the model writes them.

import assert from "node:assert/strict";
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
      name: "the TUI: a call's arguments show while written; planning… under the queue, over the field",
      async run({ stand, clients: { tui } }) {
        // the queued message steers the run: the turn after the call answers it too
        stand.script([{ toolCalls: [{ name: "bash", args: { command: LONG } }] }, { text: "ran it" }]);
        await tui.type("run the long command");
        await tui.submit();
        // the command's start is drawn before the model has written all of it
        await tui.waitForText((screen) => screen.includes("printf '%s\\n' word0"));
        assert.notEqual(tui.screen().agent?.streaming, undefined, "still being written");
        assert.ok(!tui.text().includes("word23"), "its end not written yet");
        assert.equal(tui.screen().zones.aboveEditor.running, "planning…");

        // a message sent meanwhile waits in the queue, over the run going on
        await tui.type("and then this");
        await tui.submit();
        const lines = (await tui.waitForText((screen) => screen.includes("⤷"))).split("\n");
        const queued = row(lines, /⤷/);
        const running = row(lines, /⠿ planning…/);
        assert.ok(queued !== -1 && running === queued + 1, `the queue right over the run:\n${lines.join("\n")}`);
        assert.ok(!lines.join("\n").includes("Esc to stop"));
        await tui.waitForText((screen) => screen.includes("ran it") && !screen.includes("⠿"), 30_000);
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
        const gate = row(lines, /✻ you shall not pass ✻ session /, border + 1);
        const place = row(lines, /scenario\/scripted · ctx/, border + 1);
        const statuses = row(lines, /probe status one/, border + 1);
        assert.ok(widget === notice + 1 && border === widget + 1, `the notice, then the widget, next to the field:\n${lines.join("\n")}`);
        assert.match(lines[notice - 1] ?? "", /^[\s│]*$/, "a blank line after the transcript");
        assert.ok(gate > border && place === gate + 1 && statuses === place + 1, `under the field: the gate, the place, the statuses:\n${lines.join("\n")}`);
      },
    },
    {
      name: "the web: building… over the field; a call's arguments while written; the same lines around the field",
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
          stand.script([{ toolCalls: [{ name: "read", args: { path } }] }, { text: "built" }]);
          await web.type("!build it");
          await web.submit();
          await web.waitForText((text) => text.includes("/tmp/item0-item1"));
          assert.ok(!(await web.text()).includes("item23"), "its end not written yet");
          await web.waitForText((text) => text.includes("⠿ building…"));
          await web.waitForText((text) => text.includes("built") && !text.includes("⠿"), 30_000);

          await web.waitForText((text) => text.includes("probe widget one"));
          const text = await web.text();
          // the lines around the field are the page's last ones
          const at = (needle: string): number => text.lastIndexOf(needle);
          assert.ok(at("probe widget one") !== -1 && at("✻ you shall not pass ✻ session ") > at("probe widget one"), text);
          assert.ok(at("/project · scenario/scripted") > at("✻ you shall not pass ✻ session "), "the place after the gate line");
          assert.ok(at("probe status one") > at("/project · scenario/scripted"), "the statuses last");
        }
      },
    },
  ],
});

runScenario(scenario);
