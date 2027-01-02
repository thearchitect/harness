# Architecture

## Processes

- **Agent** (`harness-agent`, `packages/agent`): one pi session with the harness extension, run
  through pi's SDK. It speaks HAP ([protocol/hap.md](protocol/hap.md)) on file descriptor 3 to
  its hub, its log records too; its stderr goes to `~/.harness/log/agents/<id>.stderr` (its hub
  removes it in time: [operations/data.md](operations/data.md#logs)).
- **Hub** (`harness hub`, `packages/hub`): one OS user's harness on one machine — it starts the
  user's agents, keeps one agent per session (`~/.harness/run/locks/`), unloads idle ones, keeps an
  index of the sessions' journals (`~/.harness/hub/index.db`: each entry's place, never its text), the
  workspace, its own settings, paired devices and the stores of the web clients it serves, and serves clients on a unix socket
  (`~/.harness/run/hub.sock`), in-process, or over the network for paired devices. A
  user has one hub per machine: a service, or held inside the first window — in a thread of its own
  (`packages/hub/src/hub-worker.ts`), so its work never shares the window's thread; the window
  reaches it by the socket like any other (a failure of that thread ends the holder's process, its
  agents with it, and the other windows elect a new holder). It runs as whoever
  started it; there is no uid switching. On a machine of several users (the Fly image) each
  user's hub sits behind the machine's router (`harness hub router`, `packages/hub/src/router.ts`):
  one address, each connection passed to its hub by its credential's route, no state of its own.
- **Browser host** (`packages/extension/src/browser/host.ts`, its process `host-main.ts`): a child of the hub, one per
  machine, started at the first use of a browser (at once when the machine's browser runs) and
  stopped with the hub. It keeps the machine's
  browser the operator works in (one profile, `~/.harness/browser/profile`) and the sessions' own
  profiles; the hub speaks to it on file descriptor 3 (`packages/hub/src/browsers.ts`: requests,
  its log's records — source `browser`), clients and the `browser` MCP server
  through the hub (`browser_*`) ([operations/browser.md](operations/browser.md)). How each kind of
  profile runs is one table (`browser/profile-policy.ts`): its flags, a new profile's settings,
  which tabs Patchright is attached to. harness runs Chrome itself (`browser/chrome.ts`) — on the
  protocol's pipe, no debugging port; on macOS spawned so that Chrome answers to the privacy checks
  (camera, microphone) itself, not the app that started harness. The machine's browser outlives
  its hub (the one exception to "clients and hubs"): its holder (`nix/browser-holder.c`,
  `browser/holder.ts`) runs Chrome in a session of processes of its own (on Linux a service of the
  user's), keeps its pipe and passes it to one client — the host — through a unix socket, whole
  messages only; the host works in a browser session of its own (`Target.attachToBrowserTarget`),
  so what a host that crashed left is detached whole by the next. A hub stopped, restarted or
  updated lets go of the browser (the models' tabs closed) and the next takes it as it finds it; the
  browser ended, its holder ends. A session's own browser is the host's child on its own pipe: its
  end is its process's exit, not its pipe's (a helper of Chrome may keep the pipe). Patchright reaches it through a relay (`browser/relay.ts`, a unix
  socket of the user's) with `connectOverCDP({ noDefaults: true })`, for as long as the browser is
  open. For the operator's browsers the relay shows Patchright only the tabs a model works in — its
  own, their popups, an operator's tab for the call that names it — and answers Patchright's
  auto-attaching itself, as Playwright's own relay of its extension does: a tab no model works in has
  no debugger, so Chrome discards and throttles it as any (Memory Saver), and a dialog in it (which
  blocks a page Patchright would attach to) stands in no model's way. The host keeps the tabs itself
  (discovery on the browser's session) and asks a tab's visibility on a session of its own; a
  model's tab is a background tab of the operator's front window. Each browser takes its calls one
  at a time, apart from the others; a call ends within its limit (a script that does not end is left
  to its page). A
  deviation from Playwright: harness launches the browser, with its own flags, and attaches
  Patchright to chosen tabs.
- **Clients**: the TUI (`harness`, `packages/tui`), the app, test drivers. A client reaches its
  machine's hub (the running one, or one it runs inside itself) and any number of other
  machines' hubs at once.
- **Update** (`harness update`, `packages/cli/src/update/`): harness updated in the configuration
  that installs it, by the recipe its package declares (bump, build, switch; a rollback), with no
  hub or window — one at a time, its state a document of its own (`~/.harness/update/state.json`)
  that only it writes. The hub starts it as its children apart from itself and follows that
  document for its clients (`packages/hub/src/updates.ts`); a switch stops the hub's agents first
  and runs in the asking window's terminal where it can ([operations/install.md](operations/install.md#updating-harness)).

### Who answers to macOS's privacy checks

macOS grants a permission (full disk access, accessibility, screen capture, the camera…) to the app
whose executable started a process tree — its responsible process — and binds the grant to that
app's designated requirement. harness's is `~/Applications/Harness.app`, the copy `harness __apps`
and the hub place and sign with harness's own certificate (`packages/hub/src/macos-signing.ts`,
`apps.ts`): its requirement (its identifier and that certificate) stays the same across updates, so
a grant outlives them. Its main executable, `Harness Launcher` (`nix/macos-app/harness.m`), is the
responsible process in both ways the hub runs (a name no command of the bundle has in any letter
case: kitty puts the executable's directory first on its windows' PATH, so the window's `harness`
is the profile's):

- **a window**: the Dock, Spotlight, `open` and `harness-open` start `Harness Launcher`, which `exec`s the
  `kitty` beside it (a copy inside the signed bundle): the window, the hub held inside it, its
  agents and every program they run answer to Harness;
- **a service** (`harness hub service install`, a LaunchAgent): launchd runs `Harness Launcher
  --launch <the profile's harness> hub`, which runs `harness hub` through the user's login shell (the
  shell `exec`s it; the hub waits while a window holds it); `Harness Launcher` stays the hub's parent, so the
  hub, its agents and their programs answer to Harness too
  ([operations/install.md](operations/install.md#the-hub-as-a-service-on-macos)).

The browser's Chrome is spawned answering for itself (above): its permissions are the browser's.
A process started from a copy that was replaced since loses its permissions: the windows and the
service started from the earlier copy have none until they are started again (`harness __apps` says
so when it replaces the copy).

The permissions themselves are told and asked for by `Harness Launcher --permissions`
(`nix/macos-app/permissions.m`): it starts itself again with its responsibility disclaimed
(`responsibility_spawnattrs_setdisclaim`, as launchd starts an app), so that it answers for itself
— for Harness.app — whoever started it: a terminal under another app, a hub not yet started by
Harness. The hub runs it (`packages/hub/src/macos-permissions.ts`) at its start, on
`permissions_check` and after each `permissions_request`, and tells the states in its status; which
permissions there are, their order and whether one is asked by macOS's question or in System
Settings are `packages/protocol/src/permissions.ts`'s. A test stand gives the states in a file
(`HARNESS_PERMISSIONS`) instead, on every system alike.

### MCP servers across machines

A hub's sessions can use an MCP server of another machine — the operator's browser for a session on
a server — through a client connected to both: the window lends its home hub's servers (the bundle's
and the user's `mcp.json`'s, as that hub lists them: `HubStatus.mcpServers`) to every other hub it
reaches but those the operator withheld from it (`mcp.withheldFrom`) or that its machine never lends
(`lend: false`, a server reached by its URL, one turned off there) (`mcp_offer`). The hub keeps what
is lent by each window's connection: a machine lends what any of its windows lends, a second window
takes nothing from the first, and a channel goes through any window of the machine that lends the
server (the server runs on the machine's hub; a window only relays). The hub tells its agents
(`harness_offers`), whose extension registers each as `<server>-on-<machine>` (`<machine>`: the home
hub's `<user>@<short host>`, `packages/protocol/src/machine.ts`), run by the bridge
(`harness mcp bridge`, `packages/cli/src/mcp-bridge.ts`). The bridge opens a channel at its hub
(`channel_open`); the hub asks the lending client (`chan_open`), which opens one at its home hub,
where the server runs for the caller (`HARNESS_CALLER`); the server's JSON-RPC passes through, not
read (`chan`), and a side that ends ends the other (`chan_end`). This is the one place a hub asks a
client for something: a deviation from "a client asks, a hub answers" that only the operator's
allowance opens, and only while a window of the machine is there — a window that closes ends the
calls it carried with why (another window to call through again, or the machine gone) before the
agents are told; with the machine's last window its servers leave the sessions (only codemode's
section changes: the declared tools and the prompt's start stay), a call in flight getting its
reason first (the extension takes a server away once the tool calls running end); the bridge opens a
channel again at the next call (giving the new server the client's `initialize` first).

The agent knows the machine the operator writes from: the hub sets `machine` on each operator's
message (`harness_prompt`) to its connection's machine, and the agent's selector of each run names
it (`<active-mode mode="build" machine="<user>@<host>" />`; a run an event starts, the session's last
known machine, kept in its mode entries; a subagent's, its agent's operator's). Only the latest
selector harness puts counts, so the machine cannot be given by anything else. The prompt's
`{{HUB_MACHINE}}` is the hub's own machine (`HARNESS_MACHINE`).

### Sign-ins through the client

Things happen where the operator is: a sign-in's link opens in the browser of the window's
machine, and the browser's way back to the sign-in's loopback listener reaches a hub on another
machine through the window. The window's model (`client/src/workbench/callback-relays.ts`) keeps
the ways back of the links it opened for a session of another machine's hub; the TUI listens on
each port (`tui/src/callback-listener.ts`) and passes each request on (`callback_relay`); the hub
makes it at its machine's loopback (`hub/src/callback-relay.ts`). One mechanism for any sign-in
— a provider's login, an MCP server's, an extension's — since it works on the browser's request,
not on the sign-in.

## pi as the library

What harness takes from pi as it is: an agent's runtime (`AgentSession`, its turns, retries,
queues), sessions and their files (`SessionManager`), providers and models (pi-ai),
logins, the extension API and the loader of extensions, skills, prompts and themes, the built-in
tools, codemode and MCP, the package manager (`/packages`), and in the TUI pi-tui's components
and pi's renderers. The library is named harness by its `piConfig` (written by the build): its
directory is `~/.harness/agent` (`HARNESS_CODING_AGENT_DIR`), a project's is `.harness/`.

How it is loaded: one graph of modules per process. In the sources harness imports pi as any
library; the bundle builds each process entry (`packages/protocol/src/app-root.ts` `ENTRIES`) with
pi inside it in pi's bundled-host mode (`PI_BUNDLED_NODE`, `nix/dist.ts`): the extensions pi loads
get the process's pi, pi-ai and typebox (pi's virtual modules), pi's codemode runs the worker built
beside the entries, pi-ai's Bedrock and login flows load as chunks of their own
(`registerLazyBedrockProvider`, `registerLazyOAuthFlows`). pi-tui stays in node_modules: packages
import it by their own native imports too, and the window draws with that one instance. pi's
internal modules harness uses (its theme instance, controller, keybindings) are imported by their
files' paths; pi-ask-user, whose tool definition harness takes, is compiled to JS when the
bundle's packages are installed.

How the hub learns of a session's writes: the agent wraps two of pi's methods on the session's
`SessionManager` instance, `_persist` (an entry appended) and `_rewriteFile` (a rewrite), calling
the original first and telling its hub the file's size after it (`harness_journal`,
`packages/agent/src/journal.ts`); pi writes as it always does.

What is harness's own: the hub and its protocol, the clients and their interface (keys, settings,
the window), the workspace, the documents. No pi CLI runs, and there is no project trust: every
project is trusted.

A deviation from pi's semantics: the agents' network. pi's `httpProxy` setting and its
`configureHttpDispatcher` are not used: every connection of an agent but loopback's goes through
its hub's gateway (`proxy/src/gateway.ts`, `extension/src/core/provider-gate.ts`), which
dials straight or through the proxy the hub is set to ([proxy](operations/proxy.md)) — a mode of
the hub, the same for every agent and changed without restarting one. The environment of the agent
names the gateway as the proxy, so the stdio MCP servers pi starts are given the system's own instead.

A deviation from pi's semantics: the context is magic-context's alone. pi's compaction (automatic
or `/compact`) and its summary of a branch left behind (`/tree`) never run — harness cancels them
whatever magic-context's settings, its RPC `compact` and `set_auto_compaction` fail, and its
session state has no auto-compaction to show or switch. magic-context's compaction-off mode
(`compaction.enabled: false`) is not supported: a session starts with an error saying so.
harness's magic-context is live compaction alone, in its own `~/.harness/magic-context`: no memory,
dreamer, smart notes or embeddings, forced off at each agent's start
([settings](operations/settings.md#magic-contexts-settings)).

A deviation from pi-tui's semantics: how a key is read ([keys](operations/keys.md#in-any-layout)).
pi-tui names a key by the character it types and by its place (the kitty protocol's base layout
key) only where that character is not ASCII; harness takes its place also for punctuation at
another punctuation's place (Russian – PC's `.` at `/`), guesses the place where the terminal
tells none (a script's standard layout, generated from xkeyboard-config; `/` and `\` for a non-US
layout's punctuation), and in a browser reads a Mac Option chord by the layout seen typing
(`packages/client/src/input/keys.ts`, `packages/tui/src/key-read.ts`). pi-tui's components keep
its own reading.

A deviation from pi-tui's semantics: how the transcript's images are drawn in kitty and Ghostty.
pi-tui's Image places an image by its first line, and the terminal draws it downward from there:
scrolled out through its top, its rows in sight are empty unless the layout places it again, cut.
The transcript draws it instead as its rows of the protocol's Unicode placeholders
(`packages/tui/src/kitty-placeholders.ts`): text the layout scrolls and clips as any text, the data
sent once without a placement and a virtual placement its cells show, when they come in sight. An
image's data is held while a block of the transcript's window draws it, and let go with the last
one, deleted from the terminal too. A terminal of the kitty protocol without placeholders (WezTerm,
Warp) keeps pi-tui's placement.

A deviation from pi's semantics: who draws a tool result's images in kitty and Ghostty. pi's tool
row draws them with pi-tui's Image, which transcodes every image but PNG (kitty's only format) on the
thread that draws, at every new Image: up to seconds a screenshot. The TUI's tool row
(`packages/tui/src/tool-row.ts`) gives pi the result without its images and draws them itself where
pi would (`packages/tui/src/images.ts`): the window's thread knows an image by its place in the
session, its size by its header's bytes alone, and hashes, decodes and transcodes nothing; a thread
of the images' own (`tui-image-worker`, started at the first one) answers an image's PNG from a cache on
disk (`client/cache/images/`, by the SHA-256 of its source) or transcoded by pi's converter, and a
placeholder of its size meanwhile — its place has its height from the first frame. A PNG is drawn as
it is. In other terminals the row is pi's. The images' and the diagrams' threads share one queue
(`packages/client/src/latest-queue.ts`: for one key the last request wins, those in sight first), one
window's end of a thread (`packages/tui/src/worker-client.ts`) and one way to the terminal: a keyed
transmission (`packages/tui/src/kitty-placeholders.ts`) — the window's thread neither concatenates
nor hashes a PNG.

A deviation from pi's semantics: Mermaid blocks in the TUI. pi draws them with its own renderer
(lovely-mermaid, text only, on the thread that draws); the TUI's transcript draws them with its own
(`packages/tui/src/mermaid.ts`) by the engine every client shares (mermaid 13,
`packages/client/src/diagrams/`): more types of diagram, images in kitty and Ghostty, the same
behaviour as the web's, and the work off the window's thread — on a thread of its own
(`tui-diagram-worker`, started at the first diagram) that answers text or PNG, the transcript drawing
only what is ready — the same queue, thread client and transmission as the images'. `ui.mermaid` is harness's setting, not passed to pi
([diagrams](operations/diagrams.md)).

### Patches

A fix harness needs in a library before its release has it is a patch of its package, applied
when the npm modules are built (`nix/npm/patches/`). Patches are few: one is made only where
harness cannot do without the fix, and it goes once a release carries it. Each starts with a
header the build and `tests/patches.test.ts` read, then its reason:

```
Package: @earendil-works/pi-agent-core   the package, as under node_modules
Version: 1.10.0                          the version it was made for
Until: a release with the fix            when it goes
Test: tests/scenarios/interrupt.test.ts  the test that fails without it
```

The build applies it to that version only, exactly (`patch --forward --fuzz=0`): an update of the
package under a patch fails the build, naming the patch, so it is looked at — dropped if the
release has the fix, made again on the new version otherwise — never applied by a guess. Now:

- one tool call is stopped without the run (`pi-agent-core-tool-abort.patch`): pi gives every
  call of a run the run's signal, so the operator's `/-` could stop only what harness runs itself
  (bash, a subagent in the foreground). Each call now has its own signal, and `abortToolCalls`
  ends every call running but those that stop themselves — at `/-`, and at esc before the run
  stops — its result an error holding what it showed, then the line of its stop (`/-` with the
  operator's comment, or a stopped run: `prompt.stopped_by_interrupt`, `prompt.stopped_run`): a
  script's own end, which holds its output so far (it ends at once on its signal), any other
  call's last partial update at once; an MCP server is told by `notifications/cancelled`. A
  deviation from pi's semantics: in pi, a call ends only by its tool or by the run's abort.
- magic-context's configuration in harness's home (`pi-magic-context-config-dir.patch`): its data
  has a variable of its own (`MAGIC_CONTEXT_STORAGE_DIR`), its user configuration only
  `$XDG_CONFIG_HOME|~/.config/cortexkit/`, shared with every magic-context of the machine.
  `MAGIC_CONTEXT_CONFIG_DIR` names its directory now, and the other places of a user's file (pi's,
  OpenCode's) are then neither read nor moved aside; the agent sets both to
  `~/.harness/magic-context` (not `XDG_CONFIG_HOME`: it would reach every command and server of the
  agent). The same patch tells `ctx_search` what it really searches: its own description promised
  search by meaning, memories, commits and primers, which only the features harness turns off give.
  It also makes `ctx_note`'s notes the project's on this machine: a session reads, updates and
  dismisses the notes of every session of its project, through magic-context's own record of each
  session's project (`session_projects`), harness writing nothing into its database; the copies a
  fork takes are one note; and the tool's description says so.

A deviation from pi's semantics: the instruction files a session loads. pi reads the agent
directory's AGENTS.md or CLAUDE.md and those along the directories up from the cwd; harness adds
every existing AGENTS*.md and CLAUDE*.md one of them names by its path — a markdown link, a path in
backticks or a bare one; `~/` from the home directory, a relative one from the naming file's
directory — and those they name in turn, each right after the file that names it, every file once by
its real path (`packages/agent/src/referenced-instructions.ts`). The system prompt says a file
applies to its own directory and below, a referenced one too, not to where it is referenced from.

A deviation from pi's semantics: a session reloads what it loaded by itself. pi reads its
instructions, skills, prompts, extensions and settings when it starts and on `/reload`; harness
watches those files (`packages/agent/src/resource-watch.ts`) and runs `/reload` at every change of
one: idle, at once; during a run the instructions' new text reaches the model at its next step,
each text once, and one reload follows the run.

A deviation from pi's semantics: a session's file before its conversation. pi writes a session's
file only once it has a user's or an assistant's message (`SessionManager._hasConversation`); a
session with only a name, or a place of its own in the strip, would be lost on a restart, its tab
naming a file that never was. When a session joins its hub's workspace (a draft, a name, moved out
of a new session's place), the hub tells its agent (`harness_keep`), and the agent writes its file
at once with pi's own header and entries, whole and atomically through the store
(`packages/store/src/session-files.ts`), then has pi read it back (`setSessionFile`), which appends
to it from then on as to any file (`packages/agent/src/keep-session.ts`, its test). A file without a
conversation is no message: such a session wiped back to a new one leaves the workspace all the
same (`packages/hub/src/workspace.ts`).

### The model's context: a projection of the transcript

What the operator sees in a session's transcript, the model sees in its context: each entry of
the journal reaches the model as it is, as a session event, or not at all when it is the
interface's alone — by one table, in one place (`packages/extension/src/core/session-projection.ts`,
the extension's `context` handler; a kind of entry without a row fails its test):

| Entry | To the model |
|---|---|
| a message: the operator's, an answer, a result, a custom message, a summary | as it is |
| an answer cut off (`aborted`, `error`) | a session event, `answer-cut-off` |
| `model_change`, `thinking_level_change` | a session event, `model-changed` |
| `harness-inventory` whose problems changed | a session event, `resources-changed` |
| `harness-run-refused` | a session event, `run-refused` |
| `context_edit`, `compaction`, `branch_summary` | as pi applies them |
| `usage`, `label`, `session_info`, custom entries (harness's and other extensions') | the interface's alone |

A session event is a record in the user's role at its entry's place, one form:
`<session-event kind="…" …>`. `model-changed` carries `previous_model` and `new_model`
(`provider/id:level`): a change of model and of thinking level by one action is one event, the
session's first model none. `answer-cut-off` carries `reason` — `stopped-by-the-operator` (esc, Stop
in a dialog, a subagent's work stopped), `provider-error`, `connection-lost` (the transport's
wordings of pi's retry patterns), `agent-stopped` (the agent or its hub stopped as the run ended:
`harness-finished` `stopped: "agent"`) — and quotes, in the order they came, what had come:
`<your-thinking>`, `<your-text>`, `<your-tool-call name="…">` with its arguments as far as they
came, and a provider's or a connection's `<error>` last. An attempt pi retried (its null
`context_edit`) shows to the next attempt when it had written something; one with nothing written
is shown to nobody. A cut answer is quoted in an event, never left an answer of the model: as the
request's last message Anthropic would take it for a prefill and go on writing it, a prefill is
refused with thinking on, a thinking block without its signature is refused, a `tool_use` needs its
`tool_result`, and harness's tags in the model's own role it would start writing itself. A call its
agent died in (no result on the branch) gets, instead of pi's "No result provided", its command's
last lines from its log (`tasks/log-read.ts` `callLog`) under the line `prompt.agent_stopped`, or
that line alone.

`resources-changed` tells what the runs work with as it changes: each problem an inventory entry
adds (an instruction file there but not read, a tool whose schema is invalid, an MCP server's file
that does not decode) is a `<not-loaded>`, each it removes a `<loaded-again>`; an entry whose
problems are the last one's is no event, so a problem that stays is told once. One recorded before
the branch's first message stands before it. `run-refused` tells a run that did not start: the
extension's `agent_start` handler (pi awaits it before the run's first request) finds the system
prompt is not harness's own instructions (`systemPromptProblem`: its preamble missing, pi's
built-in prompt in it), records `harness-run-refused` and aborts the run — the model is not called,
the operator sees the reason red, the model's next run the event after the message that was not
answered, and the empty answer the abort left is shown to nobody. An outside instruction file that
is not read never refuses a run.

The projection runs after magic-context's handler (pi calls extensions loaded from paths before
inline ones), on the messages it left: an event carries no §N§ tag of its own, a quoted answer keeps
the tags inside its text, and magic-context's counts of the context leave events out. An event
stands at its entry's place and reads the same on every request, so the request's prefix never
changes; events before the first message the request holds (what magic-context summarised) are not
shown, and no event stands between a call and its result.

A deviation from pi's semantics: pi drops every answer cut off from every request, turns a change
of model into state alone, and answers a call its agent died in with "No result provided"; harness
projects them as above.

## Packages

```
protocol ◄── client ◄── tui
protocol ◄── hub ◄── cli
protocol ◄── extension ◄── agent ──► pi SDK
protocol ◄── store ◄── hub, extension, agent, tui, cli
extension/presentation ◄── tui
testkit ──► all (tests only)
```

| Package | Responsibility |
|---|---|
| `protocol` | Types and schemas of HAP and the hub protocol, framing, versions, errors, model references; the formats of every document and session entry harness keeps (`documents/`). Isomorphic. |
| `store` | Every file harness keeps: atomic durable writes, locks, documents with their last good copy, migration and corruption handling, pi's settings storage, session files kept before pi migrates them, the home's layout. ([data](extending/data.md)) |
| `client` | `HubConnection`, `ClientModel` (hubs, agents, summaries; windows of the transcripts last shown, at most four — the others keep their summaries alone, never a whole transcript), the client's store (`SessionStore`: whole copies of its hubs' journals in SQLite, with what is derived along their branches and their search — off the window's thread where the client has threads: the TUI's on a worker thread, `packages/tui/src/store-worker.ts`, the web's in a Worker, both reached by messages, `worker-store.ts`; `SessionSync`: reconciled with the hubs' lists, filled by `journal_appended` and `journal_read`, every change told with what the store holds of the journal), `ReadPlanner` (`store/planner.ts`: the one place that decides what is read and when — a plan made again on every change of the model from the window's attention, the hubs' lists and what the store holds: P0 what a shown window needs at once (and the lines of a task's output in sight, one read for the window), P1 the other tabs' ends, P2 the tabs' bodies, P3 the lists' sessions, P4 the copies of files shown from other machines' hubs, each class with its page, the client's `limit` of `journal_read`; P0 one read in flight a file, P1 and P2 one a hub, P3 and P4 one for the window, none of them while P0 waits; `ui.prefetch` bounds the classes, and nothing is read ahead before the window shows its first session or folder's choice), `TranscriptSource` (a session's journal from the store — what its window needs of it told to the planner — and a window of its branch to the leaf, ready once the store holds the page around its point: the entries from 300 rows above to 300 rows below what is shown, read from the store by the rows each takes, the rest gaps of their rows; what is in flight tied to the branch shown; the search over the whole branch from the store), `TranscriptViewport` (where a transcript is seen: its place, the rows' heights, the part to draw, the jumps, the end followed, and what is in sight in places on the branch — its sight, which the UIs report to the `Workbench`, whose reaction moves the window; the TUI in lines, the web and the app in pixels, each only telling it what it measured and drawing what it names), `OutputWindow` (`workbench/output-window.ts`: the window of a task's output shown — the lines in sight and 300 above and below them, read by line from the hub's store of the session's output, `output_lines`, the rest gaps of the lines they stand for; the end read on only when the task's state tells more lines and the view follows it; let go with the task's view; drawn by `TranscriptViewport` as a transcript is, its lines wrapped under their text beside a column of their stamps), `Workbench` (the screen every UI draws: tabs, items, zones, actions), the keymap. Isomorphic. |
| `extension` | harness inside pi: modes and the gate, the prompt, interactions through the host, HarnessState, the session's tasks (commands, subagents) and journal, tools, model references, presentation (renderers and TUI dialogs). Knows nothing of hubs. |
| `agent` | The pi runtime of a session, the HAP server, the extension UI context, the component bridge. |
| `hub` | The hub: agents, sessions, the journals' index (`journal-index.ts`), locks, endpoints, paired devices, settings, terminals, the event log. |
| `tui` | The full-screen terminal UI over `Workbench`. |
| `cli` | `harness` and its subcommands. |
| `testkit` | Stands, scenarios, drivers, captures, reports, galleries, `harness-test`. |

The graph is checked by `tests/boundaries.test.ts`: allowed imports per package, no Node API in
`protocol` and `client`, no cycles.

## Rules that hold everywhere

- Interactions with the operator are typed (`gate`, `secret`, `questions`, `choice`, `display`,
  `pi-dialog`): the extension asks through the host, every client draws them its own way, the first
  answer wins. pi's `ctx.ui.custom()` components run in the agent and reach terminal clients
  through the component bridge; other clients get `undefined`, as in pi's RPC mode.
- Renderers are pure functions of what the protocol carries (arguments, results, `details`,
  entries), so a client draws a session it did not see happen.
- Time comes from an injected `Clock` wherever behavior depends on it; tests move it.
- Data is versioned and whole: every document and entry harness keeps is declared with its format
  and migrations (`protocol/documents`), written through `store` alone; a broken file is set aside
  and told, never silently reset ([operations/data.md](operations/data.md)). What harness derives
  (the hub's index, a client's store) is no document: it is built again from its sources
  ([data](extending/data.md#derived-databases)).
- The screen is the `Workbench`'s: TUI and app draw the same zones (main, above the editor, the
  editor or what takes its place, status, footer, overlays) and run the same actions.
- A window holds a window of each session, never the session: its model the entries around what
  is shown (`TranscriptSource`), the TUI's view the drawn blocks of that window alone — a block
  that leaves it is let go and keeps its height alone, a kitty image is held while a block draws
  it, a diagram's drawing lives in its block. What the store does not hold yet is drawn as
  `loading...`, never as an empty transcript. The window keeps the windows of the sessions last
  shown (`WINDOWS_KEPT`), one per session: a stored tab's model is its agent's once it starts, and a
  followed agent's model that ends lets its window go; the client's log says each window held,
  ready and let go, and why (`window_held`, `window_ready`, `window_released`, at debug). The store's, the diagrams' and the images' threads
  (`tui-store-worker`, `tui-diagram-worker`, `tui-image-worker`) are the window's process too: the memory budget
  (`tests/smoke/memory-budget.test.ts`) holds the three heaps together, on a stand of tabs of long
  outputs, images and diagrams.

## Consistency between processes

State that crosses processes (an agent's session to its hub and the clients that follow it, a
subagent's to its caller, a hub's terminal to the clients that show it) is kept by one model, so
that no copy depends on when an answer is handled:

- **One owner per fact.** A session's state and its runs are its agent's; a terminal's screen is
  its hub's; the workspace is the hub's (by `revision`). Everything else is a copy.
- **Copies by sequence.** Every record of an owner's stream carries its number (`seq`, 1, 2, 3…
  within the source), and a snapshot names the last record it includes. A copy is kept only
  through `Replica` (`packages/protocol/src/replica.ts`): it subscribes before it asks for the
  snapshot, holds what comes while it waits, applies the snapshot and then exactly the records
  after it, in order; a missing number is a gap and it loads again. This holds whatever turn the
  answer and the records arrive in. A whole value of the owner (an agent's state, its session
  view, its entries not written yet) is no numbered record: it carries its revision (`rev`, one
  count of the owner's for all of them), the snapshot names the last revision it includes too, and
  a copy applies a value only when it is newer than the snapshot's and the last of its kind; an
  older one is skipped, never a gap.
- **A whole value waits as its latest only.** Every connection between harness's processes
  (agent → hub, hub → agent, hub → window and device; a subagent's records reach its parent
  through them) is written by one writer, `BoundedWriter`
  (`packages/protocol/src/bounded-writer.ts`): while the transport holds what it was given (its
  write said it is full, until its drain), nothing more is written. A whole value that comes
  meanwhile — an agent's state, session view and unwritten entries, the agents' list, a summary,
  the hub's status, the workspace, whether a window is the active one; to an agent, its subagents'
  values, the machines' offers, the limits, its clients (`frameKey`, `hubToAgentKey`,
  `wholeValueKey`) — takes the place of the older one of its kind that waits, at the end of what
  waits: the order on the wire stays the order of writing, but for the older values left out, and
  an older value is never even encoded. No timer and no interval: the rate is the reader's. A
  command printing thousands of lines a second changes its task's counters at that rate, and so
  its agent's whole state and its parent's; each reader gets the latest it can take, the last one
  among them. The router moves bytes, not records: it stops reading one side while the other has
  not written out what it was given, so the pressure reaches the hub's writer, which decides.
- **What must arrive is bounded by one ceiling.** Records that must all arrive (numbered records,
  answers, events, a journal's hints) wait whole, with backpressure, up to `STREAM_CEILING_BYTES`
  of them for one connection. Past it the writer gives up: a window's or a device's connection is
  cut (`connection_overrun { connection, bytes }` in the hub's log) and the client comes back by
  itself, its agents followed again from new snapshots; an agent that takes nothing of what the
  hub sends is stopped, and an agent whose hub takes nothing of its records ends with the reason on
  its stderr, both told as its crash (`agent_exited.crashed`). A process never dies of a slow
  reader.
- **Derived facts carry their source's number.** A hub's summary of an agent names the record it
  was made from; of two copies the greater wins.
- **Events are hints; state is read again by version** (files watched by their marks, the
  workspace by its revision).
- **The hub's status has one way out.** What a hub tells of itself (`HubStatus`: network, devices,
  providers' proxy, keep awake, update) is one value (`packages/hub/src/hub-state.ts`): its makers
  set their part, and setting it compares, numbers (`seq`) and publishes, so nothing of it changes
  untold; `hub_status` answers what was published last. What the settings decide is applied in one
  place at every change of them, whoever made it (`Hub.applySettings`), each part comparing with
  what it does already.
- **A client holds one copy of a hub's value** (`Copy`, `packages/client/src/model/copy.ts`: the
  workspace, the status): answers and events enter it one way, a new connection's first value is
  taken whatever its number, then the greater number wins. Whoever shows it reads it at each use
  and keeps none of it.
- **A draft is written over the text it was made from.** The message being written in a shared
  tab is its hub's (the workspace); a client writes it with the text its change was made from
  (`workspace_draft_set` `base`), and the hub refuses one made from a text that changed meanwhile
  (`conflict`) or one open in the prompt editor (`draft_locked`, `editing`). The client keeps per
  tab the field's text, the hub's text it was made from and the write on its way
  (`packages/client/src/workbench/drafts.ts`): the hub's answers never take back what is typed; a
  field with nothing of its own takes the hub's text; a refused write gives way to the hub's text,
  the operator's own one undo away and told. The field changes only by typing or by a new version
  of the draft (an undoable step), in every client alike. Its text is the whole message: a large
  paste is a file of the session, its path in the field.
- **The tabs change by what is meant.** A client changes a hub's tabs by commands that are
  defined on any state (`workspace_change`: open, close, replace, move, seen —
  `packages/protocol/src/workspace-changes.ts`), applied by one function on the hub and on the
  client: no conflict, nothing retried. The client keeps the hub's copy (by revision) and an
  outbox of its own changes (`packages/client/src/model/workspace-sync.ts`, `outbox.ts`): one
  write in flight, what came meanwhile as the next one write, and a change that changes nothing
  shown never sent; it shows the copy with its changes applied until the answer confirms them.
- **A lost connection loses no change and brings back nothing.** The outbox is idle, sending, or
  waiting for the hub: whatever way a write fails without the hub's refusal, it waits and goes when
  the hub is back; a draft's write ends in one of its named outcomes, never in an error. An attempt
  to connect has one end — up, or failed and closed — and each end makes one next attempt. An agent's
  id is one life of it: once it exited, no answer made before brings it back.
- **What is written is the journal's.** A session's transcript is its journal — pi's session file,
  which its agent alone writes; the hub's index and each client's store are derived from it and
  built again from it. An entry is named by its file, the journal's generation (a hash of its
  header line) and its number; a copy holds each once by that name, whatever order they come in,
  and a journal of another generation is copied anew. The hub tells that entries appeared
  (`journal_appended`), a client reads what it lacks (`journal_read`, in pages it sizes itself,
  in the order its read planner gives: what the window waits for first), and the hub's list — each
  session's generation and count — reconciles it at every connection, so a lost hint is made good.
  What a copy derives (an entry's depth, rows, notices, searchable text) is computed along its
  ancestors by `parentId`, never along arrival: an entry whose parent is not there yet waits for
  it. The branch drawn is the client's: the path from the agent's `leaf` (a stored session: the
  file's last entry) to the root. What is in flight comes from the agent's stream and is tied to
  the journal by data: a message being written stays shown until the branch shown holds an answer
  of its `timestamp`, a running tool until it holds its result
  ([protocol/hap.md](protocol/hap.md#snapshot-and-stream)).
- **A view writes nothing.** What the TUI and the app draw is a projection of the model, a pure
  function of what the window holds (`packages/client/src/workbench/screen.ts`): it is given data to
  read alone, with no request, notice or change in its types. A write comes from the operator's
  action or from the model's reaction to its own change (`Workbench.react`, the one place: a shown
  session seen, an agent followed, a link taken), and only through its document's synchronisation;
  what may fail is attempted once on one connection (`Pursuit`,
  `packages/client/src/model/pursuit.ts`), so a failure's notice never brings the next attempt. A
  window draws its model's changes once per turn of its event loop (the app once a frame). So no
  redraw can feed a write that feeds a redraw.
- **An end is a record, told after the last one.** The hub tells an agent's exit after its stream
  ended. A run's outcome is its last answer's `stopReason` and its `harness-finished` entry; a
  run without `harness-finished` after its messages was cut short (its agent died).
- **A channel is closed by a request.** The hub ends its side; the agent writes its last records
  (half-open), ends its own and exits. A failure of the channel is reported, never thrown.
- **A run has one mode, decided as it starts** by the message that starts it: the operator's
  message's, or the event's. The mode an event is handled in is its owner's: a task's
  (`resultMode`, the mode of the run that started it) or the extension's; an event never joins a
  run of another mode ([subagents.md](extending/subagents.md#events)).
