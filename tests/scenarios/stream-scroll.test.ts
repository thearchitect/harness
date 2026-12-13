// The reader's place while the model writes, the same steps in the TUI and the web: a long answer
// streams; scrolled up a little, what is in sight stays as the answer grows and when it is saved.

import assert from "node:assert/strict";
import { WebDriver } from "#testkit/drivers/web.ts";
import { until } from "#testkit/wait.ts";
import { defineScenario, runScenario } from "#testkit/scenario/scenario.ts";

const unavailable = WebDriver.available();

/** A long answer: numbered rows, each its own paragraph. */
function answer(tag: string): string {
  return Array.from({ length: 120 }, (_, index) => `${tag} row ${String(index + 1).padStart(3, "0")}`).join("\n\n");
}

export const scenario = defineScenario({
  name: "stream scroll",
  stand: { tokensPerSecond: 600 },
  clients: { tui: { kind: "tui", columns: 100, rows: 30 }, web: { kind: "web" } },
  steps: [
    {
      name: "the TUI: scrolled up a little while the answer streams, what is in sight stays as it grows and when it is saved",
      async run({ stand, clients: { tui } }) {
        stand.script([{ text: answer("tui"), pause: "tui written" }]);
        await tui.type("write at length");
        await tui.submit();
        // the answer a screen and more long, still being written (the window is not idle meanwhile)
        await until(() => JSON.stringify(tui.screen().agent?.streaming?.content ?? "").includes("tui row 030"), "30 rows written");
        // a wheel's step up, over the transcript
        await tui.press("\x1b[<64;40;8M");
        // what is in sight: the press waited for the frame after the step (the stream goes on meanwhile)
        // the transcript's column of the top rows (the strip beside it shows the run's activity)
        const inSight = (): string =>
          tui
            .text()
            .split("\n")
            .slice(0, 12)
            .map((line) => line.slice(line.indexOf("│") + 1))
            .join("\n");
        const before = inSight();
        assert.ok(before.includes("tui row"), `the answer in sight:\n${before}`);

        // it grows to its end, held there unsaved: the same lines in sight
        await until(() => JSON.stringify(tui.screen().agent?.streaming?.content ?? "").includes("tui row 120"), "all rows written");
        await tui.settle();
        assert.equal(inSight(), before, "the stream's growth did not move the view");

        // saved: still the same lines
        stand.open("tui written");
        await until(() => tui.screen().agent?.streaming === undefined && tui.screen().agent?.running === false, "saved");
        await tui.settle();
        assert.equal(inSight(), before, "its saving did not move the view");
      },
    },
    {
      name: "the web: the same",
      async run({ stand, clients: { web } }) {
        if (web === undefined || unavailable !== undefined) {
          return; // no browser outside the bundle
        } else {
          const rowsInSight = async (): Promise<string> => {
            await web.page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
            return web.page.evaluate(() => {
              const scroller = document.querySelector('[aria-label="transcript"]') as HTMLElement;
              const frame = scroller.getBoundingClientRect();
              // the first text in sight, by the point at the frame's top
              const element = document.elementFromPoint(frame.left + 40, frame.top + 30) as HTMLElement | null;
              return `${element?.innerText.split("\n").slice(0, 3).join("|") ?? ""} @ ${Math.round(element?.getBoundingClientRect().top ?? -1)}`;
            });
          };
          // the TUI's session, in the web
          const tabs = web.page.getByRole("tablist", { name: "sessions" }).getByRole("button").filter({ hasNotText: "+ new" });
          const count = (await web.waitForScreen((screen) => screen.tabs.length >= 1)).tabs.length;
          await tabs.nth(count - 1).click();
          await web.waitForText((text) => text.includes("tui row 120"));
          stand.script([{ text: answer("web"), pause: "web written" }]);
          await web.type("write at length in the web");
          await web.submit();
          await web.waitForText((text) => text.includes("web row 030"));
          await web.page.locator('[aria-label="transcript"]').hover();
          await web.page.mouse.wheel(0, -120);
          await web.page.getByRole("button", { name: "Jump to latest" }).waitFor();
          const inSight = await rowsInSight();
          assert.match(inSight, /web row/);

          await web.waitForScreen((screen) => screen.streaming?.includes("web row 120") === true);
          assert.equal(await rowsInSight(), inSight, "the stream's growth did not move the view");

          stand.open("web written");
          await web.waitForScreen((screen) => screen.streaming === undefined && !screen.working);
          assert.equal(await rowsInSight(), inSight, "its saving did not move the view");
        }
      },
    },
  ],
});

runScenario(scenario);
