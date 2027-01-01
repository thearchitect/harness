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

## Parameters in the portable core

A tool's parameters reach every model API the session may use, and some (Anthropic's) check each
tool's schema against JSON Schema 2020-12 before they answer: one schema they refuse fails the whole
request, every tool's and every session's on that model. So a tool's parameters use only the
portable core of JSON Schema 2020-12 — the words every dialect reads alike: `type`, `properties`,
`required`, `additionalProperties`, `items` (one schema), `enum`, `const`, `anyOf`, `description`,
`title`, `default`, `minimum`, `maximum`, `minLength`, `maxLength`, `pattern`, `minItems`,
`maxItems`. Not `$ref` and `$defs`, `oneOf`, `allOf`, `not`, `prefixItems`, `nullable` or other
OpenAPI words.

A tuple is an array of a fixed length, never `Type.Tuple`: TypeBox writes it in draft-07's form
(`items` as an array), which a 2020-12 API refuses.

```ts
// a cell of the screen: [column, row]
at: Type.Array(Type.Integer({ minimum: 1 }), { minItems: 2, maxItems: 2 }),
```

An agent checks every tool it declares when it loads its extensions and at each `/reload`
(`packages/extension/src/core/tool-schemas.ts`): a tool whose schema is invalid against the 2020-12
meta-schema (or whose `pattern` is no regular expression) is not declared to the model, and the
session's resources show it as `✗ tool <name> (<extension>): schema invalid at <path>: <reason>`; a
tool with a word outside the core is declared, shown as `⚠ tool <name> (<extension>): outside the
portable schema core at <path>: <word>`. Both are in the agent's log as `tool_schema`. The bundle's
test (`tests/smoke/prompt.test.ts`) holds harness's own tools and the bundled packages' to the same.

## Answers and names

What the model reads of a tool follows two rules (AGENTS.md, Architecture, UI and UX):

- **An answer that carries data is YAML by the tool's declared output schema** — the object
  codemode receives (`structuredContent`), written by `toYaml` (`packages/extension/src/core/yaml.ts`):
  block mappings and block lists only, a text (a command's output, a screen, a file's content) one
  field holding it as a block literal, never a value that packs several facts (`failed (exit 1)`
  is `state: failed` and `exit_code: 1`). An empty list or mapping has no block form: `toYaml`
  leaves it out, and an answer with nothing left is a sentence (`yamlOr`: `No tasks in this
  session.`). The one difference from the value scripts get is bash's exact streams: its
  `stdout` and `stderr` are in the structured value only, the model reads its numbered lines. Only a
  refusal, or an answer with no data, is a sentence.
- **Every name the model reads says what it holds in whole words**, snake_case, with its unit
  (`timeout_seconds`, `size_bytes`, `line_count`, `first_line`); a boolean is a statement
  (`alternate_screen_shown`), a count `<what>_count`, a range `first_<what>` and `last_<what>`, a
  value of a closed set words of one kind (`stopped-by-the-operator`); abbreviations only the
  trade's own (`id`, `url`, `path`, `cwd`, `pid`, `stdout`, `stderr`, `exit_code`, `regex`).

They hold for what the model reads only. The protocol's and the code's own fields stay, and the
model gets them through its view (`taskForModel`, `eventForModel`, `packages/protocol/src/tasks.ts`).
pi's tools (`read`, `edit`), magic-context's and MCP servers' keep their projects' names. A call
in a stored session keeps the names it was made with: the rows draw it by the names of then as
well (`timeout_s`, `offset`), and the model sees it as it was; a new call takes only the names of
now. `packages/extension/src/core/tool-names.test.ts` holds every tool of harness's own to the
names, and the tools' tests check their answers against their schemas.

## Draw from the record only

