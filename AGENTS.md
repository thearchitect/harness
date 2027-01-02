# harness: rules for agents

Before any work: `git pull` master, then `nix/ci-status.sh` (master's CI, the
last scheduled dependency update, its branch `auto-update`). A red update or a
waiting `auto-update` is the first work, before the work it precedes: no change
lands on dependencies that stopped updating.

Before every commit, with the changes staged (`git add`: the flake builds only
git-tracked files), run the step's minimum and commit only when it passes:

- `tsc -p .` (and `tsc -p packages/app/tsconfig.json` when the app changed);
- `nix/check.sh <the tests the change touches>`: it runs them from the
  checkout in the development shell, which it enters itself: the working
  tree's modules, manifest and web build and the shell's toolchains, never
  those of the environment it is started from (a running harness exports its
  own). The shell is made of Nix's inputs alone, never of the sources (the
  browser extension's aside): kept as a profile in `.harness-dev/`, it is
  built again only when they change and entered without evaluating the
  flake; the web build is `check.sh`'s own, made only for the runs whose
  tests may draw it (every test, `tests/scenarios/`, `tests/smoke/`, the
  gallery). Every set of one check goes in one call, never
  `nix/check.sh A && nix/check.sh B`;
- `nix build` only when the change touches Nix, packaging or a process entry
  (`ENTRIES`; a new extension file must be listed in the extension fileset of
  `nix/package.nix`: the bundle is what users get);
- `harness-test screens --review` when the change touches a UI: its baselines
  are accepted in its own commit.

The golden path and the bundle's smoke tests run in the long run before the
push, which takes every commit of the push together.

The development loop is local; CI is a second check, never the first.

- Before a commit: the step's minimum above — the touched tests only, from
  the checkout.
- Before a push: the long run on this machine, for its own system, and push
  only when it passes:

  ```bash
  nix develop --command nix flake check -L
  ```

  It builds the bundle and runs every test on it and the smoke tests of the
  built bundle; on Linux also the virtual machines' checks (the NixOS module,
  the remote image). The other systems are CI's. A push that waits for CI to
  learn whether the tests pass is not made, and CI is not started by hand
  before a push (no branches or pull requests to see it first): it runs on
  the push itself.
- Except for a small, safe change (no protocol, storage, packaging or Nix
  change), when the operator agrees: then the pre-commit minimum plus
  `golden-path` and `screens` on the bundle.
- A test that fails sometimes is fixed by its cause (an event waited for,
  never a time); repeated local runs under load show it (`nix build --rebuild`
  of the tests, three times) before the push.
- No test waits by time, as a class: no pause, deadline or timeout of its
  own decides a step or a verdict. A test waits for a condition
  (`#testkit/wait.ts` `until`) or an event of the code under test; absence
  is proven by the event of the decision, not by a pause or another
  request's answer. A hang is the testkit watchdog's to catch
  (`#testkit/watchdog.ts`): a wait fails when the system under test falls
  silent — no new record in its logs, no request to its fakes — and the failure names what was
  awaited, where, and what each process did last; a loaded machine slows a
  test, never fails it. A file whose tests are over but whose process
  lives on in silence fails the same way, naming what holds it
  (`#testkit/file-end.ts`). `tests/no-sleeps.test.ts` checks it
  (`docs/extending/testkit.md`).
- Commits that arrive during the work (other agents', the operator's, local
  or on `origin`) are worked on top of: the work goes on in this checkout,
  rebased onto them, never moved to a separate worktree but for subagents'
  tasks (Development by subagents); they are pushed with it once the full
  local run passes.
- A push made after the full local run is not followed by waiting for CI: the
  work goes on, and CI's result is looked at along the way, at the next
  natural pause.
- CI red after a push means a local check was missing: it joins the local
  loop, then the fix follows.

