# Testing harness

`nix develop --command nix flake check` builds the bundle and runs everything: the type check,
unit tests (`packages/**/*.test.ts`), scenarios (`tests/**/*.test.ts`), the bundle's smoke tests,
the gallery and the VM tests of the NixOS module and the Fly image. While working,
`nix/check.sh [files…]` or `harness-test` run the same from the checkout. Both build the app's web
build themselves for a run whose tests may draw it (every test, `tests/scenarios/`, `tests/smoke/`,
the gallery) and end a run by saying how many tests skipped for a missing bundle or web build
(`<N> tests skipped: no bundle (HARNESS_BUNDLE)`): a skip is no failure, and a run of such tests
alone has checked nothing. While a run goes on, both print on stderr a line as each test file starts
(`▸ <file>`) and as it ends (`✓ <file> 42 passed · 1m 12s`, or `✗ <file> 40 passed, 2 failed · 1m 12s`
with each failed test's name under it, or its process's end when no test failed): node's runner
holds a file's own results until the files ahead of it in its queue are reported, and these lines
do not wait (`packages/testkit/src/report/progress.ts`). The TAP or spec on stdout stays whole.

A test that wants what a build's sandbox has not — a network, an address besides the loopback (the
browser's calls, WebRTC) — is a file of `tests/vm/` (`*.vm.ts`, outside the run's own files): on
Linux a check runs it in a virtual machine with the run's sources and inputs (`nix/vm-check.nix`),
`nix build .#checks.x86_64-linux.<name> -L`; from the checkout, `nix/check.sh tests/vm/<name>.vm.ts`
on a machine with a network.

A stand's machine's browser outlives its hub. A test file's process that ends with its stands not
taken down ends their browsers too: stopped by a signal, it ends their holders itself; killed at
once, the next process to make a stand ends them (each stand's root names its process, `owner`) and
removes the home once nothing of it runs. An app a stand registered with macOS's LaunchServices (an
app placed in its home) is unregistered before its home goes, at its teardown or at that sweep: the
user's database keeps no app of a stand.

## Scenarios

A scenario is a stand, its clients and named steps (`packages/testkit/src/scenario/scenario.ts`):

```ts
export const scenario = defineScenario({
  name: "tui basics",
  clients: { tui: { kind: "tui" } },
  steps: [{ name: "a message gets its answer", async run({ stand, clients: { tui } }) { … } }],
});
runScenario(scenario);
```

