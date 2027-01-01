# Tasks, events and subagents

There are three roles: the **operator** (the person), an **agent** (a session the operator
started, or one an agent started for the workspace, `subagent: false`, as if the operator had) and
a **subagent** (a session an agent started as its task). A subagent is a session like any — on
the same hub, with the same system prompt, tools, MCP servers and skills as its agent. What tells
them apart is the selector that opens each run: a subagent's says `role="subagent"` with its
name and the session of the agent that started it (`parent-session`, the id `task_send` takes:
`<active-mode mode="build" role="subagent" name="legal-xlsx" parent-session="<the agent's session id>" />`), and the prompt's subagent
rule says what that means: the agent's request stands for the operator's, its final answer is its
report, it starts no subagents of its own. A run another session's message starts or steers says
so by its selector's `from="<name>"` ([below](#sessions-one-kind-of-thing)): that session's request,
never the operator's word.

## Tasks

A session's **tasks** are the work it runs on its own: a **command** (a shell command in its
process group, in the session's shell — the settings' shell and prefix, with `pipefail` —
recorded whole in the session's store of output, its verdict over every command in it,
as bash's is: [tools.md](tools.md#commands-are-recorded-whole)), a
**subagent**'s task, or a **timer** ([below](#timers)). They are numbered in one sequence (`t1`, `t2`, …) and listed together in the
session's items: what lives long first — live subagents, then live background processes (commands
started with `timeout_seconds: null`, glyph `≈`) — then the rest, the newest first within each; a
command by its name (else its command), in the text's color; a subagent's task by `@name`, in the
color of its own mode (PLAN or BUILD, as a session's; its last once it ended); a timer by `⏲`,
the time it ends (local: `09:00` today, `02.01 09:00` another day) and its message, in the text's
color, glyph `≈` while it waits (it lives and holds no work, as a background process); on the right while it runs, how long (a timer's time is in its row: nothing ticks); after, a
command's exit code (the glyph says the rest).

```ts
type Task = {
  id: string;                         // t1, t2, …
  kind: "command" | "subagent" | "timer";
  name?: string;                      // a subagent's: required, ^[a-z][a-z0-9-]{0,19}$
  title: string;
  state: "running" | "waiting" | "done" | "failed" | "stopped";
  startedAt: number; endedAt?: number;
  resultMode: "plan" | "build"; // the mode its end is handled in
  stoppedBy?: "operator" | "model" | "session";
  facts: CommandFacts | SubagentFacts | TimerFacts; // protocol/src/tasks.ts
};

type TimerFacts = { at: number; message: string; lateMs?: number }; // at: when it ends, epoch ms
```

A session records each task at every change of its state (`harness-task` entries, the last one
counts), so its list outlives its agent: a command that ran when its agent ended is `stopped` by
the session's end; a subagent's task nothing waited for outlives the agent (the hub keeps the
subagent), is followed again when the session opens, and reports then if it ended meanwhile.
A subagent's session is marked (`harness-subagent`: its name, the agent's session, its own id; a
copy made by a fork is not marked by it): the history of folders leaves it out.

### Timers

`task_start { timer: { at_time | in_seconds, message } }` starts a task that ends at a time: `at_time` a date and
time of ISO 8601 (without an offset, the hub machine's time zone; one not in the future is refused,
with the hub's time), or `in_seconds` from now; `message`, what the model is to do then. It
takes nothing else (no `timeout_seconds`, `expected_seconds`, `name`). Its end is an event like any task's, in
the mode of the run that started it: `timer: <message>`, its task's `late_minutes` telling how late
when it ended a minute or more after its time. `task_stop` cancels it: its end is recorded and told to nobody
(the call's answer says it), the operator's stop is told as a command's is.

The agent ends its own timers (`packages/extension/src/tasks/timer.ts`): it looks at the wall clock
at least once a minute, never with one timeout for the whole wait — node's timers run on a
monotonic clock that stands still while the machine sleeps; at its start it ends every timer whose
time has passed, late. At each change it tells its hub the session's timers that wait, whole
(`harness_timers`, [hap.md](../protocol/hap.md#timers)); the hub keeps them in
`hub/schedules.json` and, at a timer's time (and at its own start, for what came due while it did
not run), starts the session's agent when none serves it (`packages/hub/src/schedules.ts`); a
session whose file or folder is gone loses its entries. Nothing wakes a sleeping machine: a timer
of a machine that slept ends when it wakes, late.

A session's own timer holds neither its work nor the machine: the agent is settled, the machine
may sleep, the idle agent unloads and `harness hub agents` does not count it working. A
subagent's timer holds its work (its agent waits for its report); a subagent tells its hub none —
its agent follows it, and its due timers end when that agent follows it again. A session given
another session (new, resume, fork) keeps its timers waiting; a reload takes them again.

## Events

What the model is told is an **event** of the session's journal: a task's end, a command's
watched line, a task past its expected time (a command's, a subagent's), an extension's message. Each is recorded (`harness-event`) and reaches the model
exactly once, in its own **mode**: a task's end and its watched lines in the mode of the run that
started the task (never higher; `task_handle_result_in_plan` lowers it to PLAN when the operator
asks so), an extension's event in the mode the extension gave it. The operator sees every
delivered event in the transcript.

| The agent | An event of mode R |
|---|---|
| idle | starts a run of mode R at once |
| in a run of mode R | joins that run |
| in a run of another mode | waits for its end, then starts its own run |
| in the call of a subagent in the foreground (that subagent's end) | told in the call's answer; when that run's mode is lower than R, its end also starts a run of mode R |

Nothing else waits: `task_start` answers at once, and the model ends its turn when its next step
needs a task's result — the end wakes it. A command says what it is: a task with a result has
`timeout_seconds`, after which its process group is stopped (SIGTERM, then SIGKILL; its task's
state says `timed-out`); a background process has `timeout_seconds: null` and runs until it is stopped.

Events wait in order; a run of any mode takes, as it starts, every waiting event of its mode. A run
an event starts opens with its selector naming it: `<active-mode mode="build" result-of="t5" />`,
`<active-mode mode="plan" event-of="quake-alerts" />`, and its mode chip says it (`BUILD · t5`).
Every selector names the machine the operator writes from once it is known (`machine="<user>@<host>"`,
after the role: the session's last, an event's run too; a subagent's, its agent's operator's).
An event the session recorded to be told whose message it does not hold (its agent ended first)
is told when the session opens again.

```ts
type HarnessEvent = {
  id: string; at: number; source: string; text: string;
  facts?: Record<string, string | number | boolean>; task?: Task;
  mode: "plan" | "build"; // the mode it is handled in
  deliver: boolean;                  // false: a wait took it, in a run that grants its mode
};
```

An extension sends events on pi's event bus, never tasks, each in the mode it is to be handled in
— whatever mode the session is in (extensions are the operator's own code):

```ts
pi.events.emit("harness:event", { source: "quake-alerts", text: "M6.1 near Tokyo", facts: { magnitude: 6.1 }, mode: "plan" });
```

`source` (the extension's name), `text` and `mode` (`plan` or `build`) are required,
`task` is not an extension's field. A wrong event is not recorded: its reason comes back on
`harness:event-rejected` (`{ event, reason }`) and goes into the agent's log.

## The model's tools

| Tool | What it does |
|---|---|
| `task_start` | starts a task and answers at once: exactly one of `command: { command, timeout_seconds, expected_seconds, cwd?, name?, watch_regexes?, terminal? }` (`timeout_seconds` and `expected_seconds` numbers, or `null` for a background process), `session: { subagent, name, prompt, cwd, mode, model?, forked_from?, in_foreground?, expected_seconds?, timeout_seconds? }` and `timer: { at_time | in_seconds, message }`; a task's end is handled in the mode of the run that starts it |
| `task_handle_result_in_plan` | a running task's end is handled in PLAN (the operator asked not to act on it) |
| `task_list` | the tasks, the newest first, a row each: `id`, `name`, `state`; `session`: another session's |
| `task_get` | one task whole by its reference, with its events |
| `task_send` | a command's stdin as given; a subagent's next message; any other session's message, by its id; a task in a terminal's `resize`, `text`, `keys` and `mouse`, in that order |
| `task_stop` | stops a command's process group, or a subagent's work: its run and all its tasks |
| `output_get` | a command's output — a bash call's (`b57`), a task's (`t12`), another session's (`<session>/t12`, `t3/t1`) — as its events tell it: its last 50 lines, numbered, stamped and named by their channel; `lines` a range, `grep` the lines that match with `context_line_count`, `grep` without `id` every command of the session, `channel`; at most 2000 lines or 50 KB, `file` the whole selection into a file; a task in a terminal's screen, with `with_styles`, `as_image`, `wait_until_screen_matches`, `wait_until_settled` |
| `event_list` | the journal in order, a row each (`id`, `time`, `source`, `task`): `since` (an event's id or a time), `source`, `task`; `session`: another session's |
| `event_get` | one event whole by its reference |
| `session_list` | the hub's sessions, the newest first, a row each: `id`, `name`, `cwd`, `modified_time`, `agent_working`, `parent_session` (the session that started a subagent's); `cwd`, `grep`, `first_row` (1-based; `next_first_row` continues), `row_limit` |
| `transcript_list` | a session's journal in compact rows `{ entry_number, time, kind, text }` (`kind` user, assistant, call, result, bash, task, event, custom or other); `first_entry_number` (negative: from the end; the last entries when absent), `row_limit`, `grep`, `kinds`; `next_first_entry_number` continues |
| `transcript_get` | one entry of a session's journal whole, by its number (images named by their type and size) |

A list holds rows, its items are got whole by reference: a list that grows with the session never
fills the model's context.

### A task in a terminal

`command.terminal: { columns?, rows? }` runs the command in a pseudo-terminal of its own, 120×40 when no
size is named, with `TERM=xterm-256color` and `COLORTERM=truecolor`: a TUI, a REPL, anything that
draws a screen. It is a command task like any — its `tN`, its timeout, its expected time, its stop,
its end as an event — whose output is a screen instead of lines (`packages/extension/src/tasks/tty.ts`,
on the terminal core `packages/terminal/`). The agent owns its pseudo-terminal, as it owns any
command's process.

- **What the model reads.** `output_get` tells the screen: its size, the cursor (column, row, from
  1), whether the alternate screen is shown, its state, then its rows in a gutter of their numbers
  (`12│…`); `lines` and `grep` read its lines (its history, then its screen, numbered from the
  oldest). `with_styles` adds each row's spans of colour and attribute; `as_image` draws the screen
  into a PNG (the product's rasterizer, `packages/extension/src/raster.ts`, in the bundle's DejaVu
  Sans Mono) and `file` writes its text to a file, both in the session workspace's `output/`, their
  paths in the answer. `wait_until_screen_matches` (a regular expression) answers once the screen
  shows a match or the program exits; `wait_until_settled` once the program has written nothing for
  300 ms after the last input (`SETTLED_MS`, `packages/terminal/src/stream.ts`). The screen is looked
  at once a turn of the loop after it changed. `watch` matches the screen's rows, once each.
- **What the model does.** `task_send` takes `resize: { columns, rows }`, `text` (a line break is
  Enter; bracketed when the program asked for pasted text so), `keys` by harness's names (`enter`,
  `esc`, `pgdn`, `ctrl+c`, `shift+tab`, a character) and one `mouse` action at a `cell` (with its `modifier_keys`), in the
  encoding the program asked for (X10, normal, button or any motion; default, UTF-8, SGR or urxvt
  bytes), in that order. A pointer the program did not ask for is refused, saying why.
- **Its records**, in the session's store of output (`terminal_events`): its size at the start,
  then everything the program wrote and each new size, with their times, the session's secrets
  masked. A task of an agent run before, or another session's, is read from them, replayed.
- **The operator** sees the live screen in the task's view and takes it over
  ([the app](../operations/app.md#a-task-in-a-terminal), the TUI alike).

### Sessions, one kind of thing

`session` starts a session like the agent's, on the same hub; `subagent` says which kind, with no
default, since a mistake either way costs (a tab the operator did not want, or a task nobody
waits for):

- `subagent: true` — a subagent: a task `tN` the agent follows, its end an event (below). It
  names `expected_seconds`, how long its work should take: past it, and each time the time doubles
  (1×, 2×, 4×), an event says it runs longer than expected — how long it has run, its cost, the
  last line of its report (the event's facts), its own tasks being rows of its task
  (`output_get t3/t1` reads one); none while it is in the foreground (the operator watches it),
  again after `/background`. `timeout_seconds` stops its work past it (its state `timed-out`). A
  subagent starts none.
- `subagent: false` — a session of the workspace, as if the operator had opened it, by the
  operations a window uses through the agent's own hub connection: `session_new` in `cwd`, its
  agent (the hub's defaults of new sessions, `model` over them), its name, its first message
  (`prompt`, in `mode`), and its tab at the end of the first block, where "+ new" puts one. It is
  no task: the answer is `{ session }`, no event comes of it; `in_foreground`, `expected_seconds`,
  `timeout_seconds` and `forked_from` are refused. A subagent may start one.

Every session of the hub reads alike, live or stored, this one or another: the tools read the hub's
list (`sessions_list` with `agents_list`), a journal by its entries' numbers (`journal_read`, page by
page) and a command's log by its path; a session's tasks and events are its journal's records. One
grammar of references for every tool: a session by its id, a unique prefix of it of at least eight
characters, or one of the agent's subagents' tasks (`t3`: its session); a task `t3` (own), `t3/t1`
(task `t1` of the subagent of `t3`), `<session>/t1` (any session's); an event the same with `eN`.

`task_send` to a session (by its id) writes a message as from the operator: into a run going on as
steering, else it starts one (a stored session's agent is started first). It is HAP `harness_prompt`
with `from: { session, name }` — the hub drops a `from` a client names and sets its `session` to the
writing agent's own — and the session records it as a `harness-message` custom message marked with
its sender, which every client draws as the operator's message under a muted `from <name>`; the
selector of the run it starts or steers names it (`from="<name>"`), so the model never takes
another session's words for the operator's. The name is a subagent's `@name`, else the session's
name, else its first message's first line, else the start of its id.

The rule of their use is the prompt's: any of this only when the operator asks for it or agrees to
it in the chat; one's own subagents' sessions are one's own to look into when the work needs it.
No gate guards it: the agent can read any file anyway.

Each answers with a typed object (`structuredContent`: what codemode scripts get) and the same
object as YAML. The rules of their use are the prompt's (`tools.task_start.guidelines` in `shared.yaml`): a subagent
only when the operator explicitly asks for one, in the foreground only when the operator asks for
that; its prompt is the whole task, since it sees nothing of the conversation.

A subagent's task names the mode its own work runs in (`mode`), whatever the agent's run is in: an
agent planning with the operator gives the agreed changes to a subagent in BUILD (its changes ask
the operator, signed with its name). It takes the agent's model unless it names its own (`model`:
a reference, [models.md](models.md); a subagent on Claude Code: `claude-code/opus:medium`); its
madness is the agent's. Its `cwd` is named by every task (absolute, or relative to the agent's;
`.` is the agent's). A subagent has one task in a session: a later `task_start` of the same `name`
gives it its next work in the same task (its id, its row in the strip) and the same session, in the
same directory: pi's session is bound to its own, so another directory is refused; the same name
while its work goes on is refused too (write to it with `task_send`). (An earlier harness gave
each work a task of its own: a session's records of them are read as one, the last, the earlier
ids answering as it.) `fork` starts a new
name from an ended subagent's session, in any directory: pi's fork copies the history into a new
session there (its header names the new directory and the source as its parent), the source goes
on unchanged, and the new subagent's first message says whose work it continues and, when it
moved, where it works now.

The task lasts as long as the subagent's work, not its run: a subagent starts its long commands as
tasks and ends its turn, and their ends wake it in the same work. The work is over when the
subagent's state says it is settled (`HarnessState.settled`: no run, no event waiting for one, no
task with a result running or ended and not yet told), its last run has settled, and the subagent
has taken every message its agent gave it (the task's prompt, its `task_send`s: HAP
`harness_taken`) — a run it began by itself before them (the ends of its tasks, when a new agent
of its session starts) ends nothing, the message going into that run or starting the next; its end event
brings the answer the work ended with (`facts.report`), with its model, mode, cost, the files it
changed and its own tasks (`facts.tasks`, drawn under it in the strip as `t7/t1`, their output
opened there). A background process of its own does not hold the work; when its end wakes the
subagent later, the same task works again and its end is told again. `task_stop` stops the work:
its run and every task of it, their ends told to nobody (`stoppedBy: agent`; HAP
`harness_work_stop`).

A stored session always runs in its header's directory: the hub starts its agent there
(`agent_start { sessionFile }` names no directory). A subagent nothing waited for that ended
while nobody followed it reports, when the session opens again, as its last run ended: `done`,
or `failed` with why — stopped before its end (its agent was stopped by a hub's restart or a
close, or the operator interrupted it), failed, or cut short (its agent died: every run that
settles is followed by its `harness-finished` entry, so a message after the last one is a run
that never settled).

## The operator's commands

`/task-list` (every task with its events) and `/event-list` (the journal) print the same objects
whole, grey in the transcript (a `harness-status` entry: never in the model's context).
`/background [t3]` moves the subagent in the foreground into the background: the call ends, the
task goes on, its end is told by its event. Without a task named it also hands over every running
`bash` call as a command task (below).

`bash` is for quick commands: its timeout is required and at most 30 seconds, a longer one is
refused before anything runs (the answer says to start the command with `task_start`), and a
command that reaches it is stopped. Anything longer is a task from its start, with a name the
operator sees. The operator's `/background` moves a running `bash` call to a command task named
"moved from bash" (`tools/builtins.ts`, `Commands.adopt`): its process goes on without a break and
without a timeout (the operator moved it to go on; ctrl+d or `task_stop` stops it), its logs keep
what came before and after, the call's answer names the task and says to end the turn if the next
step needs its result (a script's call gets `{ task, logs }`), and its end is the task's event,
handled in the mode of the run that called it. `/-` stops a subagent in the foreground. The operator's
messages while a subagent is in the foreground go to it, and so do those written in a subagent's
view chosen among the session's items. A command's view has no field: its input is the model's
(`task_send`), never the operator's.

## Foreground

A subagent's task started with `foreground: true` (the operator asked for it) has its transcript
drawn in the session's own, every line marked `▌`; the call waits for its end and shows only the
call, its result opened on demand. Its messages are its child session's own; the session anchors
them (`harness-lane` entries, `protocol/src/lanes.ts`): each message comes after the session's
entry that was last when it came, so the session reads the same live and later: a client composes
the lane from its copy of the child's journal (what is in flight comes as `harness_lane` records).
While it runs,
the session's editor steers it; `/background` moves it out of the foreground. One task at a time
is in the foreground.
