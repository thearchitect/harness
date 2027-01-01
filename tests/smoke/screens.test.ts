// The product's screens, compared with their reviewed baselines (tests/fixtures/screens/) and
// checked against the rules of layout (capture/screens.ts): the bundle's real TUI and the web app
// its hub serves, the same screens in both — a session with an answer and a tool, choosing a new
// session's folder, the model list, the panel, the session's terminal, the actions' keys, a session
// whose entries are not here yet (`loading...`) — at three terminal sizes and
// three windows (phone, tablet, desktop), in the dark and the light theme; the TUI by its cell grid,
// a page by its accessibility snapshot, text styles and regions. The sheet of the run
// (.test-reports/<run>/screens/<theme>/index.html) is for looking at; HARNESS_UPDATE_SCREENS=1
// accepts what it shows as the new baselines; `harness-test screens --review` shows what a change
// did to the screens.

import assert from "node:assert/strict";
import { after, describe, test } from "node:test";
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { layoutOf } from "#protocol/layout.ts";
import type { PermissionState } from "#protocol/hub.ts";
import { join } from "node:path";
import { GLOBAL_ACTIONS, type GlobalActionId } from "#client/input/actions.ts";
import { ScreenBook } from "#testkit/capture/screens.ts";
import { DARK_TERMINAL, LIGHT_TERMINAL } from "#terminal/svg.ts";
import { pairedMachine, ProductTui, sshMachine } from "#testkit/drivers/product.ts";
import type { Cell } from "#terminal/screen.ts";
import type { Page } from "playwright-core";
import { WebDriver } from "#testkit/drivers/web.ts";
import { reportsRoot } from "#testkit/report/report.ts";
import { createStandHome, type StandHome } from "#testkit/stand/stand.ts";
import { until } from "#testkit/wait.ts";

const bundle = process.env.HARNESS_BUNDLE;
const skip = bundle === undefined || bundle === "" ? "HARNESS_BUNDLE is not set (nix/check.nix sets it)" : (WebDriver.available() ?? false);

const TERMINALS = [
  { name: "80x24", columns: 80, rows: 24 },
  { name: "120x40", columns: 120, rows: 40 },
  { name: "200x60", columns: 200, rows: 60 },
] as const;
const WINDOWS = [
  { name: "phone", width: 390, height: 844 },
  { name: "tablet", width: 820, height: 1180 },
  { name: "desktop", width: 1280, height: 800 },
] as const;

/**
 * What a step started has ended and is seen: no agent of the hub runs (its row has no ●) and the
 * session's tab shows nothing unseen (✓, ✗: the window marks what the operator looks at as seen,
 * through its hub). The hub's summaries and the workspace come by themselves after the step's
 * text: no state is taken before they did.
 */
function agentsSettled(text: string): boolean {
  return !/●\s*inprocess/.test(text) && !/[✓✗]\s+project\b/.test(text);
}

/** The screen's row of the strip's first separator: the first `─` line between the strip's two rules. */
function separatorRow(text: string): number {
  const rows = text.split("\n").flatMap((line, row) => (line.startsWith("─") ? [row] : []));
  const row = rows.slice(1, -1)[0];
  if (row === undefined) {
    throw new Error(`no separator in the strip:\n${text}`);
  } else {
    return row;
  }
}

/** A screen state of both clients: how each reaches it, how it shows it is there, how each leaves it. */
/**
 * `then`: what is typed once there and what shows after it (`web`: the field the web types it
 * into; none for the terminal, whose screen is one for both clients, typed in the TUI alone);
 * `turns`: the model's turns what was typed leads to (a task's end answered by a run of its own),
 * each asked of the stand's model before the screens wait for the runs to end.
 */
type State = {
  name: string;
  /** What makes the session's state once, before both clients show it (typed in the TUI). */
  setup?: (tui: ProductTui, home: StandHome) => Promise<void>;
  action?: GlobalActionId;
  /** A client command that brings the state, sent from the message field. */
  command?: string;
  shows: string;
  /** What fills in after `shows` appears, waited for in each client before its screens are taken. */
  ready?: { tui: (cells: Cell[][]) => boolean; web: (page: Page) => Promise<unknown> };
  then?: { type: string; shows: string; web: string | undefined; turns?: number };
  /** What the web does first, before it reaches the state (the page opened again: its client's settings read anew). */
  web?: (web: WebDriver) => Promise<void>;
  /** Several actions: in their order (a task taken over is given back, then the session shown). */
  leave: "escape" | GlobalActionId | readonly GlobalActionId[] | undefined;
  /** What undoes the state for the states after it, once both clients' screens are taken (typed in the TUI). */
  after?: (tui: ProductTui, home: StandHome) => Promise<void>;
  /** A run goes on while it is shown (its spinner, `●` on its hub's row): its screens are not waited to be settled. */
  running?: true;
};

/** An answer with a Mermaid block, and the line after it. */
function mermaidAnswer(lines: string[], after: string): string {
  return ["```mermaid", ...lines, "```", "", after].join("\n");
}

const FLOWCHART = ["flowchart TD", "  A[Client] -->|ws| B{Hub}", "  B --> C[Agent]", "  B --> D[(Store)]"];

