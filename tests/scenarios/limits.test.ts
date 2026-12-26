// A subscription's limits under the field, the same in the TUI and the web: an answer that comes
// with Claude's limits in its headers shows `[…% …] […% …]`, each window's share used and the time
// to its reset; a warning marks it. The limits are the subscription's, not the session's: the hub
// keeps the latest of each provider and tells every session, so another session on the same
// subscription shows them without a request of its own; a session shows its model's provider's
// (none while they are unknown), and another model shows its provider's known ones at once. Codex's
// come by its stream's event. The stand's models stand in for pi's `anthropic` and `openai-codex`
// (scenario-model.ts) and answer with the headers and events a provider would (ScriptedTurn.headers,
// .events): nothing is asked of Anthropic or OpenAI.

import assert from "node:assert/strict";
import type { AgentModel } from "#client/model/agent-model.ts";
import type { RawDriver } from "#testkit/drivers/raw.ts";
import { WebDriver } from "#testkit/drivers/web.ts";
import { defineScenario, runScenario } from "#testkit/scenario/scenario.ts";
import { until } from "#testkit/wait.ts";

const unavailable = WebDriver.available();

const CLAUDE_MODEL = { provider: "anthropic", id: "claude-scripted" };
const CODEX_MODEL = { provider: "openai-codex", id: "codex-scripted" };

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
const CLAUDE_NEAR = /\[47% 2h (29|30)m\] \[38% 3d (4|5)h\] !/;
/** Codex's line: a window used up says limited. */
const CODEX = /\[100% 4[45]m\] \[61% 2d 1h\] limited/;

/** A session of the hub's own, opened by the raw client: its id and its model. */
async function open(raw: RawDriver, cwd: string): Promise<{ id: string; model: AgentModel }> {
  const { agent } = await raw.api.request("agent_start", { cwd });
  return { id: agent.id, model: await raw.client.follow(raw.hub, agent.id) };
}

/** The limits line of a session, as its agent tells its clients. */
const limitsOf = (model: AgentModel): string | undefined => model.status.limits;

export const scenario = defineScenario({
  name: "subscription limits",
  stand: { models: [`${CLAUDE_MODEL.provider}/${CLAUDE_MODEL.id}`, `${CODEX_MODEL.provider}/${CODEX_MODEL.id}`], model: `${CLAUDE_MODEL.provider}/${CLAUDE_MODEL.id}` },
  clients: { tui: { kind: "tui", columns: 140, rows: 40 }, web: { kind: "web" }, raw: { kind: "raw" } },
  steps: [
    {
      name: "Claude's limits from its answer's headers under the field, in both clients; a warning marks them",
      async run({ stand, clients: { tui, web } }) {
        stand.script([{ text: "first", headers: claude("allowed") }, { text: "second", headers: claude("allowed_warning") }]);
        await tui.type("hello");
        await tui.submit();
        await tui.waitForText((screen) => CLAUDE.test(screen) && !CLAUDE_NEAR.test(screen));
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
        await tui.waitForText((screen) => screen.includes("second") && CLAUDE_NEAR.test(screen));
      },
    },
    {
      name: "another session on the subscription shows the same limits without a request of its own; on Codex, none while Codex's are unknown",
      async run({ stand, clients: { raw }, memo }) {
        const second = await open(raw, stand.project);
        await until(() => CLAUDE_NEAR.test(limitsOf(second.model) ?? ""), "the second session shows Claude's limits the first one's answer told");
        await raw.api.call(second.id, { type: "set_model", provider: CODEX_MODEL.provider, modelId: CODEX_MODEL.id });
        await until(() => second.model.session?.model?.provider === CODEX_MODEL.provider && limitsOf(second.model) === undefined, "the second session on Codex, its line empty");
        memo.second = second;
      },
    },
    {
      name: "Codex's limits from its stream's event in the session on Codex; the session on Claude keeps Claude's, and shows Codex's at once on a Codex model",
      async run({ stand, clients: { tui, web, raw }, memo }) {
        const second = memo.second as { id: string; model: AgentModel };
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
        await raw.api.call(second.id, { type: "harness_prompt", text: "on codex", mode: "plan" });
        await until(() => CODEX.test(limitsOf(second.model) ?? ""), "Codex's limits in the session on Codex");
        // the TUI's session is on Claude: its line is Claude's still
        await tui.waitForText((screen) => CLAUDE_NEAR.test(screen) && !CODEX.test(screen));
        // its model changed to Codex's: Codex's limits at once, no request of its own
        const tab = tui.workbench.activeTab();
        assert.ok(tab?.agent !== undefined, "the TUI shows its session");
        await tui.client.connection(tab.hub).call(tab.agent.id, { type: "set_model", provider: CODEX_MODEL.provider, modelId: CODEX_MODEL.id });
        await tui.waitForText((screen) => CODEX.test(screen) && !CLAUDE.test(screen));
        if (unavailable === undefined) {
          await web.waitForText((text) => CODEX.test(text));
        } else {
          // no browser outside the bundle
        }
      },
    },
  ],
});

runScenario(scenario);