The stand (`stand/stand.ts`) is a hub in a temporary home with agents on a scripted model
(`stand.script([{ text }, { toolCalls }])`), optionally extra models (`stand.models([...])`, or the
stand's `models` for every agent; `<provider>/<id>` stands in for that provider's own, `anthropic/…`,
`openai-codex/…`, playing the same turns; the stand's `model` is the one sessions start with) and a
`ManualClock`. The claude-code provider runs the real Claude Code (`HARNESS_TEST_CLAUDE`: the
release pinned in `nix/claude-code.json`, the development shell's and the checks') against an
emulated Messages API (`fakes/anthropic-api.ts`), never Anthropic's: `stand.claude([{ text },
{ toolCalls }, { error }])` queues the model's turns, `stand.claudeRequests()` is what the model
was given, `stand.claudeStarts()` how harness started Claude. Drivers act by the keymap's action ids (`tui.act("model.select")`), type text and
keys, and expose the client's `Workbench` screen — a scenario's verdict is the screen's meaning
(zones, glyphs, text); how the screens look is the screens' suite (below). Steps wait for events;
a step that hangs fails by the watchdog (below) with a report.

## Waiting

No test waits by time, as a class: no pause, no deadline of a wait or a test, no verdict read off
a clock (`tests/no-sleeps.test.ts` checks it, in the tests and in the testkit's drivers, stands and
fakes alike). A test waits for a condition or an event:

- A window's drivers settle on the window's own idle (`packages/tui/src/idle.ts`): it waits on
  nothing of its own (no request in flight, no read of the read planner's, no window drawing what the store took, no agent starting, no scroll
  being put back) and its last frame is drawn. The window in the test's process gives it as
  `App.whenIdle()`; the bundle's `harness` in a pseudo-terminal, with `HARNESS_IDLE_MARKS=1`, writes
  an APC mark after such a frame with the input bytes it read and its size, and a busy mark naming
  what it waits on, with the same bytes and size (a failed wait tells it). `ProductTui` waits for a
  mark that counts every byte it wrote at the terminal's size; what a hub sends by itself after that
  (a terminal's screen, agents' summaries) is the step's own condition. A window that waits on what
  the test holds back itself (`sshMachine`: a hub reached over an ssh of the tests that withholds
  the answers of one operation; `WebDriverOptions.withhold` for a page) settles when it waits on
  that alone (`settleWaitingOn`, the `besides` of `key`, `act` and `resize`).

- `until(condition, what)` (`packages/testkit/src/wait.ts`): looks at a condition on what the test
  observes (a model's state, a file, a process, a page's state) until it holds; it has no deadline.
  `untilValue` gives the value found; `gone(pid)` tells a process exited. A promise of the test's
  own (a page's `waitFor`, a client's call, a process's exit) waits as `watched(promise, what)`;
  a page's locator as `web.see(locator)`. A window's notice, which leaves the status line after a
  while, is waited for as its record: `tui.told(text)`.
- An event of the code under test: a returned promise, a listener, a state it sets once done
  (`Workbench.completionsAnswered`, `TerminalModel.written`, `App.callbackPorts`). Where the code
  has none, it gets one; the test never guesses its timing.
- Absence ("nothing happened") is proven by the event of the decision: the answer to the action
  that could have caused it, the state the code sets once it decided (a hub's workspace after the
  window's action, a window's report of its failed attempt). An answer to another request proves
  nothing: requests are handled concurrently.
- A manual clock is moved and then the work it started is awaited (`ManualClock.scheduled`: the
  next timer set), not a tick.
- A request on its way is held, not raced: a scenario's `holds` (`stand/holds.ts`) keeps a
  client's requests of an operation until the step lets them go (`hold`, `waiting`, `release`) —
  two clients writing a draft at once, a tab switched while its write travels.

### The watchdog

A hang is caught by silence, never by a duration (`packages/testkit/src/watchdog.ts`). Every wait
above registers what it waits for and where the test waits; the parts of the system under test
register themselves: a stand its progress — the records of its logs that tell something new
(every process of it writes them: hub, agents, clients, browser host) and its fakes' requests —
and its windows and pages their screens for the report. What repeats on a clock is no progress:
a record told before (a client reading its sessions ahead, sending its log, a loaded loop's
stall), a window's frame (its clock redraws it), a process's CPU (a loop that spins). Silence is counted in ticks of
the test process's own timer while a wait is open or a part is up — a test process starved by
the load ticks less, so the bound stretches — and any progress ends it. The bound, `SILENT_TICKS`, is
longer than any limit of the product's own (a browser call's 100 s, an MCP request's 120 s), so a part
that works without a word decides by its own limit first. At the bound the open waits fail with one report: what was awaited and where, what
each part showed last (a window's screen and what it waits on, the stand's last records by
source), and the processes with their state. The parts let go of what the test awaits of its
own (a page closes, the stand's hub stops), so the test fails at once.

A test file's process ends by itself once its tests are over. `nix/check.sh` preloads
`packages/testkit/src/file-end.ts` into every file's process: it keeps where each timer was made,
and when the file's tests are over the watchdog's ticks go on without holding the process. A
process that lives on in silence for the same bound fails: the report names what holds it, every
timer left with where it was made, and the processes below it. No test has a timeout; the run
keeps one guard (`HARNESS_CHECK_GUARD_SECONDS` in `nix/check.sh`) for what no watchdog sees: a
runner that never ends, a file whose event loop is blocked. The stand host of `harness-test up`, which waits for a person between steps, has
the watchdog off.

## Reports and screens

After every step the run checks what no scenario may leave behind: a TUI whose active session
shows its editor without a live agent, and `error` records in the log the step did not provoke on
purpose (a step names those in `errors: [/…/]`). Either fails the step.

`.test-reports/<run>/<scenario>/` (latest: `.test-reports/latest`) holds every client's protocol;
on a failure also `report.md`, the log of every source merged by time (`log.txt`: one request's
records in the window, the hub and the agent side by side), the agents' logs, the sessions, each
client's model state and the screens (text, ANSI, PNG) at the failing step and the last step that
passed. `report.md` also lists the agents that exited abnormally (a code other than 0, a signal),
each with its whole stderr: a crash's stack is in the report, and so in the log of a run that prints
it.
`harness-test … --shots all` captures every step.

## The product

The TUI driver runs the window `harness` puts together (`packages/cli/src/window.ts`); only the
terminal, clipboard, browser and view store are the test's. Its virtual terminal keeps the kitty
graphics protocol's images as kitty does, without pixels (`drivers/kitty-graphics.ts`: transmitted,
placed at the cursor, replaced by id, deleted, refused when their data is gone, moved as the screen
scrolls; virtual placements kept apart, for the Unicode placeholders); a client
`{ kind: "tui", graphics: "kitty" }` draws its transcript's images as placeholder cells, and
`tui.placeholders()` reads them off the screen: which image, which of its rows from which screen
row, and whether the terminal holds what draws it (`tui.images()`: placements made at the cursor). The product driver
(`drivers/product.ts`) goes further: the bundle's real `bin/harness` in a pseudo-terminal on a
stand's home (`createStandHome()`: the scripted model, no user configuration), its hub held by the
window, keys sent as a terminal sends them (legacy bytes, or the kitty protocol with `kitty:
true`), the screen read back through a headless xterm; `tui.web()` turns on the hub's network on a
loopback port, pairs a browser by a one-time link and opens the web app the hub serves. The terminal
is the driver's alone (what names the outer one, kitty or Ghostty, is not inherited): with
`kittyGraphics: true` it is kitty's (`KITTY_WINDOW_ID`, its answer to the cell's size), images and
diagrams drawn as kitty's pictures; with `frames: true` it keeps every frame the window draws
(`tui.frames()`: the screen's text at the end of each synchronized output, pi-tui's frame), for a
test that proves what each frame showed; `tui.pid` names the window's records in the log.

A stand's home gets its sessions before its hub starts: `fixtures/sessions.ts` writes them
(questions and answers, tool outputs of a size, images read — pictures of seeded noise,
`fixtures/png.ts`, as heavy as screenshots — and Mermaid diagrams in the answers, spread over the
turns, a name), `stand/workspace.ts` `openTabs` opens them as tabs, in order.

Memory is measured on the product: with `memoryProbe: true` the window and its hub run with
node's `--expose-gc` (`NODE_OPTIONS`) and `HARNESS_MEMORY_PROBE=1`, and `tui.memory()` sends the
window SIGUSR2 (`packages/tui/src/memory-probe.ts`): it collects its garbage, has the hub it holds
do the same in its thread (`LocalHub.memory()`) and each of its own threads (`probedWorker`: the
store's and the diagrams', each asked on a channel of its own), and writes a mark with each one's
heap in use and the process's resident set. `tests/smoke/memory-budget.test.ts` holds the window's
three heaps together and the hub's to their budgets on a stand like an operator's (about 300 MB of
sessions no tab shows, six tabs of long outputs with images, one with diagrams, in kitty), after
reading ahead settles and after each tab is gone through from its start to its end; it prints the
window's longest pause (`loop_stall`), never judging it. `tests/scenarios/startup-load.test.ts`
proves a start on a large home by the frames and the order of the window's and its hub's log
records: the shown tab's end first, a stored end shown at once, never an empty transcript, and a
start again taking the end from the store.

`tests/smoke/golden-path.test.ts` walks the golden path on both clients and one hub: sessions
answer, new sessions in each client, a tab closes, a draft is the hub's, the session's terminal is
one screen, the window quits and starts again with live sessions, the log ties one request
through window, hub and agent, and holds no error. It runs with `HARNESS_BUNDLE` (nix/check.nix
sets it); `HARNESS_KEEP_HOMES=1` keeps the stands' homes (logs, sessions) for a look.

## A stand by hand

```
harness-test up tests/scenarios/tui.test.ts [--until "<step>"]   # prints an id
harness-test status|step|state <id> tui|shot|logs|down <id>
harness-test do <id> tui action panel.toggle | type "text" | key "\r"