/** Both clients' settings with `values` over them: the TUI's file (it follows its file), the browser's at its hub. */
function setClientSettings(home: StandHome, values: Record<string, unknown>): void {
  const layout = layoutOf(home.dataDir);
  for (const file of [layout.clientSettings, join(layout.clients, "browser", "settings.json")]) {
    writeFileSync(file, `${JSON.stringify({ ...(JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>), ...values })}\n`);
  }
}

/** A Mac's permissions with full disk access: every state, a reason under some, an app asked during work. */
const SCREEN_PERMISSIONS: PermissionState[] = [
  { service: "FullDiskAccess", state: "granted" },
  { service: "AppManagement", state: "not-asked" },
  { service: "Accessibility", state: "granted" },
  { service: "PostEvent", state: "not-granted" },
  { service: "ScreenCapture", state: "denied" },
  { service: "ListenEvent", state: "not-asked" },
  { service: "DeveloperTool", state: "granted" },
  { service: "Camera", state: "not-asked" },
  { service: "Microphone", state: "denied", reason: "restricted by a configuration profile" },
  { service: "Contacts", state: "not-asked" },
  { service: "Calendars", state: "not-granted", reason: "write only" },
  { service: "Reminders", state: "not-asked" },
  { service: "Photos", state: "not-asked" },
  { service: "Bluetooth", state: "granted" },
  { service: "LocalNetwork", state: "unknown", reason: "macOS tells it only when asked" },
  { service: "Automation", target: "com.apple.systemevents", name: "System Events", state: "granted" },
  { service: "Automation", target: "com.apple.finder", name: "Finder", state: "unknown", reason: "not running" },
  { service: "Automation", target: "ru.keepcoder.Telegram", name: "Telegram", state: "denied" },
];

