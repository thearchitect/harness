# The app

The app (`packages/app`, Expo and React Native) is the second client of harness, next to the TUI.
It draws the same workbench (`packages/client/src/workbench/`): the same tabs and items with the
same glyphs, the same zones, interactions in the editor's place, the same `/commands` and keys.
What differs is how a platform does things (pointer, touch, a browser's title and address).

Its web build ships in the bundle (`share/harness/app-web`, `HARNESS_APP_WEB`). iOS and Android
builds are not published yet. Its icon is harness's everywhere (the web's favicon and home-screen
icon, iOS, Android, the Harness app): one source, `nix/icon/harness.svg`, every format made from
it by `nix/icons.nix` (`nix build .#icons`).

## Opening it

- **On this machine**: `harness app` opens the app in a window of the bundled browser, on
  this user's hub (the running one, or one inside the process). The window's address carries a
  one-time token in its fragment; closing the window ends the command.
- **Over the network**: a hub with network access ([hub.md](hub.md)) serves the web build on its
  address. `/hub`, add device (or `harness hub device add`) makes a one-time code, a link with the
  code in its fragment (`#pair=…`) and the link's QR code. Opening the link (within ten minutes,
  once) pairs this browser — its token an HttpOnly cookie the page never sees — and removes the code
  from the address; on a phone the page offers to hand the link to the installed app instead. The
  pairing form scans the QR code with the camera, takes the link pasted, or the code typed (in the
  phone apps with the hub's address).

## Around the field

The same in the TUI and the app. After the transcript a blank line, then, top to bottom: the
messages queued for the run (`⤷ steer:`: they reach the model together, in its next request); the
run going on, in its mode's color — a
turning spinner and `PLANNING` in PLAN, `BUILDING` in BUILD; the window's own lines (fresh
notices, a session starting or unavailable, other sessions waiting for you); the extensions'
widgets, next to the field. Under the field three lines: the session's gate (`✻ you shall not
pass` or `✻ this is madness`), the `user@host` its hub and agents run
as, and its id; where it runs, its model,
thinking, context and cost; the extensions' statuses (magic-context's `mc:`) and the
subscription's limits.

The limits of a Claude or ChatGPT (Codex) subscription a session works on are told by the
provider with each answer: `[47% 2h 30m] [38% 3d 4h]` — each
window, short first, the share of it used and the time until it resets; `!` at the end when the provider
warns that a limit is near, `limited` when one is reached. Nothing is asked for them, and an API
key's answers tell none. They are the subscription's, not the session's: the hub keeps the latest
of each subscription (in memory, until it stops) and every session of the hub on it shows them,
whichever session's answer told them — a new session from its first frame, another model chosen at
once, its provider's; a window whose reset has passed is not shown until an answer tells it again.
Sessions on `claude-code/…` models show none.

A tool call shows while the model writes it: its arguments (a command, a file's content, a
script) grow in its block as they arrive, before the call runs; while it runs it counts its time
(`Elapsed 4.2s`), once done it says how long it took (`Took 4.2s`). Text cut to its room ends in
`…`.

A tool's row has the TUI's title, in its words (`read src/a.ts:1-3`, `$ npm test`,
`grep /sum/ in src`, `task_start @review · plan`), and the body the app draws from the call and
its result (`packages/app/src/ui/tools.tsx`): a file read or written as code highlighted by its
language, an edit's diff in one column, a task tool's facts in a line with its YAML a click away
(the TUI shows the YAML whole), codemode's script with its nested calls; any other tool its name
and its arguments, as pi draws one it does not know. A press on an image of a row shows it over the
window, a dialog: esc or a press closes it, and only it (a run goes on).

A session is named when the operator names it (the panel's `name`, `/name`); until then its tab
shows its folder.

## Searching the session

The same in the TUI and the app. `ctrl+f` opens the search in the field's place, in the
dialogs' frame, the last query in its field; the message's draft waits under it. Every key searches
again, the whole session by what it holds: messages, thinking, a call's name and arguments (by
their values: a script reads as written), a tool's output (collapsed too), extensions' data. Small
letters match any case, a capital matches exactly. The frame's line says where it stands (`3 of
12`; `3 of 12+ · read 1200 of 5000` while the rest of the session is read — opening the search reads
it — and a match there comes as it arrives; `wrapped` after going round, `no match`).

The first match is the nearest at or above where the view was. `↑` (or `ctrl+f` again) goes to
the older match, `↓` to the newer; the current match's block opens (its output and arguments) and
its first line with the query comes to the middle of the transcript (at the session's ends the
view stops at the edge). Lines with the query are on the theme's violet background, the query in
accent; the current block has a bar on its left; a collapsed block with matches says how many. A
click on `↑ older`/`↓ newer` steps, a click on a matching block makes it current. `enter` stays at
the match and keeps its block open; `esc` closes what the search opened and goes back where the view
was. (The app's marks are the browser's; the phone builds show the bar and the opened block.)

## The strips and the panel, by keyboard and pointer

The same in the TUI and the app:

- The strip on the left has three blocks, without titles: the hubs (this machine's first —
  `inprocess` in the window that holds it — then other machines' ones, `+ add` to pair a hub; one
  glyph each: `⊘` offline, `◆` a session waits for you, `●` something works), the chosen hub's
  sessions (in blocks, `+ new` at the end of the first block) and the active session's items (`agent`, the session's own, first in its mode's color,
  fixed, then its tasks in one list that scrolls under it: live subagents, then live background
  processes, then the rest, the newest first within each; commands by name, subagents as
  `@name`). Choosing a hub shows its sessions and opens its last active one; new sessions start
  there and the panel's HUB and UPDATE act on it.
- The sessions are in blocks, divided by a separator: a `─` row in the border's color that scrolls
  with the list and that nothing selects (`ctrl+↑`/`↓`, a click and the pointer pass it by). A
  new session (`+ new`, `ctrl+n`) and one opened (`ctrl+o`) go to the end of the first block,
  where `+ new` stands; `ctrl+↓`/`↑` from the choice of a new session's folder go to the session
  after or before it.
  `ctrl+shift+↓`/`↑` move the session one place, a separator counting as one: down from the last
  of a block it goes first into the next, up from the first of a block last into the one above;
  down from the very last it makes a new block of its own (alone in the last block already:
  nothing); up from the very first, nothing; moving never goes round. A block emptied (its last
  session moved away or closed) vanishes and those below move up. Blocks are the hub's, the same
  for every client of yours.
- A separator given a name keeps its block: `─name───`, the name in muted from the line's second
  cell (cut with `…` in a lane narrower than the one it was typed in). It stays emptied, first (the
  first block empty, `+ new` above it) or last; an unnamed separator next to it goes. A click on any
  separator opens a field with its name in its line (at most the lane's width less two cells):
  `enter` names it, an emptied name clears it — the separator is ordinary again and goes where an
  emptied block would; `esc` or a click elsewhere leaves it as it was. No key reaches a separator:
  naming one is the one thing done by a click alone. Separators are never dragged.
- A new session is the window's own while it is one: no message, no name, no draft, at the end of
  the first block. Moved elsewhere or named, it joins the hub's sessions — every client has it,
  and it is kept across restarts; moved back to the end of the first block with nothing else of
  its own, it is the window's own again.
- The rows' marks, one scheme everywhere: the glyph's shape says what happens (`●` works, `◆`
  waits for you, `✓` ended well, `✗` failed, `≈` a background process lives, `⊘` unavailable,
  `◌` connecting); its color whether it needs you (`warning`, `error`, `success`: yes; `accent`:
  work goes on; `muted`: lives in the background; `dim`: unavailable); the name what it is (`@` a
  subagent); the name's color a session's mode — a subagent's its own; a command's the text's. A `✓` or
  `✗` goes once seen.
- A command chosen among the items shows its heading and output down to the window's bottom, with
  nothing of the chat under it: `↑`/`↓`, `pgup`/`pgdn` and `ctrl+home`/`end` scroll it, `esc` goes
  back to the session ([keys.md](keys.md#a-commands-output)); a question of the session takes the
  editor's place over it. A subagent chosen among the items is a session shown as any other, under a
  line naming it: the run over its field, its mode's color and its footer (its model, its context)
  are its own; what is written in the field goes to it through the session that runs it, and `esc`
  stops it there.
- The strip takes no keyboard: global keys reach its rows ([keys.md](keys.md#global)) —
  `ctrl+↑`/`↓` the sessions, `ctrl+shift+↑`/`↓` move the session, `ctrl+pgup`/`pgdn` its tasks
  and subagents, `ctrl+shift+pgup`/`pgdn` the hubs. A click opens a row, the middle button closes a
  tab, the pointer lights a row up; a session's row drags to another place (the app). On a screen too narrow
  for it the app's `Sessions` button brings it over the screen.
- `ctrl+n` (or `+ new`) chooses the new session's folder in the chat zone, by typing alone: the
  folders of the operator's recent sessions (newest first; subagents' sessions are not among them)
  under `folder ⇒`, which browses the hub's folders.
  Typing filters, `↑`/`↓` choose, `→` opens a folder (its `· this folder` chosen: `enter` starts
  there at once), `←` goes up (back on the folder left), `/` opens the best match (`har/cr/`
  walks down), `~` or `/` first browse from the home or the root, `enter` starts the session there,
  `esc` cancels; a leading dot shows hidden folders. A session without a message is the window's
  alone and leaves nothing when closed; its first message makes it one of your tabs everywhere.
- `harness` reopens the window as it was (no tabs: the folder choice); `harness <dir>` (`.` for
  here) opens a new session in it.
- `ctrl+\` opens the harness panel on the right where it was left in this window: its last tab, on
  that tab's row (the first time, on `madness`); `/panel <row>` on any row, a click on a line over
  the field that names one too. Its tabs ([keys](keys.md#the-panel)), by `←`/`→` (but in a field)
  and by a click, each on its own row: the one the cursor was on there (gone: the first of its
  section; that gone too: the tab's first). The tab bar is no row: `↑`/`↓` go round the open
  tab's rows.
  - SESSION — MODE (madness — a switch that keeps the panel open; new sessions start with the last
    choice) and SESSION (its name — a field that takes typing as soon as it is selected and names
    the session as you type, no enter);
  - UI, this client's own settings ([settings.md](settings.md#interface-settings)) — THEME (a radio
    row for each theme); DIAGRAMS (Mermaid blocks `off` as code, `final` when the reply ends,
    `streaming` while streaming; `as images` in the TUI; `with source`); IMAGES, the TUI's (`images`,
    `image width` in cells); FONTS, the app's (`chat font`, `panels font`, each opening the list of
    families, then of sizes); WINDOW (`notifications` in the web app, `scroll margin` and
    `scroll margin ↔`, `keys...` — /cfg:keys); PREFETCH (`all` every session, `tabs` open tabs,
    `off` what is shown); UI ADVANCED, the TUI's (`code indent` in spaces, `output padding`);
    CLIENT LOG (its level, a radio row each, and `log days`). A section a client has no row of is
    not there;
  - HUB, the active session's hub — keep awake (the hub's machine kept from idle sleep while one of
    its agents works, `held` while it does, dim `unavailable` where its machine cannot), command
    logs days (how long the logs of its agents' commands and tasks are kept, 30 when empty;
    [data.md](data.md#logs)), logs, restart hub; LENDING — a row for each MCP server of this machine, by its name (the browser, the
    desktop, your `mcp.json`'s): lent to that hub when it is another machine's, every one on until
    switched off, a new one at once ([browser.md](browser.md#a-session-on-another-machine)); dim
    with why: `local` every row of this machine's own hub, `never lent` a server with `lend: false`
    or reached by its URL, `off here` one turned off on this machine; `nothing to lend` when it has
    none; PROVIDERS PROXY ([proxy.md](proxy.md)); NETWORK and DEVICES ([hub.md](hub.md)); MAGIC
    CONTEXT; PERMISSIONS, only
    when the hub runs on macOS — Harness.app's there, a row each, its state on the right: `✓ granted`
    green, `✗ denied` red, `✗ not granted` orange, `· not asked` and `? unknown` dim, why under it;
    `enter` asks for it on the hub's machine, macOS's question or its System Settings pane
    (`System Settings opened on <machine>` under the row); checked again as the tab opens
    ([install.md](install.md#permissions)); ADVANCED —
    `lsp`, the agents' language servers (the `lsp_*` tools), off until turned on, from each
    session's next run, and `thinking titles`, Claude's thinking as titles, on until turned off,
    from each session's next request ([settings.md](settings.md));
  - UPDATE — dependencies, the hub's update in its configuration: its phases, the switch red when
    ready, cancel, rollback ([install.md](install.md#updating-harness)); the tab takes the colour
    of the line over the field while the update waits for you: orange ready for its switch, red
    failed.

  The panel is never narrower than 32 columns of its font, in every client, and no row is wider;
  what a value does not say (the way the proxy goes, why it fails) is under its row, whole. A
  field of the hub's or of the UI tab applies with `enter` (empty, a setting of UI takes its default
  again; a wrong value is refused, why under it); left without it, it has its value again. A radio row marks
  the chosen `●`, the others `○`. A row that cannot
  change now is never hidden: it is dim, noted why (`no session`, `system`, `project`), and `enter`
  on it says more.
- MAGIC CONTEXT sets harness's own magic-context in `~/.harness/magic-context/magic-context.jsonc`
  on the session's hub (apart from any other magic-context there; its comments are kept), which
  keeps the context alone — live compaction, without memory, dreamer, smart notes or embeddings:
  `historian` — the model that summarizes old history (from the models' list, at once); while
  nobody chose one, harness takes the junior model of the first provider you signed in to (Claude
  Haiku, GPT Luna, Gemini Flash-Lite, …), at the level `low`, and says so. A model the project's
  `.cortexkit/magic-context.jsonc` has is the project's: marked `project` and dim.
- Lists in the editor's place (`ctrl+l` models, sessions, `/tree`, the fonts) name each key in
  their hint line; the model list has Favorites (pi's `enabledModels`) and All, `tab` switches;
  every row has its thinking level (`←`/`→`, or a click on `‹`/`›`) and its star (`space`, or
  a click on it) ([models.md](../extending/models.md#the-model-list)).
- A window shows a session (its transcript and the message field) or the choice of a new session's
  folder, never a field without a session: closing the last tab, or starting without tabs, opens
  the choice; `esc` there goes back to a session if there is one.
- Every dialog in the field's place — a question, an edit to approve, a login, a secret, a list,
  a hub's devices, an extension's component — has one frame: a line in the theme's border color with its
  title above, one below, nothing on the sides. Completion of `/commands` and `@files` shows above
  the field, which keeps the keyboard, under one such line naming it.
- The message field is the same in the TUI and the app: the mode's color above and below it, no
  sides; enter a new line, `ctrl+enter` sends; words by `ctrl+←/→` and
  `ctrl+backspace/delete`, `ctrl+z` undoes a word, a deletion or a paste; `↑` on the first
  line (empty, or the cursor at its start) brings back the tab's sent messages, `↓` goes back; a
  paste over 10 lines or 1000 characters goes to the session as a file among its attachments, its
  path into the field (the field's text is the whole message, the same in the prompt editor and on
  every device; a large text in the message itself is written in the prompt editor); in a completion `↑↓` choose, `tab` puts in (alone: a path), `enter` puts in and sends
  a command's name, `esc` closes. The app's field is native (input methods, the system keyboard);
  where there is no keyboard its line has the attach and send buttons, and the microphone's
  wherever there is one.
- The cursor of the message field keeps `ui.scrollOff.vertical` lines (2) above and below it, of a
  single-line field `ui.scrollOff.horizontal` characters (10) on either side, while the text goes
  on; at the text's ends it comes to the edge.
- What scrolls in a browser (the transcript, a task's output, the strip's lists, dialogs, a
  completion) has a thin thumb in the theme's `scrollbarThumb`, half transparent, over a lane at
  the right edge the text keeps free: it never covers a row and never changes the width; it is
  there while there is something to scroll, stronger under the pointer; dragged it scrolls, a
  press beside it pages. The page's own controls are dark or light as the theme is.

## Files, voice, logs

- A file an agent shows (`display_file`) is in the transcript — a text or a picture as it is, any
  other file as a card (its name, size, type and path on the hub) — with its actions under it: in a
  browser `open` (a tab of its own), `save` and `hub path` (the path copied); on a phone `save` (the
  share sheet, which opens it in another app too) and `hub path`. The file comes from the session's
  hub, in pieces, only when an action takes it; a file changed there since it was shown is taken as
  it is now, and its row says `changed since shown` (one gone: `not on the hub`). `/files` lists
  the session's files with the same actions.
- `+` next to the editor picks files (and dropping them on the window does the same): they go to
  the session's hub (`~/.harness/hub/attachments/<session>/`) and into the message as `@path`.
- `●` records a voice message; the session's hub transcribes it with its user's OpenAI login
  (`gpt-4o-transcribe`; `/login` there first) and the text goes into the message.
- The panel (`ctrl+\`) has the logs of the hub you came in through.

## The session's terminal

ctrl+/ shows a terminal over the main area: a shell (the hub user's `$SHELL`) in the session's
directory on the session's hub, the same one the TUI shows for that session (`terminal_open`).
Its first show starts it; hidden, it runs on, and showing it again brings its screen as it is now.
While it is shown every key is the shell's but its way out, ctrl+/ (the panel's, the tabs'
and the rest go to the shell); pasting goes to it. When the shell exits, enter starts another. On a phone the status line's
`terminal` button shows it, with a strip of keys (↑ ↓ ⏎ esc tab ctrl+c) and a field for typing.

## A task in a terminal

A task the agent runs in a terminal of its own (`task_start { command: { terminal } }`) shows its live
screen in the task's view, in the same frame as the session's terminal, at the task's own size (the
window never changes it; the model does): its title names the task, its size and the key that takes
it over. ↑ ↓ scroll its history and esc goes back to the session. ctrl+/ or a click on it takes it
over: the frame turns to the accent colour and every key and click is the program's (the clicks
in the encoding the program asked for) but ctrl+/, which gives it back. The model is not told the
operator typed: it sees the screen.

## The prompt editor

ctrl+g writes the message in an editor in the same frame as the terminal: the hub runs
`$HARNESS_EDITOR` (set where the hub runs; a command with arguments is fine) or the bundle's
`micro` on a file with the draft, in the session's directory. Every key is the editor's; ctrl+g
again does nothing; while it is open no window's field takes typing (they say the message is in the
editor); when the editor exits, the file's text is the draft — on the hub, so every device has it.

## What the browser adds

- The page title and icon show `◆ N` while N sessions wait for you.
- The address names the active session and its item (`#/<hub>/<session>[/<item>]`):
  bookmarks and back/forward move between them.