HARNESS_BUNDLE=$(nix build --print-out-paths) harness-test up --product [--web] [--kitty]
harness-test script <id> '[{"text":"an answer"}]'
harness-test do <id> tui|web action tabs.new | type "text" | key ctrl+enter
harness-test state|shot|logs|memory|down <id>
```

Checks by hand go through these, never through a terminal multiplexer or ad-hoc runs.

## Screens and their baselines

`tests/smoke/screens.test.ts` brings the product (the bundle's TUI and the web app its hub
serves) to the same screens in both clients — a session with a tool and an answer, choosing a new
session's folder, the model list, the panel, the session's terminal — at three terminal sizes
(80×24, 120×40, 200×60) and three windows (phone, tablet, desktop), in the dark and the light
theme, and compares each with its reviewed baseline (`tests/fixtures/screens/<theme>/`,
`capture/screens.ts`), as text that is the same on every machine: a TUI screen as its cell grid
(text and style runs); a page as its accessibility snapshot (roles, names, text, states), the
computed style of each visible text (color, background, weight, style, decoration, opacity) and
the boxes of its labelled regions in CSS pixels; values that change from run to run (temporary
paths, ids, times, costs) are placeholders first. Nothing is compared by pixels: how a machine
draws text differs between machines. Every screen is also checked by the rules of layout: closed frames and no
leaked `undefined` in the TUI; nothing wider than the window and text readable against its
background (WCAG AA) on a page. A rule broken that is not in `known-issues.json` fails; a known
issue is a finding reviewed and waiting for its fix.

The run's sheet — `.test-reports/<run>/screens/<theme>/index.html`, the TUI's and the web's
screens side by side (each screen's PNG beside it), the changed ones outlined — is for looking at: a change to a
UI is looked at there before its commit. `HARNESS_UPDATE_SCREENS=1` accepts what the run shows as
the new baselines (and its broken rules as known issues): only after looking at them.

### Reviewing a change's screens

`harness-test screens --review [--base <rev>]` (`capture/review.ts`; the base is where HEAD left
the local master, `git merge-base HEAD master`, by default) draws the screens twice on this machine
— with the base revision's bundle and sources, and with the working tree's (its tracked files:
`git add` new ones) — and lays out every screen
that differs, in its pixels or in its snapshot, in `.test-reports/<run>/review/`: `review.md` lists
them with the snapshots' diffs; each screen's directory has `before.png`, `after.png`, `diff.png`
(the differences marked) and `crop-N.png` (each part that changed, before and after side by side,
enlarged). Drawn on one machine, the pixels compare exactly. Both bundles come from one `nix build`.
A whole run is kept by the git tree of the sources it was drawn from, without the baselines
(`tests/fixtures/screens`: a change accepts its own after its review) — the base's, and the working
tree's when it has no untracked files — in one place for every worktree
(`<main worktree>/.test-reports/review-base/tree-<id>/`, or `$HARNESS_TEST_REPORTS/review-base`):
a later review whose base has that tree, such as the next change's after this one is merged, takes
it without building or drawing the base again. It decides nothing — the screens test
does — it shows what a change did to the screens, for looking at each changed part.

## The gallery

`harness-test gallery [filter] [--compare <dir>]` draws every fixture (`fixtures/fixtures.ts`:
interactions, tabs with every glyph, items) with the TUI's components into
`.test-reports/<run>/gallery/index.html`; with `--compare` it lists what changed for review. It
fails only when a fixture cannot be drawn.