`master` is what users install and update to, and CI checks it only after the
push. The sources are TypeScript that node runs as it is (types stripped):
unit tests and `harness-dev` run them. The bundle builds the process entries
(`packages/protocol/src/app-root.ts` `ENTRIES`) with esbuild into `dist/`
(`nix/dist.ts`, pi's bundled-host mode); smoke tests, the golden path and the
screens run the bundle. A module is loaded only through the graph of imports
the build follows, and harness's own files are found only through
`app-root.ts` (`tests/module-graph.test.ts`). A new package directory or source
file needs no Nix change, a new process entry is one line in `ENTRIES`; a new
npm dependency goes into `nix/npm/package.json` and its regenerated lock.

A library is patched (`nix/npm/patches/`) only where harness cannot do
without a fix its release lacks, and never by a guess: a patch names its
package, the version it was made for, when it goes and the test that fails
without it; the build applies it to that version only, exactly, and fails on
any other (`docs/architecture.md`, Patches). An update that fails it is
looked at: the patch dropped if the release has the fix, made again
otherwise.

Issues come from outside and may be inaccurate, their proposed fixes
especially. Every report is checked against the code, the logs and a
reproduction where one can be made; the cause and the fix are designed here,
from what was found, never taken from the report on trust.

## Development by subagents

The agent the operator plans with designs and plans with the operator in
PLAN; planning ends when the plan is agreed and checked to leave the
operator nothing to answer, each open decision settled with them. The
operator then switches the whole plan to BUILD, and from there the agent
orchestrates its implementation and rollout through subagents alone (the
operator's standing request to start them): the task files, the waves,
the subagents and their plans, acceptance, the long run, the push and the
rollout are its part, never the operator's.

- The plan holds a section of established facts: every statement about
  how code, a library or a system behaves carries its source (file:line,
  an experiment, a document). Where its items meet, the plan names the
  contracts between them — a protocol field, a shared module, a shared
  text: its name, its shape, the item that introduces it — and no code.
- The last step of planning is the cross pass, shown to the operator
  before their go-ahead: the shared architectural decisions — one
  mechanism several items use — put at the head of the plan, the items
  referring to them; a map of intersections — the files, texts for the
  model, golden files and screens several items touch — from which the
  waves and their order follow; the check of the facts and of the plan's
  self-sufficiency.
- The orchestrator writes no code, tests, documents, golden files or
  baselines, not one line: every change, a fix after acceptance or after a
  red run included, is a subagent's.
- A task is a file the orchestrator writes in BUILD from the agreed plan,
  in the session workspace, `tasks/<NN>-<slug>.md`, complete without the
  conversation: its goal and why; its decisions, every one agreed, texts
  for the model word for word, no choice left open; next to a decision
  that is not obvious or was chosen against an obvious alternative, one
  line of why ("because …", "not X, because …"), so that its subagent
  neither simplifies it nor decides small things on the way against its
  spirit — no section of reasons apart; where (files, symbols); what is
  not its; its impact — what depends on what it changes (`rg` over its
  symbols and documents) and whose tests prove it; for every UI decision
  the screen that shows it and how it looks, cell by cell (what text, in
  what colour); the rules beyond this file; its checks, exactly, the
  whole unit tests of every package it touches among them; its one
  commit and message; its report — the commit, what was done for each
  decision, the checks with their logs, what was not verified,
  deviations, questions. The subagent's prompt is the file's path. The
  task file stays the one place of the task's decisions.
- Every task file of the plan is written at the start of BUILD, before
  the first subagent starts; the facts found on the way correct them.
- A task's subagent starts in PLAN, always, in its worktree, and answers
  with its plan: how it implements each decision, the facts it verified,
  what depends on what it changes, its questions. The orchestrator
  reviews that plan as a whole, not only against the task file: against
  the whole plan, the plans of the neighbouring tasks, the operator's
  intent from the planning conversation and the facts of the code —
  conflicts with neighbours, shared decisions missed, what one subagent
  found that bears on other tasks. Answers and corrections go into the
  task file of this task and of every other task they concern; then the
  same subagent (its name) runs in BUILD ("the task file is updated:
  implement it"); then acceptance.
- An accepted plan is kept beside its task file as it is
  (`tasks/<NN>-<slug>.plan.md`): the subagent's output, never edited.
  The subagent's prompt names, after its task file, the task files and
  plan files of the tasks it depends on — their links only, no word on
  how to use them; the task's decisions stay in its task file alone.
- One name ties a task together: its file, its subagent, its branch
  `work/<NN>-<slug>` from the current master, its worktree
  `<session workspace>/worktrees/<NN>-<slug>` (the subagent's cwd).
  Branches stay local. The state is read from the tasks (`task_list`,
  `task_get`) and git, never kept apart.
- Every report of the orchestrator to the operator during the work ends
  with the list of the plan's tasks, one line each in the plan's order,
  its mark on the left: `[ ]` not started; `[✎]` in PLAN; `[▷]` its plan
  accepted, waiting for BUILD (and for the tasks named in brackets after
  it, if any); `[▶]` in BUILD; `[●]` in acceptance, or accepted and waiting
  to be merged; `[✓]` merged, its commit in brackets after it. A line
  holds the task's number in bold and the commit as code, as the
  report's text does (``[✓] **70** … (`3272244e`)``). The steps after the
  tasks follow in the same list (the long run and the gate, the push, the
  rollout's steps); the marks' meanings are not printed with it. A line
  of text stands before the list (`Tasks:` in the report's language): a
  list right after another list, with only a blank line between them, is
  read as one list and drawn with blank lines between its items.
- Tasks run in waves by the plan's dependencies and the files they share:
  at most six subagents at once in PLAN, at most three in BUILD, fewer
  where they meet. Golden files and baselines are made again on the
  branch after a rebase, never merged by hand.
- Texts for the model: a task of code adds only the texts its code refers
  to, word for word from its task file. One task of the last wave reviews
  every new text of the release in every form, writes the texts no code
  refers to (guidelines, sections of the forms, skills) in the style of
  each set, and makes the golden files again, once.
- Implementation runs in madness, which the operator turns on.
- From the switch to BUILD on, the work never relies on the operator:
  nobody asks them anything or waits for them (`ask_user`, a question in a
  reply, a gate), as if they were away. The operator may still write
  during the work; their messages steer it as always.
- What the plan did not foresee is decided on the way, safely and in
  keeping with the plan's intent and the architecture: a small decision
  that keeps its task's intent by the subagent, named in its report among
  the deviations and checked at acceptance; one that would change what the
  task intends by the orchestrator, from the subagent's report with its
  options, written into the task file before the work goes back. Every
  decision made on the way is listed in the final report with its reason.
- A failure is diagnosed by reading: its log and the code of its path
  first, then a hypothesis; a run again tests a hypothesis, never stands
  in for one. A scenario's failure that a unit test can reach on its path
  gets that test where it is reasonable, so it shows in seconds.
- A subagent that ran a check twice without a new hypothesis, or saw it
  hang until the watchdog twice, stops and reports: what it saw, its
  hypotheses, the logs, the options; the orchestrator decides.
- Debugging code (prints, temporary throws) never reaches a commit, and no
  output is hidden in a file outside the task's log.
- Every subagent's task gets expected_seconds by its size. Its report is what the
  orchestrator acts on; its tasks and transcript are looked at only when
  the report leaves a question or the task runs longer than expected —
  then the orchestrator steers it, stops it or lets it go on, never
  waiting blind.
- A subagent runs the checks of what it touched: the tests of its change
  and of its change's users named in its plan, the scenarios and screens
  only where its task reaches them. Acceptance: the report against the
  task file, decision by decision; the diff where each decision lives,
  texts for the model word for word; the logs of the task's checks read,
  run on the commit accepted (its hash in the report and the logs) — only
  what is missing or does not agree is run again; the screens' review
  read. Accepted: merged at once (`git merge --ff-only`; a branch behind
  master is rebased by its subagent, its checks run again only where the
  rebase had conflicts). Not accepted, or found broken later at any step:
  back to the same subagent (its name), each difference named with the
  task's point. Every test of the sources runs once, after the last task
  is merged, before the long run.
- Then the long run before the push, the Linux gate, the push and the
  rollout are the orchestrator's; a red run goes back to the task it
  names.
- After the push and before the rollout, the orchestrator looks back over
  the whole run of the plan and writes its retrospective, a report of its
  own in the session workspace: its own work, the subagents', harness's as
  the tool they worked in, and how each used the others — every finding a
  fact with its source (a transcript, a task, a commit, a log line), its
  cause, and a proposal for harness, for this file or for the texts for
  the model. It changes nothing itself: what is taken up is agreed with
  the operator as a plan of its own.
- With the push, every file the plan made — its plans and task files —
  goes into one new secret gist (`gh gist create`, gh's current login);
  its link goes into the final report only, never into the repository.
- No subagent of its own reviews the work, and a task file has no
  template beyond the parts above: review and acceptance are the
  orchestrator's.
- Subagents run on the orchestrator's model unless the operator named
  another while planning.

## Invariants

- There are clients and hubs, nothing else. A hub is single-user: it runs as
  its user and keeps its state in the user's home (`~/.harness`). A user has
  exactly one hub per machine, run as a user service or held inside the first
  harness window on that machine (the same code as a library). On a machine of
  several users (the Fly image) a stateless router (`harness hub router`) is
  the one address: it passes each connection to its user's hub by the route
  its credential starts with (`<route>.…`) and decides nothing else. The one
  exception: the machine's browser runs beside its hub (Chrome under its
  holder, `nix/browser-holder.c`, with the browser's own proxy) and outlives
  it; it runs no session, and the hub connects to it while it runs.
- A hub executes every session itself: agents are its child processes, on its
  machine. There are no executors elsewhere, ever. Work on another machine goes
  through that machine's hub.
- Clients reach a hub by its unix socket (`~/.harness/run/hub.sock`: the
  filesystem's permissions are the authentication), over SSH (`ssh user@host
  harness hub attach`, which only connects to a running hub and never starts
  one), or over HTTP behind a TLS proxy (Fly, `tailscale serve`, Caddy) when
  the hub enables network access: a device pairs once by a one-time link
  (`https://<hub>/#pair=<code>`) and keeps its token (a browser as an HttpOnly
  cookie); the hub keeps only its hash and never terminates TLS itself. One
  protocol (JSON records) over all three. A client may be connected to several
  hubs.
- The hub keeps sessions, agents, the workspace (tabs, their order, drafts and
  attachments), the defaults of new sessions, its agents' and its own
  settings, devices, logs. A client keeps everything of the interface — theme,
  rendering, fonts, keys, its window's view (scroll, expanded output, the item
  shown, the active tab, the chosen hub) — and its hubs with their
  credentials, in one store whatever hubs it opens: the TUI in
  `~/.harness/client/`, the phone app in its own files, the web client at the
  hub that served it, per device.
- A session is empty while its state equals its initial state (no entries,
  empty draft, no attachments, no name, initial model and modes, its place at
  the end of the first block); what decides
  is the comparison, not the history of actions. An empty session belongs to
  its window alone and leaves nothing behind; a changed one joins the workspace
  with its draft.
- A window shows either a session (its transcript and editor, or the output of
  one of its tasks) or the choice of a new session's folder; nothing in
  between.
- Every persistent document harness owns has a kind and a format version,
  declared in one place (`packages/protocol/src/documents/`) with its schema
  and the migrations from every format harness ever released. A document is
  read through its declaration: an earlier format is migrated on read, a newer
  one is read-only to this version, one that does not decode is set aside
  (`<name>.corrupt-<time>`), its last good copy (`<name>.bak`) restored or its
  initial state taken, and the operator told — never silently reset. Writes go
  through `packages/store` only: atomic and durable (temporary file, fsync,
  rename, fsync of the directory). Files shared through git or written by a
  system are migrated in memory only. Formats of others are theirs: pi's files
  are written through the storage harness supplies to pi; other programs'
  stores are not touched.
- Every persistent part harness owns has its one way to change, declared in
  code: documents by their format version and migrations on read; harness's
  journal entries by their `v`, migrated on read; the layout of each store
  (hub, client, web, app) by its numbered steps
  (`packages/protocol/src/layouts/`), applied forward once when the store
  opens, its number kept in the store, a store of a newer layout refused;
  derived databases rebuilt; caches removed; logs kept their period. A
  one-time move or removal of a store's files outside a layout step does not
  exist. Other programs' files (pi's, magic-context's database, cage's, the
  system's keychains) are theirs to change.
- A database harness derives (the hub's index of journals, a client's copies
  of sessions) is no document: it is rebuilt from its sources whenever its
  schema is older or it is broken, and that is logged; a newer one is left to
  the version that made it; only what cannot be rebuilt is a document.
- Every project is trusted: harness has no project trust — no question, no
  store of decisions, no resource of a project skipped.
- Windows: through WSL2 only, best effort. harness on Windows is the Linux
  bundle in WSL2; there is no native Windows build. Windows never shapes the
  architecture: no code path, abstraction, protocol, document format or test
  exists for its sake, except the installer's: on WSL, `install.sh` places a
  desktop shortcut that opens harness in the bundle's kitty through WSLg, and
  nothing else in harness knows Windows. What pi already does for WSL (links
  and the clipboard through Windows) is used as it is; what WSL2 lacks is
  listed in `docs/operations/windows.md`, never worked around. Windows
  Terminal is not a target environment of the input policy. The WSL2 workflow
  runs only by hand, when the operator asks: it is not part of the checks
  before a push, and a red run never blocks one.
- Input follows one policy (`packages/client/src/input/`): exactly one mode
  owns the keyboard — chat, dialog, panel or capture. Global actions are
  Ctrl+key and Alt+key alike, always both, never other duplicates but the
  keys the operator adds (`/cfg:keys`), each taken with Ctrl and with Alt
  alike (a key read at a place guessed where the terminal does not report it
  is no duplicate: `docs/operations/keys.md`), and act in
  every mode but capture; capture (terminal, prompt editor, an extension's
  component) takes all input but its own exit. Unmodified keys belong to the
  mode; Esc goes back one level. Field editing uses no letter chords. A key
  is the character it types, or its place where that names no key; it
  works the same on macOS and Linux, in any keyboard layout, and is as
  comfortable on a Mac's keyboard as on a TKL keyboard attached to a Mac;
  hints and the help show ctrl+… alone, every key in lowercase (`ctrl+shift+↓`, `esc`,
  `pgup`), and say once that alt works as ctrl.
  A key one of the target environments (kitty, the bundle's terminal on
  macOS; Ghostty and zellij on macOS and Linux; a browser, the app) does not
  deliver is replaced, not documented as an exception.
- The editor zone has two forms: a completion above the editor (top rule only)
  and a dialog in the editor's place (top and bottom rules), both in the
  theme's `border` color.
- Logs are full and structured (JSONL with ids that follow a request from
  client to hub to agent), on the hub and on clients, kept `log.retentionDays`
  (3 by default); secrets' values are always masked.
- Every log harness writes has an owner that removes it and a period it is
  kept: the hub's and clients' JSONL logs and the agents' and services' own
  files after `log.retentionDays`, the logs of agents' commands and tasks
  after `commands.logRetentionDays`. A log nobody removes does not exist.
- State that crosses processes has one owner and is replicated by sequence:
  every record of an owner's stream is numbered, but for its whole values (a
  state, a summary), each carrying its revision, the newer one replacing the
  older; a snapshot names the last record and the last revision it holds, a
  copy is kept only through `Replica` (subscribed before its snapshot, the
  records after it applied once, a value older than the one held skipped, a
  gap loads again); an end is told after the last record; a channel is closed
  by a request, the other side writing its last records first. No writer
  holds more than its reader takes: a whole value waits as its latest only,
  the records that must arrive up to one ceiling, past which the connection
  ends with its reason (`docs/architecture.md`).

## Architecture, UI and UX

- A view writes nothing: drawing never changes the model or writes to a hub.
  A write comes from the operator's action or the model's own reaction to its
  state, through its document's synchronisation only — one write in flight,
  a change of nothing never sent, commands defined on any state rather than
  snapshots under a revision; a window draws its model's changes once per
  turn (`docs/architecture.md`, Consistency between processes).
- One model, every client: the Workbench and the agent models decide; the TUI
  and the app only draw them, with the same keys, rows and words.
- What the operator sees in a session's transcript, the model sees in its
  context: each entry of the journal is shown to the model as it is, as a
  session event, or not at all when it is the interface's alone — one
  projection, in one place.
- What goes where — a session, a window or a log — is decided by one
  question each:
  - **The session** (its journal: the operator sees it in the transcript,
    the model gets it as it is or as a session event) holds the work —
    messages, tool calls and their results, tasks' ends, other sessions'
    messages — and everything that happens in the agent's control flow:
    - a run started, and by what: the operator, a task's end, an
      extension's event, another session;
    - a run refused, and why: harness's own instructions missing;
    - the mode, the model or its thinking level changed;
    - an answer cut off, and why: stopped by the operator, the provider's
      error, the connection lost, the agent stopped;
    - an attempt retried after an error, when it had content (an empty one
      reaches nobody);
    - a tool call stopped by the operator or by the agent's end, with what
      it had given;
    - the agent stopped, crashed or started again, and why;
    - what the runs work with changed: an instruction file, a tool or a
      server not loaded, or loaded again — told once, when it changes.
  - **The window** (the client alone, never journaled) holds the client's
    own state: the hub unreachable or reconnecting, the clipboard, a key,
    the theme, a download's progress.
  - **The logs** (the hub's and the agent's JSONL) hold how it runs
    inside: requests and their times, stalls, the protocol's details, stack
    traces, updates, lending, other sessions' problems — and every record
    of the session and the window as well.
- A run is refused when harness's own instructions (the preamble and the
  instruction set's sections) are not the system prompt it would start
  with: the model is not called, and the session tells why. An outside
  instruction file that did not load never refuses a run: the session
  tells it, and the work goes on.
- pi is the library: its runtime, sessions, models, extension API, package
  manager and TUI components are used where they fit, as they are; harness is
  not pi — its own names (the library's `piConfig`), directories, settings,
  keys and documents, no project trust; no pi CLI for the user (no passthrough
  commands, no `pi` on PATH) — the library's own CLI script runs only as a
  child of its extensions (magic-context's historian, recomp), found
  through the library's package, never through PATH. A deviation from the
  library's semantics is written down in the plan's deviations.
- Every interaction a tool of the model opens (a gate, a question, a secret)
  lets the operator answer it or decline it, each with a comment of their
  own, or stop the run; the model gets the answer and the comment. Each kind
  is its own dialog: the same words and keys, not the same code.
- Every action works by keyboard; navigation (sessions, tabs, tasks and
  subagents, lists, scrolling, links) also by click and hover; key releases
  never act. The lane's separators are the one exception: they are named, and
  their names cleared, by a click alone.
- Keys: ↑↓ move between rows and leave a field, ← goes back outside a field,
  Enter applies, Esc closes or cancels; typing goes to the step's field at once.
- One single-line input (LineField): a cursor that moves with the arrows, the
  terminal's own cursor as in the chat's editor, a column kept for it at the
  end, no padding.
- Text the operator copies (links, codes, output) has no padding; links are
  clickable and have open and copy actions.
- Text the UI shows marks something cut or still going with three dots,
  `...`; the one-character ellipsis `…` is only for a name cut to fit in a
  row of the left lane or of the panel.
- Things happen where the operator is: links open on the client's machine; a
  browser's callback reaches a remote node through the client.
- Sessions live on disk: the hub indexes their journals, each client keeps
  whole copies in its own database, ready ahead of use, so opening one is
  instant; memory holds a window around what is shown, drawn by visible rows,
  cached per width — cost grows neither with a session nor with their number.
- Sessions and the workspace are the hub's; the interface (settings, keys, a
  window's view) is the client's and survives restarts;
  concurrent writers merge by revision or lock — consistency is predictable.
- Every user-facing behavior has a scenario on the built bundle; prompts and
  tools have golden files.
- Every text for the model (the system prompt, a tool's description, answer
  or refusal, a skill) lives in the instruction sets
  (`packages/extension/src/instructions/`), never in code — but for answers
  and refusals: a tool and its schemas are declared without their texts and
  registered through `registerOwnTool`. A bundled tool of another project
  brings its own skill where it suits harness (cage's, agent-desktop's): taken
  from the tool at build time as it is, its name checked by the build, since
  it describes the tool exactly as its version works; harness's own texts
  stay in the instruction sets.
- A tool of the agent's own work in harness — files and commands, tasks,
  sessions, transcripts and events, the operator's dialogs, the context — is
  declared to the model; an outside system or capability (an MCP server, a
  browser, the desktop, Telegram), a tool a skill opens, and a tool whose
  values pass between the calls of a script without reaching the context live
  in codemode. The declared list never changes during a run.
- A schema harness sends to a model — a tool's parameters, whoever declares
  the tool — is in the portable core of JSON Schema 2020-12: `type`,
  `properties`, `required`, `additionalProperties`, `items` (one schema),
  `enum`, `const`, `anyOf`, `description`, `title`, `default`, `minimum`,
  `maximum`, `minLength`, `maxLength`, `pattern`, `minItems`, `maxItems`. A
  tuple is an array with `minItems` and `maxItems`, never `Type.Tuple`
  (TypeBox writes it in draft-07's form, which a 2020-12 model API refuses,
  and the whole request with it). The bundle's test checks every declared
  schema against the 2020-12 meta-schema and the core; an agent declares no
  tool whose schema is invalid, and tells the operator of it and of one
  outside the core in the session's resources.
- A tool's answer that carries data is its fields in YAML, by the tool's
  declared output schema — the object codemode receives, but for the exact
  streams a script gets beside it (bash's `stdout` and `stderr`). Every
  field is a named word on a line of its own: block mappings and block
  lists only, never flow collections (`{…}`, `[…]`), never a value that
  packs several facts into one string (`failed (exit 1)` is `state: failed`
  and `exit_code: 1`). A text — a command's output, a screen, a file's
  content — is one field holding it as a block literal, never a list of
  objects per line. Only a refusal, or an answer with no data, is a
  sentence.
- Every name the model reads — a tool's argument, a field of its answer or
  of an event, a value of a closed set — says what it holds in whole
  words, snake_case, with its unit when it has one (`timeout_seconds`,
  `size_bytes`, `line_count`, `first_line`). One concept has one name
  everywhere, in arguments and answers alike. A boolean reads as a
  statement (`alternate_screen_shown`). A count is `<what>_count`, a range
  is `first_<what>` and `last_<what>`. A value of a closed set is a word or
  words of the same kind (`stopped-by-the-operator`). Abbreviations stand
  only where they are the trade's own words a model knows by themselves:
  `id`, `url`, `path`, `cwd`, `pid`, `stdout`, `stderr`, `exit_code`,
  `regex`.

  They hold for what the model reads only: the protocol's and the code's
  own fields stay, and the model gets them through its own view (as
  `taskForModel`, `packages/protocol/src/tasks.ts`). pi's tools (`read`
  with `offset`/`limit`, `edit` with `oldText`), magic-context's (`drop`,
  `tag`) and MCP servers' are their projects' and keep their names.
  `docs/extending/tools.md` describes both for authors of tools.
- There are several current instruction sets: `current-fable` (the default),
  `current-points` and `current-prose`. They are one set of meanings, and a
  session takes the one its configuration names, `current-fable` unless set.
  They differ only in their instructions — the preamble and the prompt's
  sections but `ground_rules` — each told in its own style
  (`instructions-current-<form>.yaml`); everything else is one text for all,
  in `shared.yaml`, written in `current-points`' style. Every change of an
  instruction is made in every form, in the same commit.
- A text is written in the style of the file it goes into: its existing
  texts are the reference. The new text takes their words, the shape of
  their sentences and of their rules, the way they tell a condition, an
  exception, a limit and a reason, so that it cannot be told from the texts
  around it. Never one form's wording carried into another, never a style of
  one's own. A form changes how a rule is told, never what it says: every
  condition, limit, exception, example and name of the rule stays.
  `docs/extending/prompt-style.md` names the styles and what all of them
  keep; where it and the texts seem to differ, the texts win and the guide
  is corrected.
- The tests prove the forms complete and alike: the same texts, the values
  filled in, the tools named.

## Testing the product

- Tests run the product, not a copy of it. A client's window is put together
  once (`packages/cli/src/window.ts`) for `harness` and the tests' drivers
  alike; a driver may give only the effects outside the window (terminal,
  clipboard, browser, where views are kept).
- The golden path (`tests/smoke/golden-path.test.ts`) runs the bundle's real
  `bin/harness` in a pseudo-terminal and the web app its hub serves, in the
  long run before a push; by hand when needed earlier
  (`HARNESS_BUNDLE=$(nix build --print-out-paths) nix/check.sh
  tests/smoke/golden-path.test.ts`).
- How the product looks is tested: `tests/smoke/screens.test.ts` compares the
  TUI's and the web's screens with their reviewed baselines — text, the same
  on every machine: the TUI's cell grid, a page's accessibility snapshot, text
  styles and regions — and checks the rules of layout. A change to a UI is
  reviewed by the agent itself: `harness-test screens --review` draws the
  screens of the base and of the working tree on this machine; every changed
  screen is looked at (its crops, its diff, its snapshot's diff) and what
  changed, and whether it is what was intended, is reported; an unintended
  change is fixed, never accepted. Baselines are accepted
  (`HARNESS_UPDATE_SCREENS=1`) only after, in the change's own commit.
- Checks by hand go through the instrumentation: `harness-test up --product
  [--web] [--kitty]`, `harness-test up <scenario>`, their `do`, `state`,
  `shot`, `logs`. No tmux, `script` or ad-hoc runs: what the instrumentation
  lacks is added to it, and the check stays a test.
