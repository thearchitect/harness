// Where a transcript is seen, one model for every client (transcript-viewport.ts), checked by the
// same steps in the TUI and the web: a long session opens at its end; the reader's scroll up leaves
// it, and the ranges of entries that arrive above meanwhile do not move what is in sight; back at the
// end the view follows it again, a new answer in sight.

import assert from "node:assert/strict";
import { resolve } from "node:path";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { cwdSessionsDir } from "#protocol/layout.ts";
import { WebDriver } from "#testkit/drivers/web.ts";
import type { Stand } from "#testkit/stand/stand.ts";
import { defineScenario, runScenario } from "#testkit/scenario/scenario.ts";

const unavailable = WebDriver.available();

/** Question and answer pairs of the stored session: three ranges of entries and more. */
const PAIRS = 1600;

/** A stored session as pi writes it: questions and answers in turn. */
function storedSession(stand: Stand): { id: string; path: string } {
  const session = SessionManager.create(stand.project, cwdSessionsDir(stand.layout.sessions, resolve(stand.project)));
  for (let index = 0; index < PAIRS; index += 1) {
    session.appendMessage({ role: "user", content: [{ type: "text", text: `question ${index}` }], timestamp: Date.now() });
    session.appendMessage({
      role: "assistant",
      content: [{ type: "text", text: `answer ${index}` }],
      api: "openai-completions",
      provider: "scenario",
      model: "scripted",
      usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
      stopReason: "stop",
      timestamp: Date.now(),
    } as never);
  }
  const path = session.getSessionFile();
  assert.ok(path !== undefined);
  return { id: session.getSessionId(), path };
}

/** The web transcript's rows in sight, their text in order, after the frames that measure what was drawn. */
async function webRowsInSight(web: WebDriver): Promise<string[]> {
  await web.page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  return web.page.evaluate(() => {
    const scroller = document.querySelector('[aria-label="transcript"]');
    const frame = scroller?.getBoundingClientRect();
    return [...(scroller?.querySelectorAll("[data-search-key]") ?? [])]
      .filter((row) => frame !== undefined && row.getBoundingClientRect().bottom > frame.top && row.getBoundingClientRect().top < frame.bottom)
      .map((row) => (row as HTMLElement).innerText.trim());
  });
}

export const scenario = defineScenario({
  name: "transcript view",
  clients: { tui: { kind: "tui", columns: 120, rows: 30 }, web: { kind: "web" } },
  steps: [
    {
      name: "the TUI: a long session opens at its end; scrolled up, the ranges that arrive above keep what is in sight; at the end again it follows",
      async run({ stand, clients: { tui } }) {
        const session = storedSession(stand);
        await tui.workbench.openSession(tui.client.home ?? "", { id: session.id, path: session.path, cwd: stand.project });
        await tui.waitForText((screen) => screen.includes(`answer ${PAIRS - 1}`));

        await tui.press("\x1b[5~");
        await tui.press("\x1b[5~");
        const inSight = tui.text().split("\n").slice(0, 10).join("\n");
        assert.ok(!inSight.includes(`answer ${PAIRS - 1}`), "scrolled up");
        await tui.waitForText(() => tui.screen().agent?.complete === true, 60_000);
        await tui.settle();
        assert.equal(tui.text().split("\n").slice(0, 10).join("\n"), inSight, "the entries that came above did not move the view");

        await tui.press("\x1b[1;5F");
        stand.script([{ text: "a new answer at the end" }]);
        await tui.type("one more");
        await tui.submit();
        await tui.waitForText((screen) => screen.includes("a new answer at the end"));
      },
    },
    {
      name: "the web: the same session opens at its end; scrolled up, it stays where it is as the rest arrives; Jump to latest follows the end again",
      async run({ stand, clients: { web } }) {
        if (web === undefined || unavailable !== undefined) {
          return; // no browser outside the bundle
        } else {
          const tabs = web.page.getByRole("tablist", { name: "sessions" }).getByRole("button").filter({ hasNotText: "+ new" });
          const count = (await web.waitForScreen((screen) => screen.tabs.length >= 1)).tabs.length;
          await tabs.nth(count - 1).click();
          await web.waitForText((text) => text.includes("a new answer at the end"));

          await web.key("pageUp");
          await web.key("pageUp");
          await web.page.getByRole("button", { name: "Jump to latest" }).waitFor();
          const inSight = await webRowsInSight(web);
          assert.ok(!inSight.includes("a new answer at the end"), `scrolled up: ${JSON.stringify(inSight)}`);
          await web.waitForScreen((screen) => screen.transcriptComplete, 60_000);
          assert.deepEqual(await webRowsInSight(web), inSight, "the entries that came above did not move the view");

          await web.page.getByRole("button", { name: "Jump to latest" }).click();
          stand.script([{ text: "followed in the web" }]);
          await web.type("and one more");
          await web.submit();
          await web.waitForText((text) => text.includes("followed in the web"));
          assert.equal(await web.page.getByRole("button", { name: "Jump to latest" }).count(), 0, "at the end, followed");
          // the end exactly: the page scrolled to its last pixel, the last row there with its room after it
          await web.page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
          const end = await web.page.evaluate(() => {
            const scroller = document.querySelector('[aria-label="transcript"]') as HTMLElement;
            const rows = scroller.querySelectorAll("[data-search-key]");
            const last = rows[rows.length - 1]?.getBoundingClientRect();
            return { rest: scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop, below: scroller.getBoundingClientRect().bottom - (last?.bottom ?? 0) };
          });
          assert.ok(end.rest <= 1 && Math.abs(end.below - 8) <= 1, `at the end: ${JSON.stringify(end)}`);
        }
      },
    },
  ],
});

runScenario(scenario);