`renderCall` and `renderResult` (and entry and message renderers) run in the client, which may
attach long after the call. Draw from the arguments, the result, its `details` and the entry data;
put what the drawing needs into `details` (the gate's comment travels this way). harness's own
renderers live in `packages/extension/src/presentation/`, without side effects at import.

## Tell the model by an event

What the model must learn while it works or waits — an alert, a CI run's end, a mail — is an event
of the session's journal: `pi.events.emit("harness:event", { source, text, facts?, mode })`, with
`mode` `plan` or `build`: the mode the model handles it in, whatever mode the session is
in (idle, it starts a run of that mode; a run of another mode makes it wait for that run's end).
The journal records it, the model reads it once, the operator sees it in the transcript; a wrong one comes back on
`harness:event-rejected` with its reason ([subagents.md](subagents.md#events)). An extension
sends events only: tasks are the model's.

## Changes go through the gate

A tool that changes files asks `authorize(ctx, { tool, toolCallId, paths, lines })`
(`packages/extension/src/core/authorize.ts`): PLAN refuses changes outside the session
workspace, BUILD asks the operator with a `gate` interaction, madness allows all. `write` and `edit` are gated by the extension itself; `lsp_refactor`
asks once for its whole plan.

## Code intelligence is switched

The `lsp_*` tools (`packages/extension/src/tools/lsp/`: the bundle's language servers behind
`lsp_references`, `lsp_refactor` and the others, the codemode namespace `lsp`) are off by default:
the hub's setting `agents.lsp`, the panel's HUB tab, ADVANCED, `lsp`
([settings.md](../operations/settings.md)). An agent reads it at the start of every run and
activates or removes the tools with `pi.setActiveTools`, so a switch counts from each session's next
run; their rules and the prompt's texts of the language servers come and go with them
([prompt-style.md](prompt-style.md#referenced-texts)). While it is off a script cannot call them
and no language server starts.

## Commands are recorded whole

`bash` keeps pi's name, parameters and rows but runs as command tasks run
(`packages/extension/src/tools/run.ts`: the session's shell with `pipefail`, its own process
group, the session's environment and secrets), recorded (`tools/record.ts`). A command runs as
written; nothing is refused for what it does with its output or its statuses. Its text is parsed by
the bundle's `shfmt` (mvdan/sh: its syntax tree as JSON; its format, and its printing a changed tree
back, are checked when the bundle builds), changed, printed back and run by bash:

- every pipeline is wrapped in `{ P; __h_rec <id> $? ["${PIPESTATUS[@]}"]; }`, which writes its
  commands' statuses to a channel of records and gives back the same `$?`: the command's own logic
  is untouched — in a condition, after `&&`/`||`, in a loop, a function, `$(…)`, `<(…)`, and in the
  literal of `bash -c '…'`/`sh -c '…'` wherever it stands among a command's words
  (`nix develop --command bash -c '…'`);
- before every command after a pipe, GNU `tee` (the bundle's) copies what flows into it to the full
  log; the pipeline's last command, when it prints to the command's own output, prints into the
  view's channel;
- output sent to `/dev/null` goes to the full log instead, out of the view;
- a redirect into a file (`>`, `>>`, `>|`, `&>`, `&>>`, `>& file`, `1>`, `2>`, and `exec >`/`exec 2>`)
  stays as written, so the file gets its bytes, errors and statuses as always; the statement runs
  between `__h_fo` and `__h_fe`, which name the file on the records' channel and wait for harness's
  answer on the acks' channel: harness follows the file before bash opens it, reads what it gets as
  it grows (`tools/file-taps.ts`), and, at its end, reads it to its end before the statement goes
  on (a later `cat f` sees what the log has). Its text goes to the full log, after a line naming it
  (`→ <path>`), out of the view; `exec >` is followed to the command's end. A target that is not
  plain (`$(…)`, `$((…))`) is expanded once, before. Only regular files are followed, never the
  command's own logs.

The channels come to the shell as fds 3…7 and move to 90…94 before the command (the tap through a
pipe: tee opens it by its path, which a socket cannot be on Linux); the last, the acks', is
harness's to write. The verdict is decided from the
records, outside the shell: the command failed when any command in it failed, whatever came after
(`; echo`, `|| true`, `exit 0`, `set +o pipefail`); an answer is no failure — a test (`[`, `[[`,
`test`, `(( ))`), `command -v`, `type`, `read`, `true`/`false`, status 1 of a search or a comparison
(`rg`, `grep`, `diff`, `cmp`, `git --quiet`/`--exit-code`), a filter's status after a pipe, SIGPIPE
ahead of a filter that stopped reading; a compound command decides only what no record from inside
it explains, the shell's exit only what no record explains (`exit 3`, `set -e`). Not recorded, and
their status their own: a script file, another machine (`ssh h '…'`), a session whose shell is not
bash, a text the parser does not take (the shell tells its error) — the answer says so. Outside the
record too: the log files programs write themselves (`--log-file`, `tee f`), and the redirects into
files inside an `sh -c` literal (sh may be dash, without the builtins the files' helpers use) or a
`bash -c` literal given to `xargs` (macOS's `-I` takes an argument of at most 255 bytes, which the
helpers would overflow) — their pipelines' statuses are recorded all the same.

Each call's output goes whole into the session's store of output (`packages/store/src/command-output.ts`:
one SQLite database a session, `~/.harness/log/commands/<session id>.db`, written by the session's
agent alone, in batches, one transaction at a turn of its loop; read read-only by anyone else), line
by line as it comes. A command has an id: a bash call's `b<N>`, numbered in its session (a call the
operator moved to a task is named by both), a task's `t<N>`. Each line has its number (one numbering
a command, across its channels), its time (the time harness received it: a program that buffers its
output shows lines in bursts, and Python is told not to: `PYTHONUNBUFFERED=1`), its channel and its
text: `stdout`, `stderr` (what the command's filters and `/dev/null` took included), `file` (the
text redirected into a file, with its path) and, for a command that filters or hides output,
`shown`, what it showed. A line longer than 64 KB is kept in pieces, the next numbers of its
channel; a line that has not ended is written after a second's quiet. The answer
(`tools/output-view.ts`, `OutputView`) is one object wherever a command is told — a `bash`
answer, a task's end and its event past its expected time (`HarnessEvent.output`; the event's text
is its head line), `output_get`: its id, its state, its exit, the command that failed, its lines on
each channel, then the last 20 lines of what the command showed, at most 4000 characters, each
`<number> <+HH:MM:SS.mmm> <channel> <text>` (a file's channel `file:<path>`; a line too long keeps
its head and its end). The model reads it as YAML; a codemode script gets the same object and,
beside it, what the command showed on `stdout` and `stderr`, exactly as printed, up to 1 MB each:
the one difference between the answer and the value scripts receive (the model's YAML leaves the two
streams out, its lines are in `text`). `output_get` (`tasks/output-get.ts`) reads the rest: a range
of lines by their numbers, the lines a regular expression matches with their surroundings, one
channel, every command of the session, another session's (`<session>/t12`), at most 2000 lines or
50 KB an answer, or the whole selection as plain text into a file of the session workspace's
`output/`; `harness output <ref>` prints a command's output as plain text for a pipeline. The
output read — the answer, the row, a task's view, `output_get` — is what a terminal's lines would
show (`packages/protocol/src/terminal-text.ts`: a carriage return writes the line over, erase in
line erases, tabs become spaces, other escape sequences and control characters show nothing):
drawn raw, a progress line's carriage return would take the cursor out of its place on the screen.
The store keeps the output as it was written. Text is kept whole, with no ceiling; output that is not text never is (`tools/text-guard.ts`),
decided line by line in each stream (stdout, stderr, a file's), never for the rest of the stream: a
character split between two reads is joined; from a NUL or a byte that is not UTF-8 the rest of its
line is binary when it holds a NUL or more than a quarter of the line's bytes are not UTF-8 (a
character left incomplete at the stream's end counted among them), text otherwise, each such byte
replaced with U+FFFD. Binary lines in a row are one run: it closes at the next text line, a quiet
or the stream's end, and the store, the answer and scripts' `stdout`/`stderr` get one
`[binary → <where>: N bytes]` for it (where: `stdout`, `stderr` or the file's path; N the run's
bytes), never the bytes. Bytes redirected into a file stay in that file; bytes printed are kept nowhere.
The operator's row draws the result's details (`DETAIL_TYPES.bash`): the lines the model is shown
and, when the row does not hold all of it, `harness output <session>/b<N>`. These deviate from pi's bash, whose answer is the last 2000 lines or
50 KB of one merged stream.

A command task with a result has `expected_seconds`, how long its work should take: past it, and each time
the time doubles, an event tells its output with how long it has been quiet and how many lines the
last five minutes brought (a task a task that has printed no line since its start is told `it has printed
nothing since it started: neither you nor the operator sees its progress`, its `note`) — a hang and a loop that
prints alike, by the model's own estimate. The agents are told (`shared.yaml`, "Long work:", and
`task_start`'s `command`) that a task's command prints its progress as it goes: a program quiet by
default is started in its form that prints, and no flag that makes a command quieter is added. A
subagent's task has its `expected_seconds` too: its event tells how long it has run, its cost and
its last line, its own tasks being rows of its task ([subagents.md](subagents.md)).

## Secrets of the session

A session's secrets (`packages/extension/src/tools/secrets.ts`) live in its agent's memory: `ask_secret`
and the browser's `secrets.take` put them there, every command gets them as environment variables,
every tool result has them masked. The codemode namespace `harness_secrets`
(`packages/extension/src/tools/secret-tools.ts`) makes them the one place of exchange, for scripts
only (exposed as `harness_settings`' tools are, never declared to the model) and without a skill to
open them: the prompt's Secrets rule says when to use them. Every agent has them, subagents too.

- `secret_get { from, name }` loads a value under `name` and answers the name only. `from` is harness's
  store (`{ secret, var }`, read as `harness secret` reads it: through a child's stdout under
  `cage run -no-mask`), any cage (`{ cage, ref, var }`, its folder, a file's reference or an `@env`),
  a file (`{ file, var? }`, whole or one variable of a `.env`) or a command's stdout (`{ command }`).
  The command runs as bash runs it, its output in the session's store as a bash call's, but it is not
  recorded (a value piped or redirected would be in its output) and its stdout goes into the value
  alone: its output has its stderr, its status and the line `[secret → $NAME: N bytes]`.
- `secret_set { name, to }` saves one: to harness's store (`{ secret, var }`, through
  `SecretsStore.keep`, the boundary of `harness secret set`; `harness:` refused, its programs write
  those) or to a project's cage (`{ cage, ref, var }`, `cage set -stdin`; a file in no env of its
  `cage.yaml` is refused, cage would keep it unencrypted).
- `secret_info { name, … }` tells one thing about a loaded secret, never its value: `sha256`,
  `length`, `matches` (a regular expression), `equals` (another name), or `file` — a 0600 file in
  the session workspace for a tool that takes only a path, removed when the codemode call that made
  it ends.

In PLAN `secret_get` and `secret_set` are refused; `secret_info` works in both modes. A value is
refused when it is empty, shorter than `ask_secret` allows, holds a NUL byte or is longer than
64 KiB (every command's environment carries it).

A secret goes into any tool's argument as `$NAME` (`packages/extension/src/tools/secret-substitution.ts`):
the last of harness's `tool_call` handlers replaces `$NAME` in every string of a call's input, nested
codemode calls included, when the session holds `NAME`; any other `$…` stays as written (`$HOME`,
`$1`, `${NAME}`, a name it does not hold). The gates and their dialogs see `$NAME`, and pi runs the
handlers on a copy of the arguments, so the transcript, the journal and the record of nested calls
keep `$NAME`: only the tool gets the value. Some fields are never substituted: a shell's command
(`bash`'s `command`, `task_start`'s `command.command`, `secret_get`'s `from.command`) expands
`$NAME` from its environment itself; `codemode`'s `code` has its nested calls substituted each on
its own; a browser's `script` names the secrets it fills in (`secrets.fill`); a text for another
session (`task_start`'s `session.prompt`, `task_send`'s `text`) would reach another model, where
this session's masks do not apply.

Every value the session holds is masked in what the agent writes: tool results, the session's
journal (each entry as pi writes it, `packages/agent/src/journal.ts`), commands' output (every
line and terminal's change in the store, the answer's lines: `CommandOutput`'s and `TtyRun`'s
`mask`) and the agent's log. The live output of a running command is masked piece by piece, so a
value cut between two pieces may show there; its lines are masked whole. Masking guards
against an accident, not intent: a transformed value (base64, split) is not recognised.

## The desktop of this machine

A desktop bundle gives the agents its machine's desktop through
[agent-desktop](https://github.com/vercel-labs/agent-desktop): apps' windows as accessibility trees,
clicks, keys, text, screenshots. It is the MCP server `desktop` (`agent-desktop mcp`, in codemode:
`packages/extension/src/deps.ts`) and the tool's own skill `agent-desktop` (the loop), taken from it
at build time; it sends the agent to `agent-desktop skills get platform`, which prints the skill of
the platform the tool runs on.

- It is the bundled tool `agent-desktop` (`nix/package.nix`): `hidden` by default in a desktop
  bundle (the binary on the agents' PATH), `path` also on yours, `none` leaves it out with its
  server and skill (`.override { bundled = { agent-desktop = "none"; }; }`). A server's bundle
  (`desktop = false`, the remote image) never has it.
- macOS: it acts with the permissions of the app that answers for the hub — Accessibility,
  PostEvent (keys and clicks) and Screen Recording (screenshots), given to that app in System
  Settings → Privacy & Security. Its clipboard helper beside it must be a file of one link: a Nix
  store with `auto-optimise-store` hard-links it, and the clipboard commands refuse it.
- Linux: the session's AT-SPI accessibility bus; on Wayland its clipboard needs `wl-copy` and
  `wl-paste`.

## Telegram

The agents reach the operator's own Telegram account through
[telegram-mcp](https://github.com/chigwell/telegram-mcp), in every bundle (`bin.telegram-mcp` of the
manifest, on no PATH): the MCP server `telegram` (`packages/extension/src/deps.ts`), in codemode.

- It is there once the store of secrets holds this machine's session,
  `harness:telegram.<machine>.env` (`harness telegram login`:
  [install](../operations/install.md#telegram)); a session that comes later is taken at the next run.
- The bundle's cage (`bin.cage`) runs it, as `harness secret run --no-mask` runs a command, with
  nothing of harness's waiting between: `cage -wd <the store> run -no-mask harness:telegram-app.env
  harness:telegram.<machine>.env - <telegram-mcp>`. Its own process reads `TELEGRAM_API_ID`,
  `TELEGRAM_API_HASH` and `TELEGRAM_SESSION_STRING`, its output the MCP stream as it is. Not pi's `!command` in its `env`:
  pi runs those in the agent's process and waits for them at every connection, and an agent
  stopped for seconds misses its run's deadlines (magic-context refuses the turn). Its device in Telegram's Settings →
  Devices is `harness (<machine>)`, the same at the login and at every connection; the sessions of
  one machine share its Telegram session (`TELEGRAM_SESSION_LOCK=shared`).
- It writes as the operator, so its tools are closed until his own skill `telegram`
  (`~/.harness/agent/skills/telegram/SKILL.md`: whom to write to, what only to read, what never to
  do) is read whole in the run, and closed again at its end
  ([skills](skills.md)); a subagent never gets them. Opening and closing restart the server's
  process (the same Telegram session).
- `lend: false`: each machine has its own session, and through another hub an agent would pass
  its machine's rules by.

## MCP servers lent to other hubs

A window lends this machine's MCP servers — the bundle's (`bundledMcpServers`,
`packages/extension/src/deps.ts`) and the user's of `~/.harness/agent/mcp.json` — to the other hubs
it reaches, where the sessions get them as `<server>-on-<machine>` (operations/browser.md). A server's
configuration in harness takes one field beyond pi's: `lend: false`, never lent — in
`bundledMcpServers` (`lightpanda`, `playwright`, `chromium-devtools`, `telegram`) or in an `mcp.json` entry
(pi keeps the field unread):

```json
{ "mcpServers": { "mail": { "command": "mail-mcp", "lend": false } } }
```

The server's machine decides: another hub never sees its configuration. A server reached by its URL
is never lent either (another hub reaches it itself), nor one with `enabled: false`. A lent server
runs on its machine's hub (`packages/extension/src/mcp-launch.ts`), its command, arguments and
environment's values read as pi reads them, its folder the home. The panel's LENDING shows every
server, the ones that cannot be lent dim with why.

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