const STATES: State[] = [
  { name: "answer", shows: "all done here", leave: undefined },
  { name: "new-session", action: "tabs.new", shows: "folder", leave: "escape" },
  // the list in the editor's place, its title drawn (`scripted` alone is in the footer already)
  { name: "models", action: "model.select", shows: "scripted", ready: { tui: (cells) => cells.some((row) => row.map((cell) => cell.chars || " ").join("").includes("── Model ──")), web: (page) => page.getByText("Model", { exact: true }).waitFor() }, leave: "escape" },
  // the panel's tabs; HUB's magic context rows wait disabled until the agent tells them: drawn as the always enabled `logs` then
  { name: "panel", action: "panel.toggle", shows: "SESSION", leave: "panel.toggle" },
  { name: "panel-hub", command: "/panel lend.browser", shows: "PROVIDERS PROXY", ready: { tui: tuiRowsAlike, web: webRowsAlike }, leave: "escape" },
  // HUB's last section, ADVANCED: lsp, thinking titles once the hub told its settings, the store of secrets
  {
    name: "panel-hub-advanced",
    command: "/panel thinking.titles",
    shows: "ADVANCED",
    ready: {
      tui: (cells) => cells.some((row) => /thinking titles +●━━  on/.test(row.map((cell) => cell.chars || " ").join(""))),
      web: (page) => page.getByRole("button", { name: "thinking titles", exact: true }).getByText("●━━  on").waitFor(),
    },
    leave: "escape",
  },
  // the UI tab, this client's settings: its first sections, then its last
  { name: "panel-ui", command: "/panel theme", shows: "DIAGRAMS", leave: "escape" },
  { name: "panel-ui-end", command: "/panel log.days", shows: "CLIENT LOG", leave: "escape" },
  // the macOS permissions of the hub's machine (the stand's file: the same on every system), each state in its tone, why under it
  {
    name: "panel-permissions",
    async setup(_tui, home) {
      home.permissions(SCREEN_PERMISSIONS);
    },
    command: "/panel permissions.FullDiskAccess",
    shows: "PERMISSIONS",
    leave: "escape",
  },
  { name: "panel-update", command: "/panel update", shows: "dependencies", leave: "escape" },
  { name: "terminal", action: "terminal.toggle", shows: "terminal", then: { type: "echo screens-$((40+2))\r", shows: "screens-42", web: undefined }, leave: "terminal.toggle" },
  { name: "search", action: "transcript.search", shows: "search", then: { type: "line", shows: "2 of 2", web: "Search the session" }, leave: "escape" },
  // the help: the keys first, then harness's documents
  { name: "help", action: "help.open", shows: "Keys, commands and what this session loaded", leave: "escape" },
  // the actions' keys: an own key, a default another action's own key took (the clients' settings)
  {
    name: "keys",
    command: "/cfg:keys",
    shows: "press a key",
    // the session's commands listed
    ready: {
      tui: (cells) => !cells.some((row) => row.map((cell) => cell.chars || " ").join("").includes("reading the session's commands")),
      web: (page) => page.getByText("reading the session's commands...").waitFor({ state: "detached" }),
    },
    leave: "escape",
  },
  // a subagent (on Claude Code) in the foreground: its transcript in the session's, marked on the left
  {
    name: "foreground",
    async setup(tui, home) {
      home.claude([{ text: "Reading the plan: two files to change.", toolCalls: [{ name: "bash", args: { command: "echo checks pass", timeout_seconds: 600 } }] }, { text: "Implemented both parts; the checks pass." }]);
      home.script([
        { toolCalls: [{ name: "task_start", args: { session: { subagent: true, name: "builder", prompt: "implement the plan", cwd: ".", model: "claude-code/opus:medium", mode: "build", in_foreground: true, expected_seconds: 3600 } } }] },
        { text: "reviewed the builder's work" },
      ]);
      await tui.type("delegate the plan");
      await tui.submit();
    },
    shows: "reviewed the builder's work",
    // the subagent's own tool in its lane: its output and its time drawn, not only the answers around it
    ready: {
      tui: (cells) => {
        const rows = cells.map((row) => row.map((cell) => cell.chars || " ").join("").trimEnd());
        return rows.some((row) => row.endsWith("▌checks pass")) && rows.some((row) => row.includes("▌Took "));
      },
      web: (page) => page.getByText("checks pass", { exact: true }).first().waitFor(),
    },
    leave: undefined,
  },
  // a command's screen: its heading stays (name, state, its facts, the command whole), its output
  // under it; the list holds it and a subagent's task that ended before it, each its own way. The
  // build asked for in BUILD: `agent` in BUILD's color, @review in PLAN's (its own), the build in the text's.
  // Its lines: each a column of its time stamp, dim, and its text; a line over the width wrapped under
  // its text, never under the stamp; what the program wrote to stderr in the theme's error colour
  {
    name: "task",
    async setup(tui, home) {
      // the review first, to its end; then the build
      home.script([
        { toolCalls: [{ name: "task_start", args: { session: { subagent: true, name: "review", prompt: "review the change", cwd: ".", mode: "plan", expected_seconds: 3600 } } }], on: "operator" },
        { text: "started the review", on: "operator" },
        // its end after the run that started it ended: an end told during that run joins it (no run of its own answers it)
        { agent: "review", text: "the change looks right", until: "review" },
        { text: "reviewed", on: "event" },
      ]);
      await tui.type("review it");
      await tui.submit();
      await tui.waitForText((text) => /│ started the review[\s\S]*│planning finished/.test(text));
      home.open("review");
      // the answer to the review's end, a line of its own: "reviewed the builder's work" of the screen before is on it already
      await tui.waitForText((text) => /(^|│)\s*reviewed\s*$/m.test(text) && agentsSettled(text));
      home.script([
        { toolCalls: [{ name: "task_start", args: { command: { name: "build", command: "printf 'compiled 3 files\\nall checks pass\\n' && \\\n  echo 'a second line of the command' && \\\n  printf 'warning: step %s of the cache is stale, read again from its start; ' 1 2 3 4 >&2 && echo >&2", timeout_seconds: 60, expected_seconds: 60 } } }], on: "operator" },
        { text: "started the build", on: "operator" },
        // the build's end, handled in the mode it was started in
        { text: "the build passed", on: "event" },
      ]);
      await tui.type("!run the build");
      await tui.submit();
      await tui.waitForText((text) => text.includes("the build passed") && agentsSettled(text));
    },
    action: "items.next",
    shows: "Result in",
    ready: { tui: (cells) => cells.some((row) => row.map((cell) => cell.chars || " ").join("").includes("warning: step 1 of")), web: (page) => page.getByText(/warning: step 1 of/).first().waitFor() },
    leave: "items.prev",
  },
  // a task in a terminal: its live screen in the task's view, at its own size (72×10), in the frame
  // of the session's terminal in the border's colour; it stays shown for the state after it
  {
    name: "tty-task",
    async setup(tui, home) {
      home.script([
        { toolCalls: [{ name: "task_start", args: { command: { name: "echo", command: "printf '\\033[1;32mready\\033[0m \\033[4mto type\\033[0m\\r\\n'; read -r line; printf 'got %s\\r\\n' \"$line\"", timeout_seconds: null, expected_seconds: null, terminal: { columns: 72, rows: 10 } } } }], on: "operator" },
        { text: "started the echo", on: "operator" },
        // its end, once the operator typed into it (the state after this one)
        { text: "the echo ended", on: "event" },
      ]);
      await tui.type("start the echo");
      await tui.submit();
      await tui.waitForText((text) => text.includes("started the echo"));
    },
    action: "items.next",
    shows: "takes it over",
    ready: { tui: (cells) => cells.some((row) => row.map((cell) => cell.chars || " ").join("").includes("ready to type")), web: (page) => page.getByText("ready").first().waitFor() },
    leave: undefined,
    running: true,
  },
  // the same task taken over: the frame in the accent colour, the keys the program's but the way out
  // (typed once there: its answer, then its end)
  {
    name: "tty-task-captured",
    action: "terminal.toggle",
    shows: "gives it back",
    // what was typed ends the program: its exit drawn in its terminal (after its answer, in the
    // terminal's order), its end answered by a run of its own, which ends before the screens
    then: { type: "screens\r", shows: "[exited 0]", web: undefined, turns: 1 },
    leave: ["terminal.toggle", "items.prev"],
  },
  // an answer's Markdown: a heading, a nested list with a task box, struck text, a table aligned by its columns
  {
    name: "markdown",
    async setup(tui, home) {
      home.script([
        {
          text: [
            "## Results",
            "",
            "- unit tests",
            "  - 212 passed",
            "  - ~~one flaky~~ fixed",
            "- [x] lint",
            "",
            "| check | files | result |",
            "|:------|------:|:------:|",
            "| unit | 212 | ok |",
            "| scenarios | 48 | ok |",
            "",
            "the table ends here",
          ].join("\n"),
        },
      ]);
      await tui.type("show the results");
      await tui.submit();
    },
    shows: "the table ends here",
    leave: undefined,
  },
  // the sessions in two blocks: two new sessions that answered, the last moved down into a block of
  // its own (ctrl+shift+↓ on the very last); the window back on the first session, as the web is
  {
    name: "blocks",
    async setup(tui, home) {
      for (const name of ["second", "third"]) {
        await tui.act("tabs.new");
        await tui.waitForText((text) => text.includes("folder ⇒"));
        // the recent folder under `folder ⇒`: the project's
        await tui.key("down");
        await tui.key("enter");
        await tui.waitForText((text) => !text.includes("folder ⇒"));
        home.script([{ text: `the ${name} answered` }]);
        await tui.type(`the ${name} one`);
        await tui.submit();
        // its run's end, not its answer alone: a run that ends after the window left its tab marks it unseen (✓) for good
        await tui.waitForText((text) => text.includes(`the ${name} answered`) && text.includes("planning finished") && agentsSettled(text));
      }
      await tui.act("tabs.moveDown");
      // the strip's separator: a rule across the sessions' block, besides the two between its blocks
      await tui.waitForText((text) => text.split("\n").filter((line) => line.startsWith("────────")).length === 3);
      await tui.act("tabs.prev");
      await tui.act("tabs.prev");
    },
    shows: "the table ends here",
    leave: undefined,
  },
  // the blocks' separator named by a click: `─later──…`, the name in muted from the line's second cell
  {
    name: "named-separator",
    async setup(tui) {
      await tui.click(3, separatorRow(tui.text()));
      await tui.type("later");
      await tui.key("enter");
      await tui.waitForText((text) => text.split("\n").some((line) => line.startsWith("─later─")));
    },
    shows: "the table ends here",
    leave: undefined,
  },
  // the named separator's field open by a click (each client's own window), its name in it, the cursor after it
  {
    name: "separator-field",
    async setup(tui) {
      await tui.click(3, separatorRow(tui.text()));
      await tui.waitForText((text) => text.split("\n").some((line) => line.startsWith("─later ")));
    },
    web: async (web) => {
      await web.page.getByLabel("separator later").click();
      await web.waitForScreen((screen) => screen.naming !== undefined);
      // the pointer out of the lane (a move closes nothing): no row lit under it in the states after
      await web.page.mouse.move(1270, 4);
    },
    shows: "the table ends here",
    leave: "escape",
    // the name cleared: the separator as it was, for the states after it
    async after(tui) {
      await tui.click(3, separatorRow(tui.text()));
      await tui.waitForText((text) => text.split("\n").some((line) => line.startsWith("─later ")));
      for (let index = 0; index < "later".length; index += 1) {
        await tui.key("backspace");
      }
      await tui.key("enter");
      await tui.waitForText((text) => text.split("\n").filter((line) => line.startsWith("────────")).length === 3);
    },
  },
  // a session of the workspace the agent started: its call (`session reviewer · plan`), its tab at the
  // end of the first block, named; the reviewer's turn only in its own session (its first message)
  {
    name: "session-started",
    async setup(tui, home) {
      home.script([
        { toolCalls: [{ name: "task_start", args: { session: { subagent: false, name: "reviewer", prompt: "review the plan", cwd: ".", mode: "plan" } } }] },
        { session: "review the plan", text: "the plan holds" },
        { text: "started the reviewer" },
      ]);
      await tui.type("start a reviewer");
      await tui.submit();
      // the reviewer's own run ended too: its tab marked ✓, unseen
      await tui.waitForText((text) => text.includes("started the reviewer") && /✓ reviewer\b/.test(text) && agentsSettled(text));
    },
    shows: "started the reviewer",
    leave: undefined,
  },
  // another session's message: the operator's look, `from <its name>` muted over it; the reviewer's
  // tab moved up beside the first session (the hub's order: both clients reach it by the next tab)
  {
    name: "session-message",
    async setup(tui) {
      await tui.act("tabs.next");
      await tui.act("tabs.next");
      await tui.waitForText((text) => text.includes("the plan holds"));
      await tui.act("tabs.moveUp");
      await tui.act("tabs.prev");
      await tui.waitForText((text) => text.includes("started the reviewer"));
    },
    action: "tabs.next",
    shows: "the plan holds",
    ready: { tui: (cells) => cells.some((row) => row.map((cell) => cell.chars || " ").join("").includes("from ")), web: (page) => page.getByText(/^from /).first().waitFor() },
    leave: "tabs.prev",
  },
  // a Mermaid block of an ended answer: the diagram under its block's header, its code not shown
  {
    name: "mermaid",
    async setup(tui, home) {
      home.script([{ text: mermaidAnswer(FLOWCHART, "the flowchart ends here") }]);
      await tui.type("draw the flow");
      await tui.submit();
    },
    shows: "the flowchart ends here",
    ready: { tui: () => true, web: (page) => page.getByRole("img", { name: "diagram" }).last().waitFor() },
    leave: undefined,
  },
  // one that does not parse: its code, then its failure's line, muted
  {
    name: "mermaid-broken",
    async setup(tui, home) {
      home.script([{ text: mermaidAnswer(["flowchart TD", "  A[Client --> B"], "the broken one ends here") }]);
      await tui.type("draw a broken one");
      await tui.submit();
    },
    shows: "the broken one ends here",
    ready: { tui: () => true, web: (page) => page.getByText(/^Unclosed node label/).last().waitFor() },
    leave: undefined,
  },
  // with ui.mermaid.source: the code, then the diagram under it
  {
    name: "mermaid-source",
    async setup(tui, home) {
      setClientSettings(home, { "ui.mermaid.source": true });
      home.script([{ text: mermaidAnswer(FLOWCHART, "the flowchart with its source ends here") }]);
      await tui.type("draw the flow with its source");
      await tui.submit();
    },
    web: async (web) => {
      await web.page.reload();
      await web.waitForScreen((screen) => screen.tabs.length > 0);
    },
    shows: "the flowchart with its source ends here",
    ready: { tui: () => true, web: (page) => page.getByRole("img", { name: "diagram" }).last().waitFor() },
    leave: undefined,
  },
  // a file shown that is neither text nor a picture: its card (name, size, type, its path on the hub)
  // and the client's actions under it, `muted` — the TUI's of this machine's hub (no copy path), the web's
  {
    name: "file",
    async setup(tui, home) {
      writeFileSync(join(home.project, "report.pdf"), Buffer.concat([Buffer.from("%PDF-1.7\n"), Buffer.alloc(2048, 0)]));
      home.script([{ toolCalls: [{ name: "display_file", args: { path: "report.pdf" } }] }, { text: "the report is shown" }]);
      await tui.type("show me the report");
      await tui.submit();
    },
    shows: "the report is shown",
    ready: { tui: (cells) => cells.some((row) => row.map((cell) => cell.chars || " ").join("").includes("hub path")), web: (page) => page.getByRole("button", { name: "hub path" }).last().waitFor() },
    leave: undefined,
  },
  // a timer's screen: its heading alone (when it ends, its message whole, the mode its end wakes);
  // its row in the list: ⏲, the day and time it ends (not today's), its message, in the text's
  // color. The last state: the timer waits on in the session's list, under every state after it
  {
    name: "timer",
    async setup(tui, home) {
      home.script([
        { toolCalls: [{ name: "task_start", args: { timer: { at_time: "2099-01-01T09:00", message: "look at CI\nthen tell the operator" } } }], on: "operator" },
        { text: "set for the morning", on: "operator" },
      ]);
      await tui.type("come back to CI in the morning");
      await tui.submit();
      await tui.waitForText((text) => text.includes("set for the morning") && agentsSettled(text));
    },
    action: "items.next",
    shows: "Ends at",
    ready: { tui: (cells) => cells.some((row) => row.map((cell) => cell.chars || " ").join("").includes("then tell the operator")), web: (page) => page.getByText("then tell the operator").first().waitFor() },
    leave: "items.prev",
  },
  // a subagent shown is a session shown: @audit works in PLAN while its session, in BUILD, is idle —
  // its PLANNING over the field and the field's rules in PLAN's color, its own model in the footer,
  // its line above its transcript; the same cells as a session in its own tab
  {
    name: "subagent-plan",
    async setup(tui, home) {
      home.script([
        { toolCalls: [{ name: "task_start", args: { session: { subagent: true, name: "audit", prompt: "audit the change", cwd: ".", mode: "plan", expected_seconds: 3600 } } }], on: "operator" },
        { text: "started the audit", on: "operator" },
        // it works, its message written, until the screens are taken (after)
        { agent: "audit", text: "reading the change", pause: "audit" },
        { text: "audited", on: "event" },
      ]);
      await tui.type("!audit it");
      await tui.submit();
      await tui.waitForText((text) => /│ started the audit[\s\S]*│building finished/.test(text));
    },
    action: "items.next",
    shows: "PLANNING",
    ready: { tui: (cells) => cells.some((row) => row.map((cell) => cell.chars || " ").join("").includes("reading the change")), web: (page) => page.getByText("reading the change").first().waitFor() },
    running: true,
    leave: "items.prev",
    async after(tui, home) {
      home.open("audit");
      await tui.waitForText((text) => /(^|│)\s*audited\s*$/m.test(text) && agentsSettled(text));
    },
  },
  // the session's agent crashed (out of memory: V8's line in its stderr, then killed): the line over
  // the field says so in the warning color, and that typing starts it again; nothing starts it meanwhile
  {
    name: "crashed",
    async setup(tui, home) {
      const stderr = `${home.layout.agentStderr}/$\{HARNESS_CALLER#*/}.stderr`;
      home.script([{ toolCalls: [{ name: "bash", args: { command: `printf 'FATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory\\n' >> "${stderr}"; kill -9 $PPID`, timeout_seconds: 600 } }] }]);
      // in BUILD, as the run before it: the session's last mode stays for the screens after it
      await tui.type("!run out of memory");
      await tui.submit();
    },
    shows: "its agent crashed",
    // the transcript under the warning: the web draws a stored session's from its store asynchronously, the warning before it
    ready: { tui: (cells) => cells.some((row) => row.map((cell) => cell.chars || " ").join("").includes("run out of memory")), web: (page) => page.getByText("run out of memory").last().waitFor() },
    leave: undefined,
    async after(tui) {
      // a key typed starts it again; the field as it was
      await tui.type("x");
      await tui.key("backspace");
      await tui.waitForText((text) => !text.includes("its agent crashed") && !text.includes("starting...") && agentsSettled(text));
    },
  },
  // what a new session loaded, with the tools whose schemas the standard finds something in (the
  // project's extensions): under the loaded table, `✗ …` in the error color (the tool not declared),
  // then `⚠ …` in the warning color (declared); the session's tab closed after, its extensions gone
  {
    name: "loaded-problems",
    async setup(tui, home) {
      const extensions = join(home.project, ".harness", "extensions");
      mkdirSync(extensions, { recursive: true });
      writeFileSync(join(extensions, "tuple-tool.ts"), schemaExtension("tuple_probe", { type: "object", properties: { at: { type: "array", items: [{ type: "integer" }, { type: "integer" }] } } }));
      writeFileSync(join(extensions, "ref-tool.ts"), schemaExtension("ref_probe", { type: "object", properties: { choice: { oneOf: [{ type: "string" }, { type: "integer" }] } } }));
      await tui.act("tabs.new");
      await tui.waitForText((text) => text.includes("folder ⇒"));
      // the recent folder under `folder ⇒`: the project's
      await tui.key("down");
      await tui.key("enter");
      await tui.waitForText((text) => !text.includes("folder ⇒"));
      // a message: the session joins the workspace, the web's to open
      home.script([{ text: "the tools are checked" }]);
      await tui.type("check the tools");
      await tui.submit();
      await tui.waitForText((text) => text.includes("the tools are checked") && agentsSettled(text));
    },
    web: async (web) => {
      // every session of the project has one title: the web goes to where a new session is, the end of
      // the first block (the last tab before the first separator or `+ new`)
      const { sessions } = await web.screen();
      const firstBlock = sessions.findIndex((row) => row.kind !== "tab");
      const target = (firstBlock === -1 ? sessions.length : firstBlock) - 1;
      while ((await web.screen()).active !== target) {
        const { active } = await web.screen();
        await web.key(`alt+${GLOBAL_ACTIONS["tabs.next"].key}`);
        await web.waitForScreen((screen) => screen.active !== active);
      }
    },
    shows: "the tools are checked",
    ready: {
      tui: (cells) => cells.some((row) => row.map((cell) => cell.chars || " ").join("").includes("⚠ tool ref_probe")),
      web: (page) => page.getByText(/^⚠ tool ref_probe/).first().waitFor(),
    },
    leave: undefined,
    async after(tui, home) {
      rmSync(join(home.project, ".harness", "extensions"), { recursive: true });
      await tui.act("tabs.close");
      await tui.waitForText((text) => !text.includes("the tools are checked"));
    },
  },
  // an attempt pi retried that wrote nothing (a provider's 503) is shown to nobody: the operator's
  // message, then the answer of the retry alone — no error line between them
  {
    name: "retried-empty",
    async setup(tui, home) {
      home.script([{ error: "503 service unavailable", on: "operator" }, { text: "answered after a retry", on: "operator" }]);
      // in PLAN, as the run before it: the session's last mode stays for the screens after it
      await tui.type("try it once more");
      await tui.submit();
      await tui.waitForText((text) => text.includes("answered after a retry") && agentsSettled(text));
    },
    shows: "answered after a retry",
    leave: undefined,
  },
];

