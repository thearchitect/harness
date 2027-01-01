// ask_secret in the TUI and the web: the dialog says what the secret is, what for, where to get it
// and where it is kept; the operator answers as at a gate — saves the value (with a comment), declines
// with a comment (the model goes on with it), or stops the run. The value reaches neither the model,
// the transcript, the screen nor the logs; a call with an empty description field opens no dialog.

import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { readLogs } from "#hub/log-files.ts";
import { WebDriver } from "#testkit/drivers/web.ts";
import { defineScenario, runScenario } from "#testkit/scenario/scenario.ts";
import type { Stand } from "#testkit/stand/stand.ts";
import { until } from "#testkit/wait.ts";

const unavailable = WebDriver.available();

const ESC = "\x1b";
const TAB = "\t";
const DOWN = "\x1b[B";
const ENTER = "\r";
const CTRL_ENTER = "\x1b[13;5u";

const ASK = { name: "TOKEN", what: "A GitHub token with the repo scope", purpose: "To push this branch", source: "github.com → Settings → Tokens", kept: "Only in this session's memory" };

/** Every session file of the hub, as one text. */
function sessionFiles(sessions: string): string {
  return readdirSync(sessions, { recursive: true, encoding: "utf8" })
    .filter((file) => file.endsWith(".jsonl"))
    .map((file) => readFileSync(join(sessions, file), "utf8"))
    .join("\n");
}

/** Everything the model was sent, as one text. */
function sent(stand: { requests(): unknown[] }): string {
  return JSON.stringify(stand.requests());
}

export const scenario = defineScenario({
  name: "ask_secret",
  clients: { tui: { kind: "tui", columns: 120, rows: 40 }, web: { kind: "web" } },
  steps: [
    {
      name: "the TUI: every field shown; the value saved with a comment, the model told the comment, never the value",
      async run({ stand, clients: { tui } }) {
        stand.script([{ toolCalls: [{ name: "ask_secret", args: ASK }] }, { text: "token taken" }]);
        await tui.type("push it");
        await tui.submit();
        const shown = await tui.waitForText((screen) => screen.includes("Where to get it"));
        for (const line of ["What: A GitHub token with the repo scope", "For: To push this branch", "Where to get it: github.com → Settings → Tokens", "Kept: Only in this session's memory"]) {
          assert.ok(shown.includes(line), line);
        }
        await tui.type("tok-value-1");
        await tui.press(TAB); // → options, Save chosen
        await tui.type("keep it short"); // typing goes into the comment
        await tui.press(CTRL_ENTER);
        await tui.waitForText((screen) => screen.includes("token taken"));
        assert.match(sent(stand), /Stored as \$TOKEN/);
        assert.match(sent(stand), /The operator adds: keep it short/);
        assert.ok(!sent(stand).includes("tok-value-1"), "the model never got the value");
        assert.ok(!tui.text().includes("tok-value-1"), "never on the screen");
        await tui.flushLog();
        assert.ok(!JSON.stringify(readLogs(stand.layout.log)).includes("tok-value-1"), "never in the logs");
      },
    },
    {
      name: "the secret in a command's output, run itself or through codemode: masked for the model, the transcript, the screen and the logs",
      async run({ stand, clients: { tui } }) {
        stand.script([
          {
            toolCalls: [
              { name: "bash", args: { command: "printf 'got %s\\n' \"$TOKEN\"", timeout_seconds: 10 } },
              { name: "codemode", args: { code: "const run = await tools.bash({ command: 'printf \"nested %s\\\\n\" \"$TOKEN\"', timeout_seconds: 10 }); text(run.stdout);" } },
            ],
          },
          { text: "printed it" },
        ]);
        await tui.type("print it");
        await tui.submit();
        await tui.waitForText((screen) => screen.includes("printed it"));
        assert.match(sent(stand), /got \*{16}/);
        assert.match(sent(stand), /nested \*{16}/);
        assert.ok(!sent(stand).includes("tok-value-1"), "the model never got the value");
        assert.ok(!tui.text().includes("tok-value-1"), "never on the screen");
        assert.ok(!sessionFiles(stand.layout.sessions).includes("tok-value-1"), "never in the transcript");
        await tui.flushLog();
        assert.ok(!JSON.stringify(readLogs(stand.layout.log)).includes("tok-value-1"), "never in the logs");
      },
    },
    {
      name: "the TUI: No needs a comment; declined, the model gets the comment and goes on",
      async run({ stand, clients: { tui } }) {
        stand.script([{ toolCalls: [{ name: "ask_secret", args: ASK }] }, { text: "going on without it" }]);
        await tui.type("push again");
        await tui.submit();
        await tui.waitForText((screen) => screen.includes("Where to get it"));
        await tui.press(ESC); // value → options
        await tui.press(DOWN); // No (why?)
        await tui.press(ENTER);
        await tui.waitForText((screen) => screen.includes("No (why?) requires a comment"));
        await tui.type("use the deploy key instead");
        await tui.press(CTRL_ENTER);
        await tui.waitForText((screen) => screen.includes("going on without it"));
        assert.match(sent(stand), /The operator declined to enter the secret \$TOKEN: use the deploy key instead/);
      },
    },
    {
      name: "the TUI: Esc in the options stops the run; the model is not asked again",
      async run({ stand, clients: { tui } }) {
        // only the call: after Stop the model is asked nothing more (a reply scripted would wait for the next step)
        stand.script([{ toolCalls: [{ name: "ask_secret", args: ASK }] }]);
        await tui.type("push once more");
        await tui.submit();
        await tui.waitForText((screen) => screen.includes("Where to get it"));
        const asked = stand.requests().length;
        await tui.press(TAB); // → options
        await tui.press(ESC); // = Stop
        // the run's end is the decision: after it, no request was made
        await until(() => tui.screen().zones.aboveEditor.running === undefined && tui.text().includes("stopped the run"), "the run ended at the secret");
        assert.equal(stand.requests().length, asked, "no request after Stop");
      },
    },
    {
      name: "a field left empty: no dialog, the model is told which",
      async run({ stand, clients: { tui } }) {
        stand.script([{ toolCalls: [{ name: "ask_secret", args: { ...ASK, source: " " } }] }, { text: "will describe it" }]);
        await tui.type("ask badly");
        await tui.submit();
        await tui.waitForText((screen) => screen.includes("will describe it"));
        assert.match(sent(stand), /Not asked: `source` is empty/);
        assert.equal(tui.screen().input, "editor", "no dialog opened");
      },
    },
    {
      name: "the web: every field shown; Save with comment, Decline with comment, Stop",
      async run({ stand, clients: { web } }) {
        if (unavailable !== undefined) {
          return; // no browser outside the bundle
        } else {
          await webAnswers(stand, web);
        }
      },
    },
  ],
});

