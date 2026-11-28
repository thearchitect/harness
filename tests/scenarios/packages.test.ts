// `/packages`: a pi package (a directory with `"pi": { "extensions": [...] }` in its package.json)
// added on the hub through the session's dialogs, for the user; the session reloads and has its
// command; the list shows it with its version; removed, it leaves the user's settings.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { defineScenario, runScenario } from "#testkit/scenario/scenario.ts";

export const scenario = defineScenario({
  name: "packages",
  stand: {
    projectFiles: {
      "pkgs/hello/package.json": JSON.stringify({ name: "hello-pkg", version: "1.2.3", pi: { extensions: ["./ext.ts"] } }),
      "pkgs/hello/ext.ts": [
        "export default function (pi) {",
        '  pi.registerCommand("pkg-hello", { description: "the package\'s command", handler: async (_args, ctx) => ctx.ui.notify("hello from the package", "info") });',
        "}",
        "",
      ].join("\n"),
    },
  },
  clients: { tui: { kind: "tui", columns: 140, rows: 40 } },
  steps: [
    {
      name: "a session to work in",
      async run({ stand, clients: { tui } }) {
        stand.script([{ text: "ready" }]);
        await tui.type("hello");
        await tui.submit();
        await tui.waitForText((text) => text.includes("ready"), 30_000);
      },
    },
    {
      name: "/packages adds the package for the user; the session reloads and has its command",
      async run({ stand, clients: { tui } }) {
        await tui.type("/packages");
        await tui.submit();
        await tui.waitForText((text) => text.includes("+ add…"));
        await tui.press("\r");
        await tui.waitForText((text) => text.includes("npm:<name>"));
        await tui.type(join(stand.project, "pkgs", "hello"));
        await tui.press("\r");
        await tui.waitForText((text) => text.includes("the user (every project)"));
        await tui.press("\r");
        await tui.waitForText((text) => text.includes("Reload this session now?"), 60_000);
        await tui.press("\r");
        await tui.waitForText(() => tui.screen().zones.editor.kind === "editor");
        await tui.type("/pkg-hello");
        await tui.submit();
        await tui.waitForText((text) => text.includes("hello from the package"), 30_000);
      },
    },
    {
      name: "the list shows it with its version; removed, it leaves the user's settings",
      async run({ stand, clients: { tui } }) {
        await tui.type("/packages");
        await tui.submit();
        await tui.waitForText((text) => text.includes("pkgs/hello · user · 1.2.3"));
        await tui.press("\r");
        await tui.waitForText((text) => text.includes("remove"));
        await tui.press("\x1b[B");
        await tui.press("\r");
        await tui.waitForText((text) => text.includes("Reload this session now?"), 60_000);
        await tui.press("\x1b[B");
        await tui.press("\r");
        await tui.waitForText(() => tui.screen().zones.editor.kind === "editor");
        const settings = JSON.parse(readFileSync(join(stand.dataDir, "agent", "settings.json"), "utf8")) as { packages?: unknown[] };
        assert.deepEqual(settings.packages ?? [], []);
      },
    },
  ],
});

runScenario(scenario);