- Files dropped on the window or pasted (images) go to the session's hub
  (`~/.harness/hub/attachments/<session>/`) and into the message as `@path`; the draft naming them
  lasts across restarts and devices. The platform's own paste (`cmd+v` on a Mac, `ctrl+v`
  elsewhere) is the browser's; harness's paste key (`ctrl+v` on a Mac, `alt+v` everywhere) reads
  the clipboard itself — a picture as a file, text as the browser's paste (a large one kept as a
  file, its path in the message); a browser that keeps the clipboard says so.
- Notifications (off by default, the panel's UI tab) when a session starts waiting or finishes and the
  window is not in front.
- The strip's width changes by dragging its edge (`ui.panes`); tabs reorder by dragging (for
  every client of yours): dropped onto a session, it takes its place; onto a separator, it goes
  first into the block below; onto `+ new`, last into the first block, where a new session goes;
  below the list, into the empty space under it, it makes a new block at the end (separators
  themselves are not dragged). Tabs
  close with the middle button, and have a context menu (right
  click; a long press on touch): close, stop the run, copy the id. Items have one too (stop a
  task, copy the id); hovering a row shows its hub, directory and state.
- Changes show as removed and added lines, side by side on a wide window; images enlarge on a
  press.

## Settings

The panel's UI tab in the app has the theme (shared with the TUI), the fonts of its two zones —
`ui.font.chat` (transcript and editor) and `ui.font.chrome` (strips, lists, footer, dialogs), each
JetBrains Mono, Iosevka Term, Terminus or the system's monospace font with a size; unset, Terminus
22, or 16 on a window too narrow for the strip at 22 — and the notifications. They live in your settings on the hub you came in through
([settings.md](settings.md)), so every app of yours looks the same.

## On a phone

Phones type into extensions' terminal components (`ctx.ui.custom()`) through a strip of keys and
a field; their mouse is a tap.
