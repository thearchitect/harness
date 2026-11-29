// A session without a message, opened in a window, shows first in its transcript the keys of this
// client, the commands and what the session loaded with where it comes from (the project's own skill
// among them): the client's own — not written to the session, not sent to the model. Another client
// shows it too, the first time it opens the session (its own store). The panel lists no keys.
// (Again after a restart and after `/reload`: reload.test.ts.)

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { WebDriver } from "#testkit/drivers/web.ts";
import { defineScenario, runScenario } from "#testkit/scenario/scenario.ts";

const unavailable = WebDriver.available();

const skill = "---\nname: project-skill\ndescription: A skill of the project itself\n---\n\n# project-skill\n";

export const scenario = defineScenario({
  name: "intro",
  stand: { projectFiles: { ".harness/skills/project-skill/SKILL.md": skill } },
  clients: { tui: { kind: "tui", columns: 160, rows: 60 }, web: { kind: "web" } },
  steps: [
    {
      name: "the TUI: keys, commands, loaded first in a new session; the project's skill from the project",
      async run({ clients: { tui } }) {
        const items = (): { kind: string; title?: string; rows?: string[][] }[] => {
          const tab = tui.workbench.activeTab();
          return tab?.agent !== undefined ? (tui.client.full.get(`${tab.hub}/${tab.agent.id}`)?.items ?? []) : [];
        };
        const local = (): { title: string; rows: string[][] }[] => items().flatMap((item) => (item.kind === "local" ? [{ title: item.title ?? "", rows: item.rows ?? [] }] : []));
        await tui.waitForText(() => local().length === 3, 30_000);
        const [keys, commands, loaded] = local();
        assert.deepEqual([keys?.title, commands?.title, loaded?.title], ["keys", "commands", "loaded"]);
        assert.ok(keys?.rows.some((row) => row[0] === "Ctrl/Alt+N" && row[1] === "New session"));
        assert.ok(commands?.rows.some((row) => row[0] === "/packages"));
        assert.ok(loaded?.rows.some((row) => row.join(" ") === "skill project-skill project"));
        // first: every item of the session comes after them
        assert.deepEqual(
          items().slice(0, 3).map((item) => item.kind),
          ["local", "local", "local"],
        );
        await tui.waitForText((text) => text.includes("project-skill"));
      },
    },
    {
      name: "a message after it: the intro is not the session's (not in its file, not sent to the model)",
      async run({ stand, clients: { tui } }) {
        stand.script([{ text: "answered" }]);
        await tui.type("hello");
        await tui.submit();
        await tui.waitForText((text) => text.includes("answered"), 30_000);
        const file = tui.workbench.activeTab()?.agent?.sessionFile ?? "";
        assert.doesNotMatch(readFileSync(file, "utf8"), /Ctrl\/Alt\+N|New session/);
        assert.doesNotMatch(JSON.stringify(stand.requests().at(-1)), /Ctrl\/Alt\+N/);
        assert.ok(!tui.workbench.panel().some((section) => section.title === "actions"), "the panel lists no keys");
      },
    },
    {
      name: "the web: its own intro the first time it opens the session, after its last entry",
      async run({ clients: { web } }) {
        if (unavailable !== undefined) {
          return; // no browser outside the bundle
        } else {
          await web.waitForScreen((screen) => screen.tabs.length > 0, 30_000);
          await web.page.getByRole("tablist", { name: "sessions" }).getByRole("button").filter({ hasNotText: "+ new" }).first().click();
          await web.page.getByLabel("loaded").getByText("project-skill").waitFor({ timeout: 30_000 });
          await web.page.getByLabel("keys").getByText("Ctrl/Alt+N").waitFor();
          const text = await web.text();
          assert.ok(text.indexOf("answered") < text.indexOf("Ctrl/Alt+N"), "under the session's last entry");
        }
      },
    },
    {
      name: "the web: its own intro in a new session",
      async run({ stand, clients: { web } }) {
        if (unavailable !== undefined) {
          return; // no browser outside the bundle
        } else {
          await web.key("alt+n");
          await web.waitForScreen((screen) => screen.input === "newSession");
          await web.page.getByRole("list", { name: "new session folder" }).getByText(basename(stand.project)).first().click({ timeout: 30_000 });
          await web.page.getByLabel("loaded").getByText("project-skill").waitFor({ timeout: 30_000 });
          await web.page.getByLabel("keys").getByText("Ctrl/Alt+N").waitFor();
        }
      },
    },
  ],
});

runScenario(scenario);
