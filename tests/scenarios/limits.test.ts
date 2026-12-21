// A subscription's limits under the field, the same in the TUI and the web: an answer that comes
// with Claude's limits in its headers shows `[…% …] […% …]`, each window's share used and the time
// to its reset; a warning marks it; Codex's, told by its stream's event, replace them; another
// model chosen shows none until it answers. The stand's model answers with the headers and events a
// provider would (ScriptedTurn.headers, .events): nothing is asked of Anthropic or OpenAI.

import { WebDriver } from "#testkit/drivers/web.ts";
import { defineScenario, runScenario } from "#testkit/scenario/scenario.ts";

const unavailable = WebDriver.available();

/** Epoch seconds `minutes` from now, as the providers tell a reset. */
const inMinutes = (minutes: number): number => Math.floor(Date.now() / 1000) + minutes * 60;

const claude = (status: string): Record<string, string> => ({
  "anthropic-ratelimit-unified-status": status,
  "anthropic-ratelimit-unified-5h-utilization": "0.47",
  "anthropic-ratelimit-unified-5h-reset": String(inMinutes(150)),
  "anthropic-ratelimit-unified-7d-utilization": "0.38",
  "anthropic-ratelimit-unified-7d-reset": String(inMinutes(3 * 1440 + 300)),
});

/** Claude's line: the minutes to each reset may have turned by one while it was drawn. */
const CLAUDE = /\[47% 2h (29|30)m\] \[38% 3d (4|5)h\]/;

export const scenario = defineScenario({
  name: "subscription limits",
  clients: { tui: { kind: "tui", columns: 140, rows: 40 }, web: { kind: "web" } },
  steps: [
    {
      name: "Claude's limits from its answer's headers under the field, in both clients; a warning marks them",
      async run({ stand, clients: { tui, web } }) {
        stand.script([{ text: "first", headers: claude("allowed") }, { text: "second", headers: claude("allowed_warning") }]);
        await tui.type("hello");
        await tui.submit();
        await tui.waitForText((screen) => CLAUDE.test(screen) && !/3d (4|5)h\] !/.test(screen));
        if (unavailable === undefined) {
          // the page started before the session joined the workspace: on a new session's folders,
          // which draw nothing of a session; esc goes to the session its hub has now
          await web.waitForScreen((screen) => screen.tabs.length > 0);
          if ((await web.screen()).editor !== "editor") {
            await web.page.keyboard.press("Escape");
          } else {
            // on the session already
          }
          await web.waitForText((text) => CLAUDE.test(text));
        } else {
          // no browser outside the bundle
        }
        await tui.type("again");
        await tui.submit();
        await tui.waitForText((screen) => screen.includes("second") && /\[47% 2h (29|30)m\] \[38% 3d (4|5)h\] !/.test(screen));
      },
    },
    {
      name: "Codex's limits from its stream's event replace them; a window used up says limited",
      async run({ stand, clients: { tui, web } }) {
        stand.script([
          {
            text: "third",
            events: [
              {
                type: "codex.rate_limits",
                rate_limits: { primary: { used_percent: 100, window_minutes: 300, reset_at: inMinutes(45) }, secondary: { used_percent: 61, window_minutes: 10080, reset_at: inMinutes(2 * 1440 + 60) } },
              },
            ],
          },
        ]);
        await tui.type("on codex");
        await tui.submit();
        const codex = /\[100% 4[45]m\] \[61% 2d 1h\] limited/;
        await tui.waitForText((screen) => codex.test(screen) && !CLAUDE.test(screen));
        if (unavailable === undefined) {
          await web.waitForText((text) => codex.test(text));
        } else {
          // no browser outside the bundle
        }
      },
    },
  ],
});

runScenario(scenario);
