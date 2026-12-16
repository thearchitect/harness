// A cache miss's causes in the transcript, as the TUI and the web draw them: after the miss's own
// yellow line, a yellow line for each cause the agent recorded before the answer (its
// `harness-prefix-change` entry: the history rewritten by magic-context's compaction, another
// system prompt, other tools); the entry itself is not drawn. (What the agent records is the
// extension's prefix-change test: pi's fake provider of the stands makes no provider request.)

import assert from "node:assert/strict";
import { resolve } from "node:path";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { agentKey } from "#client/model/client-model.ts";
import { cwdSessionsDir } from "#protocol/layout.ts";
import { defineScenario, runScenario } from "#testkit/scenario/scenario.ts";
import type { StandHome } from "#testkit/stand/stand.ts";

const MISS = "Cache miss: 30K tokens re-billed";
const HISTORY = "Cache miss caused by magic-context compaction: history rewritten from message 3 of 12";
const SYSTEM = "Cache miss caused by a changed system prompt";

/** A stored session: two answers that read the cache, the agent's record of a rewrite and a new system prompt, an answer that missed. */
function session(stand: StandHome): { id: string; path: string } {
  const manager = SessionManager.create(stand.project, cwdSessionsDir(stand.layout.sessions, resolve(stand.project)));
  const answer = (index: number, missed: boolean): void => {
    manager.appendMessage({ role: "user", content: [{ type: "text", text: `question ${index}` }], timestamp: Date.now() });
    manager.appendMessage({
      role: "assistant",
      content: [{ type: "text", text: `answer ${index}` }],
      api: "openai-completions",
      provider: "scenario",
      model: "scripted",
      usage: missed
        ? { input: 30_000, output: 1, cacheRead: 0, cacheWrite: 1, totalTokens: 30_002, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }
        : { input: 1, output: 1, cacheRead: 30_000, cacheWrite: 1, totalTokens: 30_003, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
      stopReason: "stop",
      timestamp: Date.now(),
    } as never);
  };
  answer(0, false);
  answer(1, false);
  manager.appendMessage({ role: "user", content: [{ type: "text", text: "question 2" }], timestamp: Date.now() });
  manager.appendCustomEntry("harness-prefix-change", { v: 1, system: true, tools: false, history: { from: 2, of: 12 } });
  manager.appendMessage({
    role: "assistant",
    content: [{ type: "text", text: "answer 2" }],
    api: "openai-completions",
    provider: "scenario",
    model: "scripted",
    usage: { input: 30_000, output: 1, cacheRead: 0, cacheWrite: 1, totalTokens: 30_002, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    stopReason: "stop",
    timestamp: Date.now(),
  } as never);
  const path = manager.getSessionFile();
  assert.ok(path !== undefined);
  return { id: manager.getSessionId(), path };
}

export const scenario = defineScenario({
  name: "cache causes",
  clients: { tui: { kind: "tui" }, web: { kind: "web" } },
  steps: [
    {
      name: "a miss's causes, a yellow line each after it, in the TUI and the web; the record itself not drawn",
      async run({ stand, clients: { tui, web } }) {
        const stored = session(stand);
        await tui.workbench.openSession(tui.client.home ?? "", { id: stored.id, path: stored.path, cwd: stand.project });
        const text = await tui.waitForText((screen) => screen.includes(SYSTEM));
        const lines = text.split("\n");
        const at = (needle: string): number => lines.findIndex((line) => line.includes(needle));
        assert.ok(at(MISS) !== -1 && at(MISS) < at(HISTORY) && at(HISTORY) < at(SYSTEM), text);
        assert.ok(!text.includes("harness-prefix-change"), "the record is not drawn");
        // yellow: the window's notices of the miss and its causes are warnings, one after another
        const tab = tui.workbench.activeTab();
        const items = tab?.agent !== undefined ? (tui.client.full.get(agentKey(tab.hub, tab.agent.id))?.items ?? []) : [];
        const yellow = items.flatMap((item) => (item.kind === "notice" && item.level === "warning" ? [item.text] : []));
        assert.equal(yellow.length, 3, JSON.stringify(yellow));
        assert.ok(yellow[0]?.startsWith(MISS) === true && yellow[1] === HISTORY && yellow[2] === SYSTEM, JSON.stringify(yellow));

        // the stored session is the workspace's one tab (the TUI's own new session stays its window's)
        await web.waitForScreen((screen) => screen.tabs.length > 0);
        await web.page.getByRole("tablist", { name: "sessions" }).getByRole("button").filter({ hasNotText: "+ new" }).first().click();
        const page = await web.waitForText((shown) => shown.includes(SYSTEM));
        assert.ok(page.indexOf(MISS) < page.indexOf(HISTORY) && page.indexOf(HISTORY) < page.indexOf(SYSTEM), page);
        assert.ok(!page.includes("harness-prefix-change"));
      },
    },
  ],
});

runScenario(scenario);
