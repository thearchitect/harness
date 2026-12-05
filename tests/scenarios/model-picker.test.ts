// The model list (Ctrl+L), alike in the TUI and the web app: two lists, Favorites and All, Tab from
// one to the other (the favorites' empty until a model is starred); every row has its thinking level
// (←/→ on the selected row, `‹ level ›`; a model without levels shows —) and its mark (Space, or a
// click on it, adds the model to the favorites with the level shown pinned, or takes it out;
// Ctrl+Space makes it, at its level, the model new sessions start with: ◉, first among the
// favorites, not taken out by Space); ←/→ and Space leave the filter; Enter chooses the model with
// its level for the session alone (a home's first choice is the default too). Every change is kept
// at once: a model's level for every list (a favorite's pin with it), the star, the default; the
// session's own level (Shift+Tab) is the session's alone.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { AgentModel } from "#client/model/agent-model.ts";
import { defineScenario, runScenario } from "#testkit/scenario/scenario.ts";
import { until as untilHolds } from "#testkit/wait.ts";

function until(model: AgentModel, condition: () => boolean): Promise<void> {
  return new Promise((resolve) => {
    const check = (): void => {
      if (condition()) {
        resolve();
      } else {
        // not yet
      }
    };
    model.onChange(check);
    check();
  });
}

/**
 * A settings file as another process left it: pi writes settings.json in place (no rename), so a
 * read in the middle of a write sees part of it, and reads again.
 */
function readJson(file: string): Record<string, unknown> {
  for (let tries = 0; ; tries += 1) {
    try {
      return JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
    } catch (error) {
      if (!(error instanceof SyntaxError) || tries >= 1000) {
        throw error;
      } else {
        // written meanwhile: read again
      }
    }
  }
}