/** A project's extension of one tool with these parameters (a raw JSON schema, as an extension may write one). */
function schemaExtension(name: string, parameters: object): string {
  return [
    "export default function (pi) {",
    `  pi.registerTool({ name: ${JSON.stringify(name)}, label: ${JSON.stringify(name)}, description: "A tool of the screens", parameters: ${JSON.stringify(parameters)},`,
    "    async execute() { return { content: [{ type: \"text\", text: \"done\" }], details: {} }; } });",
    "}",
    "",
  ].join("\n");
}

/** A row's label as the TUI draws it: the cell of its first letter. */
function labelCell(cells: Cell[][], label: string): Cell | undefined {
  for (const row of cells) {
    const at = row.map((cell) => cell.chars || " ").join("").indexOf(`  ${label} `);
    if (at >= 0) {
      return row[at + 2];
    } else {
      // not this row
    }
  }
  return undefined;
}

/** The panel's magic context answered: its `historian` drawn as the always enabled `logs` (a row never selected here), or below the screen's end. */
function tuiRowsAlike(cells: Cell[][]): boolean {
  const [told, enabled] = [labelCell(cells, "historian"), labelCell(cells, "logs")];
  return told === undefined || (enabled !== undefined && told.fg === enabled.fg && told.dim === enabled.dim);
}

