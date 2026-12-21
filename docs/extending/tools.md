# Tools and extensions

A tool is registered as pi documents it ([`pi.registerTool`](../../pi/coding-agent/docs/extensions.md#piregistertooldefinition),
[custom tools](../../pi/coding-agent/docs/extensions.md#custom-tools)). In harness three things
differ, because the tool runs in an agent and is drawn by clients elsewhere.

## Ask the operator through interactions

Inside harness's extension, a tool asks the operator through the host's `interactions.ask(kind,
payload, { signal, toolCallId })` (`packages/extension/src/host.ts`), never through
`ctx.ui.custom()`. The kinds and their payloads and answers are in
`packages/protocol/src/interactions.ts`:

| Kind | For |
|---|---|
| `gate` | approval of a file change (Allow / Reject with a comment / Stop) |
| `secret` | a secret value that never reaches the model |
| `questions` | `ask_user`'s call (the parameters of the bundled `pi-ask-user` package, whose tool it is); the answer is the tool's result: the TUI runs pi-ask-user's own prompt, the app builds the same result (`packages/client/src/ask-user.ts`) |
| `choice` | one of a few options (the claude-code provider's limit dialog) |
| `display` | showing a file to the operator |
| `pi-dialog` | pi's `select`/`confirm`/`input`/`editor` of foreign extensions |

Every client draws them its own way; the first answer closes them everywhere. Pass the tool
call's `signal` so an aborted run closes the interaction.

Foreign extensions that call `ctx.ui.custom()` keep working in every client through the component
bridge: the TUI draws them as they are, the app as a remote terminal; with no such client the
component waits for one ([below](#the-extension-api-in-harness)).

## The extension API in harness

An extension written for pi ([extensions.md](../../pi/coding-agent/docs/extensions.md)) runs in
harness's agents as it is; what the interface does with its calls is the clients':

| The API | In harness |
|---|---|
| `ctx.ui.select/confirm/input/editor` | the same calls; they become `pi-dialog` interactions every client can answer |
| `ctx.mode` | `"tui"`: harness always has the operator's interface, so extensions draw for a terminal (`/mcp` opens its manager) |
| `ctx.ui.custom()`, component widgets | run in the agent; the TUI and the app show them through the component bridge — the app as a remote terminal (ANSI lines in a monospace font, keys as terminal bytes, pasted text, clicks at a cell; a key strip on phones). Without such a client the component waits and the status line says so |
| an MCP server's sign-in link (`openUrl`) | opened by the clients where they run (the TUI's machine, the app's browser), not on the hub; the link is in the status line too |
| `ctx.ui.setFooter`, `setHeader`, `setEditorComponent`, `onTerminalInput`, working indicators, `setTheme` | no effect: the footer, editor, indicators and themes belong to the client |
| `ctx.ui.setWidget`, `setStatus` | the widgets next to the field, the statuses on the last line under it |
| `ctx.isProjectTrusted()` | always true: every project is trusted |
| Renderers (`registerTool` renderCall/renderResult, `registerEntryRenderer`, `registerMessageRenderer`, `registerToolRenderer`) | the same; they run in the client, so they must draw from their arguments only |
| `getAgentDir()`, `CONFIG_DIR_NAME` | `~/.harness/agent` and `.harness` (the library is named harness) |

## Draw from the record only

`renderCall` and `renderResult` (and entry and message renderers) run in the client, which may
attach long after the call. Draw from the arguments, the result, its `details` and the entry data;
put what the drawing needs into `details` (the gate's comment travels this way). harness's own
renderers live in `packages/extension/src/presentation/`, without side effects at import.

## Tell the model by an event

What the model must learn while it works or waits — an alert, a CI run's end, a mail — is an event
of the session's journal: `pi.events.emit("harness:event", { source, text, facts?, mode })`, with
`mode` `plan`, `build` or `simple`: the mode the model handles it in, whatever mode the session is
in (idle, it starts a run of that mode; a run of another mode makes it wait for that run's end).
The journal records it, the model reads it once, the operator sees it in the transcript; a wrong one comes back on
`harness:event-rejected` with its reason ([subagents.md](subagents.md#events)). An extension
sends events only: tasks are the model's.

## Changes go through the gate

A tool that changes files asks `authorize(ctx, { tool, toolCallId, paths, lines })`
(`packages/extension/src/core/authorize.ts`): PLAN refuses changes outside the session
workspace, BUILD asks the operator with a `gate` interaction, SIMPLE allows the working
directory, madness allows all. `write` and `edit` are gated by the extension itself; `lsp_refactor`
asks once for its whole plan.

## Commands keep their output

`bash` keeps pi's name, parameters and rows but runs as command tasks run
(`packages/extension/src/tools/run.ts`: the session's shell with `pipefail`, its own process
group, the session's environment and secrets). Each call's output goes whole into a directory of
its own, `<session workspace>/bash/<time>-<call>/`: `stdout.log`, `stderr.log` and `combined.log`
(both streams in the order they came). The answer (`tools/command-result.ts`, the same for a
command task's end) gives the status and time, each stream's size and the directory, plus the
output: whole when the combined output is at most 100 lines and 12 KB, else its first 20 and last
80 lines (2.5 KB and 9.5 KB at most; a line longer than its part is cut with `…`) and between them a
line saying how many lines are not shown and where the whole is. Nothing is left out silently: a
model that sees both ends and the count has no reason to trim the output itself. The output read — the answer, the row, a task's
view, `task_output` — is what a terminal's lines would show (`packages/protocol/src/terminal-text.ts`:
a carriage return writes the line over, erase in line erases, tabs become spaces, other escape
sequences and control characters show nothing): drawn raw, a progress line's carriage return
would take the cursor out of its place on the screen. The logs keep the output as it was written,
and scripts' `stdout`/`stderr` too. Scripts get `exit_code`, `logs`, `sizes` and
`stdout`/`stderr` whole up to 1 MB each. The operator's row draws the result's details
(`DETAIL_TYPES.bash`): the output when it fits, else its latest lines and where the whole waits. These deviate from pi's bash, whose answer is the last
2000 lines or 50 KB of one merged stream.

A `bash` call or command task that would lose part of its output is refused before it runs
(`tools/output-cut.ts`, from the `tool_call` hook, so codemode's `tools.bash` and Claude's calls
are checked alike): a cutter after a pipe (`head`, `tail`, `cut`, `sed -n`, `awk` reading `NR`)
outside `$(…)`/`<(…)`, output sent into a file or `/dev/null`, `tee` (`$?` loses nothing: it is
allowed). The refusal names each part, what it does and what to do instead. The command is parsed
by the bundle's `shfmt` (mvdan/sh), so quoting, substitutions and heredocs are the grammar's (its
syntax tree's format is checked when the bundle builds: a `shfmt` that writes it otherwise fails the
build);
what other programs run (`ssh h '…'`, `bash -c '…'`) is a string to it. A command it cannot parse
runs (the shell tells its error), and a session whose shell is neither bash nor sh is not checked.
The refusal starts with `blocked (output cut): nothing ran.` and shows each part found as it is
written, what it does to the output and what to do instead.

## Where an extension lives

- In the bundle: added to `packages/extension/src/` (harness's own) or as a pi package in
  `nix/npm/package.json` and the manifest's `piExtensions` (`nix/package.nix`).
- For one user: `~/.harness/agent/extensions/`; for one project: `<project>/.harness/extensions/`.
  Both are picked up by the library's discovery when an agent starts; in a running session one it
  loaded reloads by itself when its file changes, a new one on `/reload` (ctrl+r)
  ([extension locations](../../pi/coding-agent/docs/extensions.md#extension-locations), with
  `.harness` where it says `.pi`).
- As a pi package (`npm:…`, `git:…` or a path; its `package.json` lists its resources under
  `"pi"`): `/packages` in a session adds it for the user (`~/.harness/agent/settings.json`) or the
  project (`<project>/.harness/settings.json`), updates and removes it. Packages install on the
  hub, where the agents run; the session may reload at once, new sessions take them as they start.