export const scenario = defineScenario({
  name: "model picker",
  clients: { raw: { kind: "raw" }, tui: { kind: "tui" }, web: { kind: "web" } },
  steps: [
    {
      name: "TUI: ←→ change the row's level, Space stars it with that level, Enter chooses model and level; the filter keeps neither",
      async run({ stand, clients: { raw, tui }, memo }) {
        stand.models(["probe-1", "probe-2"]);
        const { agent } = await raw.api.request("agent_start", { cwd: stand.project });
        const model = await raw.client.follow(raw.hub, agent.id);
        stand.script([{ text: "ready" }]);
        await raw.api.call(agent.id, { type: "harness_prompt", text: "hello", mode: "plan" });
        await until(model, () => model.session?.sessionFile !== undefined && !model.running && model.items.some((item) => item.kind === "message" && item.message.role === "assistant"));
        const session = model.session;
        assert.ok(session?.sessionFile !== undefined);
        await tui.workbench.openSession(tui.client.home ?? "", { id: session.sessionId, path: session.sessionFile, cwd: stand.project });
        memo.agent = agent.id;
        memo.model = model;

        await tui.act("model.select");
        await tui.waitForText((screen) => screen.includes("←→ thinking") && screen.includes("space favorite"));
        // no favorites yet: All first; Tab to the empty Favorites and back
        assert.equal(tui.workbench.picker?.scope, 1);
        await tui.press("\t");
        await tui.waitForText((screen) => screen.includes("No favorites: space stars a model"));
        await tui.press("\t");
        await tui.waitForText((screen) => !screen.includes("No favorites") && screen.includes("scenario/probe-1"));
        for (const key of "probe-1") {
          await tui.press(key);
        }
        await tui.waitForText((screen) => screen.includes("→ ☆ scenario/probe-1") && !screen.includes("scenario/probe-2"));
        const rows = tui.workbench.picker?.models;
        assert.ok(rows !== undefined);
        const start = rows.row("scenario/probe-1")?.level;
        assert.equal(start, "off", "the session's level, as the model takes it");
        await tui.press("\x1b[C"); // →
        await tui.press("\x1b[C");
        const level = rows.row("scenario/probe-1")?.level;
        assert.ok(level !== undefined && level !== "off");
        await tui.waitForText((screen) => screen.includes(`‹ ${level} ›`));
        await tui.press(" ");
        await tui.waitForText((screen) => screen.includes("★"));
        const settings = join(stand.layout.agent, "settings.json");
        assert.deepEqual(readJson(settings).enabledModels, [`scenario/probe-1:${level}`]);
        // the starred model is in the favorites at once: Tab there
        await tui.press("\t");
        await tui.waitForText((screen) => screen.includes("★ scenario/probe-1") && tui.workbench.picker?.scope === 0);
        await tui.press("\x1b");
        // chosen from the favorites (the session's model is none: the list opens on All): at its pinned level
        await tui.act("model.select");
        await tui.waitForText(() => tui.workbench.picker?.scope === 1);
        await tui.press("\t");
        await tui.waitForText((screen) => screen.includes("→ ★ scenario/probe-1"));
        await tui.press("\r");
        await until(model, () => model.session?.model?.id === "probe-1" && model.session.thinkingLevel === level);
        // a home's first choice: the default from now on (the hub writes it after the session changed)
        await untilHolds(() => readJson(join(stand.layout.hub, "defaults.json")).model === `scenario/probe-1:${level}`, "the choice is the default");
        memo.level = level;

        // a model without levels: —, and ←→ leave it so
        await tui.act("model.select");
        await tui.waitForText((screen) => screen.includes("Favorites"));
        await tui.press("\t");
        for (const key of "scripted") {
          await tui.press(key);
        }
        await tui.waitForText((screen) => screen.includes("→ ☆ scenario/scripted") && screen.includes("—"));
        await tui.press("\x1b[C");
        assert.equal(tui.workbench.picker?.models?.row("scenario/scripted")?.level, undefined);
        await tui.press("\x1b");
      },
    },
    {
      name: "TUI: every change in the list is kept at once: a level left with Esc comes back, a favorite's pin follows it; Shift+Tab is the session's alone",
      async run({ stand, clients: { tui }, memo }) {
        const model = memo.model as AgentModel;
        const defaults = join(stand.layout.hub, "defaults.json");
        const settings = join(stand.layout.agent, "settings.json");
        const kept = (): Record<string, string> => (readJson(defaults).modelLevels as Record<string, string> | undefined) ?? {};
        const pinned = (): unknown => readJson(settings).enabledModels;
        const open = async (filter: string, all: boolean): Promise<void> => {
          await tui.act("model.select");
          await tui.waitForText((screen) => screen.includes("Favorites"));
          if (all) {
            await tui.press("\t");
          } else {
            // the favorites
          }
          for (const key of filter) {
            await tui.press(key);
          }
          if (all) {
            // the family's reference comes first: the exact model is the next row
            await tui.waitForText((screen) => screen.includes(`→ ☆ scenario/probe → ${filter}`));
            await tui.press("\x1b[B");
          } else {
            // the favorite alone
          }
          await tui.waitForText((screen) => screen.includes(`→ ${all ? "☆" : "◉"} scenario/${filter}`));
        };

        // a model that is no favorite: its level, set and left, comes back
        await open("probe-2", true);
        await tui.press("\x1b[C");
        const level = tui.workbench.picker?.models?.row("scenario/probe-2")?.level;
        assert.ok(level !== undefined);
        await tui.waitForText(() => kept()["scenario/probe-2"] === level);
        await tui.press("\x1b");
        await open("probe-2", true);
        assert.equal(tui.workbench.picker?.models?.row("scenario/probe-2")?.level, level, "as it was set");
        await tui.press("\x1b");

        // a favorite: its pin follows each step
        await open("probe-1", false);
        await tui.press("\x1b[C");
        const up = tui.workbench.picker?.models?.row("scenario/probe-1")?.level;
        await tui.waitForText(() => JSON.stringify(pinned()) === JSON.stringify([`scenario/probe-1:${String(up)}`]));
        await tui.press("\x1b[D");
        await tui.waitForText(() => JSON.stringify(pinned()) === JSON.stringify([`scenario/probe-1:${String(memo.level)}`]) && kept()["scenario/probe-1"] === memo.level);
        await tui.press("\x1b");

        // Shift+Tab: the session's level, not the kept ones; the list chooses the kept one again
        const before = kept();
        await tui.act("thinking.cycle");
        await until(model, () => model.session?.thinkingLevel !== memo.level);
        assert.deepEqual(kept(), before);
        await open("probe-1", false);
        await tui.press("\r");
        await until(model, () => model.session?.thinkingLevel === memo.level);
        assert.equal(readJson(defaults).model, `scenario/probe-1:${String(memo.level)}`, "choosing, Shift+Tab and levels leave the default");
      },
    },
    {
      name: "TUI: Ctrl+Space makes the row, at its level, the model new sessions start with: ◉, among the favorites, Space leaves it there",
      async run({ stand, clients: { raw, tui }, memo }) {
        const model = memo.model as AgentModel;
        const defaults = join(stand.layout.hub, "defaults.json");
        const settings = join(stand.layout.agent, "settings.json");
        await tui.act("model.select");
        await tui.waitForText((screen) => screen.includes("Favorites"));
        await tui.press("\t");
        for (const key of "probe-2") {
          await tui.press(key);
        }
        await tui.waitForText((screen) => screen.includes("→ ☆ scenario/probe → probe-2"));
        await tui.press("\x1b[B"); // the exact model
        await tui.waitForText((screen) => screen.includes("→ ☆ scenario/probe-2"));
        const level = tui.workbench.picker?.models?.row("scenario/probe-2")?.level;
        await tui.press("\x00"); // Ctrl+Space
        await tui.waitForText((screen) => screen.includes("→ ◉ scenario/probe-2") && readJson(defaults).model === `scenario/probe-2:${String(level)}`);
        const enabled = (): unknown => readJson(settings).enabledModels;
        assert.ok((enabled() as string[]).includes(`scenario/probe-2:${String(level)}`), "among the favorites");
        await tui.press(" "); // Space on the default: it stays a favorite
        await tui.settle();
        assert.ok((enabled() as string[]).includes(`scenario/probe-2:${String(level)}`));
        assert.equal(tui.workbench.picker?.models?.row("scenario/probe-1")?.default, false, "one default");
        await tui.press("\x1b");
        assert.equal(model.session?.model?.id, "probe-1", "the session keeps its model");

        // a new session starts with it
        const { agent } = await raw.api.request("agent_start", { cwd: stand.project });
        const fresh = await raw.client.follow(raw.hub, agent.id);
        await until(fresh, () => fresh.session?.model?.id === "probe-2" && fresh.session.thinkingLevel === level);
      },
    },
    {
      name: "web: the same keys; a click on a star takes the model out of the favorites",
      async run({ stand, clients: { web }, memo }) {
        await web.waitForScreen((screen) => screen.tabs.length > 0);
        await web.key("escape"); // its own new session's folder: the session's tab
        await web.waitForText((text) => text.includes("ready"));
        await web.key("ctrl+l");
        await web.waitForText((text) => text.includes("←→ thinking") && text.includes("space favorite") && text.includes("Favorites"));
        // the favorite starts at its pinned level; the default first, marked
        await web.page.getByRole("button", { name: "the default model" }).first().waitFor();
        await web.page.getByRole("button", { name: "remove from favorites" }).first().waitFor();
        assert.ok((await web.text()).includes(String(memo.level)));
        // keys act on the list as the workbench has it, not on the frame last drawn: here no frame
        // is drawn between Tab (the other scope) and the keys that follow it
        await web.page.evaluate(() => {
          const held: FrameRequestCallback[] = [];
          const frame = window.requestAnimationFrame;
          window.requestAnimationFrame = (callback) => (held.push(callback), 0);
          (window as unknown as { releaseFrames: () => void }).releaseFrames = () => {
            window.requestAnimationFrame = frame;
            for (const callback of held.splice(0)) {
              frame(callback);
            }
          };
        });
        await web.key("tab");
        await web.keys("probe-2");
        await web.key("right");
        await web.key("space");
        await web.page.evaluate(() => (window as unknown as { releaseFrames: () => void }).releaseFrames());
        const settings = join(stand.layout.agent, "settings.json");
        const enabled = (): string[] => (readJson(settings).enabledModels as string[] | undefined) ?? [];
        // the first row the filter keeps is the family's reference: starred as a reference, with its level
        await web.waitForText(() => enabled().includes("scenario/probe:medium"));
        const filter = web.page.getByRole("textbox", { name: "Filter Model" });
        assert.equal(await filter.inputValue(), "probe-2", "the space did not go into the filter");
        await web.page.getByRole("button", { name: "remove from favorites" }).first().click();
        await web.waitForText(() => !enabled().includes("scenario/probe:medium"));
        await web.key("enter");
        const model = memo.model as AgentModel;
        await until(model, () => model.state.model?.ref === "scenario/probe:medium" && model.session?.model?.id === "probe-2");
      },
    },
  ],
});

runScenario(scenario);