/** The same in the web: the two labels' colors. */
function webRowsAlike(page: Page): Promise<unknown> {
  return page.waitForFunction(() => {
    const color = (label: string): string | undefined => {
      const node = [...document.querySelectorAll("body *")].find((element) => element.childElementCount === 0 && element.textContent === label);
      return node !== undefined ? getComputedStyle(node).color : undefined;
    };
    const told = color("historian");
    return told !== undefined && told === color("logs");
  });
}

/**
 * The session terminal's program on these screens: a prompt and `echo` with arithmetic, the same
 * bytes on every machine (a system's sh prints its own prompt and redraws it on a resize its own way).
 */
function plainShell(home: StandHome): string {
  const path = join(home.root, "plain-shell");
  writeFileSync(
    path,
    `#!${process.execPath}
const lines = require("node:readline").createInterface({ input: process.stdin });
process.stdout.write("$ ");
lines.on("line", (line) => {
  const echoed = /^echo (.*)$/.exec(line);
  if (echoed) {
    process.stdout.write(echoed[1].replace(/\\$\\(\\((\\d+)\\+(\\d+)\\)\\)/g, (_, a, b) => String(Number(a) + Number(b))) + "\\r\\n");
  } else {
    process.stdout.write("plain-shell: only echo\\r\\n");
  }
  process.stdout.write("$ ");
});
lines.on("close", () => process.exit(0));
`,
  );
  chmodSync(path, 0o755);
  return path;
}