/** The web's three answers, on the session the TUI's steps made. */
async function webAnswers(stand: Stand, web: WebDriver): Promise<void> {
  // the session reached the web with its first message
  await web.waitForScreen((screen) => screen.tabs.length > 0);
  if ((await web.screen()).editor !== "editor") {
    await web.page.keyboard.press("Escape");
  } else {
    // on the session already
  }

  // save with a comment
  stand.script([{ toolCalls: [{ name: "ask_secret", args: ASK }] }, { text: "web token taken" }]);
  await web.type("push from the web");
  await web.submit();
  await web.waitForScreen((screen) => screen.editor === "interaction");
  for (const line of ["What: A GitHub token with the repo scope", "For: To push this branch", "Where to get it: github.com → Settings → Tokens", "Kept: Only in this session's memory"]) {
    await web.see(web.page.getByText(line, { exact: true }));
  }
  await web.page.getByRole("textbox", { name: "Secret value" }).fill("web-value-2");
  await web.page.getByRole("button", { name: "Save with comment" }).click();
  await web.page.getByRole("textbox", { name: "Comment" }).fill("from the browser");
  await web.page.getByRole("button", { name: "Save with this comment" }).click();
  await web.see(web.page.getByText("web token taken", { exact: true }));
  assert.match(sent(stand), /The operator adds: from the browser/);
  assert.ok(!sent(stand).includes("web-value-2"));

  // decline with a comment
  stand.script([{ toolCalls: [{ name: "ask_secret", args: ASK }] }, { text: "web goes on" }]);
  await web.type("push again from the web");
  await web.submit();
  await web.waitForScreen((screen) => screen.editor === "interaction");
  await web.page.getByRole("button", { name: "Decline with comment" }).click();
  await web.page.getByRole("textbox", { name: "Comment" }).fill("not this one");
  await web.page.getByRole("button", { name: "Decline with this comment" }).click();
  await web.see(web.page.getByText("web goes on", { exact: true }));
  assert.match(sent(stand), /declined to enter the secret \$TOKEN: not this one/);

  // stop: the run ends, no request after it
  stand.script([{ toolCalls: [{ name: "ask_secret", args: ASK }] }]);
  await web.type("push a third time");
  await web.submit();
  await web.waitForScreen((screen) => screen.editor === "interaction");
  const asked = stand.requests().length;
  await web.page.getByRole("button", { name: "Stop", exact: true }).click();
  await web.waitForScreen((screen) => screen.editor !== "interaction" && !screen.working);
  assert.equal(stand.requests().length, asked, "no request after Stop");
  assert.ok(!JSON.stringify(readLogs(stand.layout.log)).includes("web-value-2"), "never in the logs");
}

await runScenario(scenario);
