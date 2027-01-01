// A tool's row in the TUI and in the web: the same title, in pi's words for its tools and harness's
// for its own; then each its body — the TUI the task tools' YAML whole, the web a read's code
// highlighted, a task's facts in a line with its YAML a click away, codemode's script and nested calls.

import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { WebDriver } from "#testkit/drivers/web.ts";
import { defineScenario, runScenario } from "#testkit/scenario/scenario.ts";
import { until } from "#testkit/wait.ts";

const unavailable = WebDriver.available();

/** Each call, the title both clients show for it, and what the web's row shows beyond it (its row in sight then). */
const CALLS: { name: string; args: Record<string, unknown>; title: string; web?: (web: WebDriver) => Promise<void> }[] = [
  {
    name: "read",
    args: { path: "src/sum.ts", offset: 1, limit: 3 },
    title: "read src/sum.ts:1-3",
    // TypeScript's keyword in the theme's keyword color, apart from the rest of the code
    async web(web) {
      const colors = await web.page.evaluate(() => {
        const keyword = [...document.querySelectorAll("span")].filter((span) => span.textContent === "function").at(-1);
        const block = keyword?.parentElement;
        return { keyword: keyword !== undefined ? getComputedStyle(keyword).color : undefined, plain: block !== null && block !== undefined ? getComputedStyle(block).color : undefined };
      });
      assert.ok(colors.keyword !== undefined && colors.keyword !== colors.plain, `the keyword colored apart: ${JSON.stringify(colors)}`);
    },
  },
  { name: "bash", args: { command: "echo rows", timeout_seconds: 600 }, title: "$ echo rows" },
  { name: "grep", args: { pattern: "sum", path: "src" }, title: "grep /sum/ in src" },
  { name: "find", args: { pattern: "*.ts", path: "src" }, title: "find *.ts in src" },
  { name: "ls", args: { path: "src" }, title: "ls src" },
  {
    name: "task_start",
    args: { command: { command: "echo started", timeout_seconds: 30, expected_seconds: 30 } },
    title: "task_start echo started · ≤ 30s",
    // its facts in a line; its YAML once clicked
    async web(web) {
      const yaml = web.page.getByRole("button", { name: "the task's YAML" }).last();
      assert.match(await yaml.innerText(), /▸ t\d+/);
      await yaml.click();
      await web.page.getByText(/kind: command/).last().waitFor();
      // the click brought the row into sight (the reader's scroll): the transcript's end again
      await web.page.getByRole("textbox", { name: "Message" }).focus();
      await web.key("ctrl+end");
    },
  },
  {
    name: "codemode",
    args: { code: "const listed = await tools.bash({ command: 'ls src', timeout_seconds: 600 });\nreturn 'nested done';" },
    title: "codemode",
    // the script and its nested call, done
    async web(web) {
      await web.page.getByText("tools.bash", { exact: false }).last().waitFor();
      await web.page.getByLabel("nested calls").last().getByText("✓", { exact: false }).first().waitFor();
    },
  },
  { name: "task_get", args: { id: "t1" }, title: "task_get" },
  {
    name: "event_get",
    args: { id: "e1" },
    title: "event_get",
    // the event in a line: its id, its source, its task
    async web(web) {
      const yaml = web.page.getByRole("button", { name: "the task's YAML" }).last();
      assert.match(await yaml.innerText(), /▸ e1 · task · t1/);
    },
  },
];

/** A script of 15 lines making 10 nested calls, its output 20 lines. */
const LONG_SCRIPT = [
  "// ten calls, one after another",
  "const outputs = [];",
  "",
  "for (let index = 0; index < 10; index++) {",
  "  const result = await tools.bash({ command: `echo call-${index}`, timeout_seconds: 30 });",
  "",
  "  outputs.push(result.stdout);",
  "}",
  "",
  "// twenty lines of output",
  "const lines = Array.from({ length: 20 }, (_, index) => `out-${index}`);",
  "",
  "text(lines.join('\\n'));",
  "",
  "// the script's last line",
].join("\n");

export const scenario = defineScenario({
  name: "tool rows",
  clients: { tui: { kind: "tui", columns: 160, rows: 120 }, web: { kind: "web" } },
  steps: [
    {
      name: "each tool's title is the same in the TUI and the web; the web's body its own: a read's code highlighted, a task's facts and YAML, codemode's nested calls",
      async run({ stand, clients: { tui, web } }) {
        mkdirSync(join(stand.project, "src"), { recursive: true });
        writeFileSync(join(stand.project, "src", "sum.ts"), "export function sum(a: number, b: number): number {\n  return a + b;\n}\n");
        // one call a turn: its row at the end of the transcript, in sight in both clients
        for (const call of CALLS) {
          stand.script([{ toolCalls: [{ name: call.name, args: call.args }] }, { text: `drew ${call.name}` }]);
          await tui.type(`call ${call.name}`);
          await tui.submit();
          await tui.waitForText((text) => text.includes(`drew ${call.name}`));
          await tui.settle();
          assert.ok(tui.text().includes(call.title), `the TUI shows "${call.title}":\n${tui.text()}`);
          if (call === CALLS[0]) {
            // the TUI's session, in the web (it joined the workspace with its first message)
            const title = tui.workbench.activeTab()?.title ?? "";
            await web.waitForScreen((screen) => screen.tabs.some((tab) => tab.title === title));
            await web.page.getByRole("tablist", { name: "sessions" }).getByRole("button", { name: title, exact: true }).click();
          } else {
            // the web shows it already
          }
          await web.waitForText((text) => text.includes(`drew ${call.name}`));
          const webText = await web.text();
          assert.ok(webText.includes(call.title), `the web shows "${call.title}":\n${webText}`);
          await call.web?.(web);
        }
        // the TUI: a task tool's result is its YAML whole, never folded
        const shown = tui.text();
        const yaml = shown.slice(shown.lastIndexOf("task:"));
        assert.ok(yaml.includes("id: t1") && yaml.includes("exit_code: 0") && !yaml.includes("more lines"), `task_get's YAML whole:\n${yaml}`);
      },
    },
    {
      name: "codemode in the TUI: its script and every nested call whole, its output folded as any tool's; the web lists every call",
      async run({ stand, clients: { tui, web } }) {
        stand.script([{ toolCalls: [{ name: "codemode", args: { code: LONG_SCRIPT } }] }, { text: "drew the long script" }]);
        await tui.type("call the long script");
        await tui.submit();
        await tui.waitForText((text) => text.includes("drew the long script"));
        await tui.settle();
        const shown = tui.text();
        const row = shown.slice(shown.lastIndexOf("codemode"));
        assert.ok(row.includes("// the script's last line"), `the script whole:\n${row}`);
        assert.equal(row.split("\n").filter((line) => /✓ bash/.test(line)).length, 10, `every nested call:\n${row}`);
        assert.ok(row.includes("out-0") && !row.includes("out-19") && row.includes("more lines"), `the output folded:\n${row}`);
        await web.waitForText((text) => text.includes("drew the long script"));
        await until(async () => (await web.page.getByLabel("nested calls").last().getByText("✓", { exact: false }).count()) === 10, "the web lists the ten calls");
      },
    },
  ],
});

if (unavailable !== undefined) {
  test("tool rows", { skip: unavailable }, () => undefined);
} else {
  runScenario(scenario);
}