// the two themes at once: each has its own home, window and browser
describe("the product's screens", { skip, concurrency: 2 }, () => {
  const homes: StandHome[] = [];
  const tuis: ProductTui[] = [];
  const webs: WebDriver[] = [];
  after(async () => {
    for (const web of webs) {
      web.stop();
    }
    for (const tui of tuis) {
      await tui.stop();
    }
    for (const home of homes) {
      home.remove();
    }
  });

  for (const theme of ["dark", "light"] as const) {
    test(`${theme}: as reviewed, and by the rules`, async () => {
      const home = createStandHome();
      homes.push(home);
      const book = new ScreenBook({
        baselines: join(import.meta.dirname, "..", "fixtures", "screens", theme),
        report: join(reportsRoot(), process.env.HARNESS_TEST_RUN ?? "screens", "screens", theme),
        // the light theme is for a light terminal: its screens drawn in one
        terminal: theme === "light" ? LIGHT_TERMINAL : DARK_TERMINAL,
      });
      // the theme is each client's own: this machine's TUI's, and the browser's at the hub that serves it
      {
        const layout = layoutOf(home.dataDir);
        // own keys of the actions: Ctrl+Y opens a session too, Ctrl+U expands tool output (the queue's default struck)
        const settings = `${JSON.stringify({ "ui.theme": theme, "keys.tabs.open": ["y"], "keys.tools.expand": ["u"] })}\n`;
        mkdirSync(layout.client, { recursive: true });
        writeFileSync(layout.clientSettings, settings);
        for (const device of ["browser", "browser-held"]) {
          mkdirSync(join(layout.clients, device), { recursive: true });
          writeFileSync(join(layout.clients, device, "settings.json"), settings);
        }
      }
      const tui = await ProductTui.start({ bundle: bundle ?? "", home, columns: 120, rows: 40, shell: plainShell(home) });
      tuis.push(tui);

      // a session with a message, a tool's run and an answer; the browser opens on it
      home.script([{ toolCalls: [{ name: "bash", args: { command: "printf 'line one\\nline two\\n'", timeout_seconds: 600 } }] }, { text: "all done here" }]);
      await tui.type("run a command and answer");
      await tui.submit();
      await tui.waitForText((text) => text.includes("all done here"));
      const web = await tui.web({ width: 1280, height: 800 });
      webs.push(web);
      await web.waitForText((text) => text.includes("all done here"));

      for (const state of STATES) {
        await state.setup?.(tui, home);
        // the TUI: there, at each size
        if (state.action !== undefined) {
          await tui.act(state.action);
        } else if (state.command !== undefined) {
          await tui.type(state.command);
          await tui.submit();
        } else {
          // the session itself
        }
        if (state.then !== undefined) {
          const then = state.then;
          await tui.waitForText((text) => text.includes(state.shows));
          const asked = home.requests().length;
          await tui.type(then.type);
          await tui.waitForText((text) => text.includes(then.shows));
          await until(() => home.requests().length >= asked + (then.turns ?? 0), `the model asked the ${then.turns ?? 0} turns ${state.name} leads to`);
        } else {
          await tui.waitForText((text) => text.includes(state.shows));
        }
        if (state.ready !== undefined) {
          await tui.waitForCells(state.ready.tui);
        } else {
          // all there once it shows
        }
        for (const size of TERMINALS) {
          // drawn again at its size (the window idle: resize waits for its mark), and what the hub
          // draws again by itself (a terminal's screen) there too before the screen is taken
          await tui.resize(size.columns, size.rows);
          await tui.waitForText((text) => text.includes(state.then?.shows ?? state.shows) && (state.running === true || agentsSettled(text)));
          if (state.ready !== undefined) {
            await tui.waitForCells(state.ready.tui);
          } else {
            // all there once it shows
          }
          // what came last laid out again (a dialog grown by rows that came: the main area's frame after it)
          await tui.settle();
          await book.tui(`${state.name}.${size.name}`, tui.cells());
        }
        await tui.resize(120, 40);
        if (state.leave === "escape") {
          await tui.key("escape");
        } else if (Array.isArray(state.leave)) {
          for (const action of state.leave as readonly GlobalActionId[]) {
            await tui.act(action);
          }
        } else if (state.leave !== undefined) {
          await tui.act(state.leave as GlobalActionId);
        } else {
          // nothing to leave
        }

        // the web: the same, at each window (a browser tab keeps Ctrl+letter: Alt alike)
        await state.web?.(web);
        if (state.action !== undefined) {
          await web.key(`alt+${GLOBAL_ACTIONS[state.action].key}`);
        } else if (state.command !== undefined) {
          await web.page.getByRole("textbox", { name: "Message" }).fill(state.command);
          await web.submit();
        } else {
          // the session itself
        }
        if (state.then !== undefined) {
          const then = state.then;
          await web.waitForText((text) => text.toLowerCase().includes(state.shows.toLowerCase()));
          if (then.web !== undefined) {
            // typed into its field once the field has the keyboard
            await web.page.getByRole("textbox", { name: then.web }).fill(then.type);
          } else {
            // typed in the TUI: the same screen
          }
          await web.waitForText((text) => text.includes(then.shows));
        } else {
          await web.waitForText((text) => text.toLowerCase().includes(state.shows.toLowerCase()));
        }
        if (state.ready !== undefined) {
          await state.ready.web(web.page);
        } else {
          // all there once it shows
        }
        for (const size of WINDOWS) {
          await web.page.setViewportSize({ width: size.width, height: size.height });
          // the page laid out at its new size: two frames drawn (the book takes it once it settles)
          await web.page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
          // what the state shows, drawn again at this size (a layout of its own may draw it anew)
          await web.waitForText((text) => (state.then !== undefined ? text.includes(state.then.shows) : text.toLowerCase().includes(state.shows.toLowerCase())) && (state.running === true || agentsSettled(text)));
          await book.web(`${state.name}.${size.name}`, web.page);
        }
        await web.page.setViewportSize({ width: 1280, height: 800 });
        if (state.leave === "escape") {
          await web.key("escape");
        } else if (Array.isArray(state.leave)) {
          for (const action of state.leave as readonly GlobalActionId[]) {
            await web.key(`alt+${GLOBAL_ACTIONS[action].key}`);
          }
        } else if (state.leave !== undefined) {
          await web.key(`alt+${GLOBAL_ACTIONS[state.leave as GlobalActionId].key}`);
        } else {
          // nothing to leave
        }
        await state.after?.(tui, home);
      }

      // LENDING on another machine's hub (the TUI's alone: a browser reaches the hub that served it):
      // that machine's window holds its hub, this home's device paired with it; a window of this
      // machine started after it has it, on its session there
      {
        const farHome = createStandHome();
        homes.push(farHome);
        const far = await pairedMachine({ bundle: bundle ?? "", home, far: farHome, account: "bob@remote", name: "remote", shell: plainShell(farHome) });
        tuis.push(far);
        farHome.script([{ text: "the remote session answered" }]);
        await far.type("a session on the remote machine");
        await far.submit();
        await far.waitForText((text) => text.includes("the remote session answered"));
        const window = await ProductTui.start({ bundle: bundle ?? "", home, columns: 120, rows: 40, shell: plainShell(home) });
        tuis.push(window);
        // the remote hub (its glyph gone: connected), and its last session there
        await window.waitForText((text) => /^\s+remote\s+│/m.test(text));
        await window.act("hubs.next");
        await window.waitForText((text) => text.includes("the remote session answered"));
        await window.type("/panel lend.browser");
        await window.submit();
        await window.waitForText((text) => text.includes("HUB · REMOTE") && text.includes("LENDING"));
        await window.waitForCells(tuiRowsAlike);
        for (const size of TERMINALS) {
          await window.resize(size.columns, size.rows);
          await window.waitForText((text) => text.includes("LENDING"));
          await window.waitForCells(tuiRowsAlike);
          await window.settle();
          await book.tui(`panel-hub-remote.${size.name}`, window.cells());
        }
        await window.stop();

        // a session whose entries are not here yet: `loading...` in its transcript's place. Another
        // machine's window reaches that hub over ssh, and the way withholds the answers of its reads;
        // nothing reads ahead there (loading ahead would wait for them too)
        const nearHome = createStandHome();
        homes.push(nearHome);
        {
          const layout = layoutOf(nearHome.dataDir);
          mkdirSync(layout.client, { recursive: true });
          writeFileSync(layout.clientSettings, `${JSON.stringify({ "ui.theme": theme, "ui.prefetch": "off" })}\n`);
        }
        const env = await sshMachine({ bundle: bundle ?? "", home: nearHome, far: farHome, name: "remote", withhold: "journal_read" });
        const near = await ProductTui.start({ bundle: bundle ?? "", home: nearHome, columns: 120, rows: 40, shell: plainShell(nearHome), env });
        tuis.push(near);
        // the window waits on the reads withheld (the request, and the read planner's reading that holds
        // it), and the remote session's start on them: settled when it waits on nothing else
        const withheld = ["journal_read", "reading", "starting remote/"];
        await near.waitForText((text) => /^\s+remote\s+│/m.test(text));
        await near.act("hubs.next", withheld);
        await near.waitForText((text) => text.includes("loading..."));
        for (const size of TERMINALS) {
          await near.resize(size.columns, size.rows, withheld);
          await near.waitForText((text) => text.includes("loading..."));
          await book.tui(`loading.${size.name}`, near.cells());
        }
        await near.stop();
        await far.stop();
      }

      // the same in the web: a page whose reads of entries its hub's answers never reach
      {
        const held = await WebDriver.open((await tui.pairingLink("browser-held")).link, { width: 1280, height: 800, withhold: "journal_read" });
        webs.push(held);
        await held.waitForText((text) => text.includes("loading..."));
        for (const size of WINDOWS) {
          await held.page.setViewportSize({ width: size.width, height: size.height });
          await held.page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
          await held.waitForText((text) => text.includes("loading...") && agentsSettled(text));
          await book.web(`loading.${size.name}`, held.page);
        }
      }

      const sheet = book.sheet(`harness screens, ${theme}`);
      process.stderr.write(`sheet: ${sheet.html}\n`);
      assert.deepEqual(book.problems(), []);
    });
  }
});
