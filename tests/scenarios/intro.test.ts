// A session without a message, opened in a window, shows first in its transcript the keys of this
// client by group and its commands — the client's own help, not written to the session, not sent to
// the model — and what the session loaded with where it comes from (the project's own skill among
// them), the session's own record (a `harness-inventory` entry: in its file, never the model's).
// Another client shows the session's record as it is, and its own help only in a new session. The
// panel lists no keys. (After a restart and after `/reload`: reload.test.ts.)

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
      name: "the TUI: the keys by group and the client's commands, then what the session loaded; the project's skill from the project",
      async run({ clients: { tui } }) {
        const items = (): { kind: string; title?: string; rows?: string[][]; footer?: string[] }[] => {
          const tab = tui.workbench.activeTab();
          return tab?.agent !== undefined ? (tui.client.full.get(`${tab.hub}/${tab.agent.id}`)?.items ?? []) : [];
        };
        const tables = (): { title: string; rows: string[][]; footer: string[] }[] => items().flatMap((item) => (item.kind === "local" ? [{ title: item.title ?? "", rows: item.rows ?? [], footer: item.footer ?? [] }] : []));
        await tui.waitForText(() => tables().length === 7, 30_000);
        assert.deepEqual(
          tables().map((table) => table.title),
          ["keys: global", "keys: chat", "keys: editing", "keys: lists", "harness commands", "commands", "loaded"],
        );
        const table = (title: string) => tables().find((candidate) => candidate.title === title);
        assert.ok(table("keys: global")?.rows.some((row) => row[0] === "Ctrl+N" && row[1] === "New session"));
        assert.ok(table("keys: chat")?.rows.some((row) => row[0] === "Ctrl+Home" && row[1] === "Transcript to its beginning"));
        assert.ok(tables().every((candidate) => candidate.rows.every((row) => !row[0]?.includes("Alt+"))), "no Alt in the help");
        assert.deepEqual(table("keys: lists")?.footer[0], "Alt+key works as Ctrl+key everywhere.");
        assert.ok(table("harness commands")?.rows.some((row) => row[0] === "/model"));
        assert.ok(table("commands")?.rows.some((row) => row[0] === "/packages"));
        assert.ok(table("loaded")?.rows.some((row) => row.join(" ") === "skill project-skill project"));
        // first: no message of the session before them
        const shown = items().filter((item) => item.kind === "local" || item.kind === "message");
        assert.deepEqual(
          shown.slice(0, 7).map((item) => item.kind),
          Array.from({ length: 7 }, () => "local"),
        );
        await tui.waitForText((text) => text.includes("project-skill"));
      },
    },
    {
      name: "a message after it: the help is not the session's, what it loaded is (in its file), and the model gets neither",
      async run({ stand, clients: { tui } }) {
        stand.script([{ text: "answered" }]);
        await tui.type("hello");
        await tui.submit();
        await tui.waitForText((text) => text.includes("answered"), 30_000);
        const file = readFileSync(tui.workbench.activeTab()?.agent?.sessionFile ?? "", "utf8");
        assert.doesNotMatch(file, /Ctrl\+N|New session/);
        assert.match(file, /"customType":"harness-inventory"/);
        assert.match(file, /project-skill/);
        const request = JSON.stringify(stand.requests().at(-1));
        assert.doesNotMatch(request, /Ctrl\+N/);
        assert.doesNotMatch(request, /harness-inventory/);
        assert.ok(!tui.workbench.panel().some((section) => section.title === "actions"), "the panel lists no keys");
      },
    },
    {
      name: "the web: the session's record of what it loaded, without the help (the session has a message)",
      async run({ clients: { web } }) {
        if (unavailable !== undefined) {
          return; // no browser outside the bundle
        } else {
          await web.waitForScreen((screen) => screen.tabs.length > 0, 30_000);
          await web.page.getByRole("tablist", { name: "sessions" }).getByRole("button").filter({ hasNotText: "+ new" }).first().click();
          await web.page.getByLabel("loaded").getByText("project-skill").waitFor({ timeout: 30_000 });
          await web.page.getByText("answered").first().waitFor();
          assert.equal(await web.page.getByLabel("keys: global").count(), 0, "no help in a session with a message");
        }
      },
    },
    {
      name: "the web: its own help in a new session",
      async run({ stand, clients: { web } }) {
        if (unavailable !== undefined) {
          return; // no browser outside the bundle
        } else {
          await web.key("alt+n");
          await web.waitForScreen((screen) => screen.input === "newSession");
          await web.page.getByRole("list", { name: "new session folder" }).getByText(basename(stand.project)).first().click({ timeout: 30_000 });
          await web.page.getByLabel("loaded").getByText("project-skill").waitFor({ timeout: 30_000 });
          // the help's beginning: drawn once the view is there (the transcript draws what is in sight)
          await web.key("ctrl+home");
          await web.page.getByLabel("keys: global").getByText("Ctrl+N", { exact: true }).waitFor();
        }
      },
    },
  ],
});

runScenario(scenario);
