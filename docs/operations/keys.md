# Keys

The same keys in every client — the TUI, the app, a browser — on macOS and Linux, in any keyboard
layout ([In any layout](#in-any-layout)). A new session shows them (with the client's commands) at
its start; ctrl+h (`/help`) shows them again, with what the session loaded, and harness's
documents.

Every global key works with ctrl and with alt alike (Option on a Mac): where one does not reach
harness (a browser keeps ctrl+n, macOS keeps ctrl+↑ for Mission Control), the other does. The keys
are listed with ctrl alone. On a Mac's own keyboard pgup/pgdn are fn+↑/↓ (and home/end fn+←/→):
ctrl+pgdn is fn+ctrl+↓, which is not Mission Control's. The strip takes no keyboard: its rows are
reached by these keys, and by the pointer. The footer's gate line ends with the panel's key as it
is now (`✻ [ctrl+\] for menu`, or the key `/cfg:keys` gave it).

## Global

In the chat, a dialog and the panel; a terminal and the prompt editor take every key but their own
way out.

| Key | What it does |
|---|---|
| ctrl+n | New session |
| ctrl+o | Open a session of this hub |
| ctrl+d | Close what is shown: the tab (its agent keeps running); on a task's view, stop the task — a command gets SIGTERM, and a second ctrl+d while it still runs kills it (SIGKILL); a subagent stops with its tasks |
| ctrl+↓ / ctrl+↑ | Next / previous session |
| ctrl+shift+↓ / ↑ | Move the session down / up among its hub's, a separator counting as a place: past the edge of its block into the next one; down from the very last, a new block of its own; never round |
| ctrl+pgdn / ctrl+pgup | Next / previous task or subagent of the session |
| ctrl+shift+pgdn / pgup | Next / previous hub, round, offline ones skipped (its last session opens) |
| ctrl+l | Choose the model |
| ctrl+r | Reload what the session loaded (a change of what it loaded reloads by itself) |
| ctrl+u | The queued messages back into the field |
| ctrl+e | Expand tool output |
| ctrl+f | Search the session |
| ctrl+g | Write the message in an editor |
| ctrl+/ | The session's terminal |
| ctrl+\ | [The panel](#the-panel), where it was left (the first time, on `madness`); again: closed |
| ctrl+b | This machine's browser (`/browser`): opened, or brought to the front |
| ctrl+v | Paste: text, or a picture from the clipboard |
| ctrl+h | Help: the keys, the commands, what the session loaded; harness's documents |
| ctrl+q | Quit |

## Chat

| Key | What it does |
|---|---|
| ctrl+enter | Send |
| enter | New line |
| esc | Stop the run; close what is open (one level) |
| shift+tab | Next thinking level |
| pgup / pgdn | The transcript a page up / down |
| ctrl+home / ctrl+end | The transcript's beginning / its end, followed again |

## A command's output

A command chosen among the session's items shows its output alone, down to the window's bottom:
no field, nothing of the chat under it (the model writes to its input with `task_send`). Its keys
(a dialog's; global keys act as everywhere):

| Key | What it does |
|---|---|
| ↑ / ↓ | The output a line up / down |
| pgup / pgdn | A page up / down |
| ctrl+home / ctrl+end | Its beginning / its end, followed again |
| esc | Back to the session |

## A file shown

A file an agent shows (`display_file`) has its actions under it, as small buttons the pointer
lights and a click takes: in the TUI `open` (by its default program), `save` (a copy into
`~/Downloads`), `folder`, `copy` (the file itself on the clipboard), `copy path` (the path of this
machine's copy) and `hub path` (its path on the session's hub); a file of this machine's hub is
taken where it is, with no `copy path`. By keyboard, `/files` lists the session's files, the last
shown first: enter chooses one, then its action; esc closes. The command takes a key of its own in
`/cfg:keys`.

## The panel

| Key | What it does |
|---|---|
| ← / → | The tab beside, round, on its own row (in a field they move its cursor) |
| ↑ / ↓ | The row above / below, round among the open tab's rows; the tab bar is no row |
| space / enter | Apply the row; in a field `enter` applies what is typed |
| esc, ctrl+\ | Close |

`/panel <row>` opens it on a row (`/panel proxy`, `/panel mc.historian`; the names complete), on
its tab wherever that is (`/panel instructions`: the session's set among the SESSION tab's).

Each tab keeps its own row while the window lives: `←`/`→` and a click on a tab open it on the
row the cursor was on there (gone: the first of its section; that gone too: the tab's first), and
opening on a row remembers it for its tab. `ctrl+\` (and `/panel` alone) opens the last tab on its
row; the first time in a window, on `madness`.

## Editing

The message field and every single-line field.

| Key | What it does |
|---|---|
| ← → ↑ ↓ | Cursor |
| home / end | Line start / end |
| ctrl+← / ctrl+→ | A word left / right |
| backspace / delete | Delete a character |
| ctrl+backspace / ctrl+delete | Delete a word |
| ctrl+z | Undo |

## In any layout

A key is the character it types: in Dvorak, ctrl+n is the key that types N. Where that character
cannot name a key, the key is the one at its place on the keyboard (the PC-101 layout's key there):

- another script's letter: in a Russian layout ctrl+n is ctrl with the key that types a Cyrillic
  letter there, the key of N on a US keyboard;
- a character composed by a modifier: a Mac's option+n (a dead ˜) is alt+n;
- a non-US layout's punctuation at another punctuation's place: Russian – PC's key that types `.`
  is ctrl+/ there, German's `-` too (its `/`, shift+7, is ctrl+/ as well).

A Latin letter or digit, and punctuation at a letter's place, are never taken by their place: in
Dvorak the key that types B is ctrl+b, no key of harness, wherever ctrl+n is on a US keyboard.

The place comes from the terminal (the kitty keyboard protocol's base layout key) or the browser.
Where the terminal does not tell it (zellij passes the protocol's first level only; a legacy alt
sends the layout's character), harness guesses it: another script's letter by the standard layout
of its script (xkeyboard-config's), the punctuation non-US layouts have where the US one has `/` and
`\` (`. - = !` and `# * '`) as those. A guessed key is no key of its own: hints and the help do not
list it, `harness keys` marks it `(place guessed)`; in the session's terminal a guessed alt is the
shell's (its alt+. and alt+-), ctrl+/ still leaves it. A browser takes a Mac Option chord's character
from the layout it saw typing (and from `navigator.keyboard` where the browser has it); before
any typing there, Option goes by its place.

## Lists

Lists in the field's place: models, sessions, the tree, settings, logins, the help.

| Key | What it does |
|---|---|
| typing | Filter |
| ↑ ↓, pgup pgdn | Select a row |
| enter | Choose |
| esc | Cancel |
| tab | Favorites / All (models) |
| ← → | The row's thinking level (models) |
| space | The row into the favorites or out (models) |
| ctrl+space | The row, at its level, the model new sessions start with (models): `◉` marks it; it is a favorite while it is the default |

## On a Mac

Without home, end, pgup and pgdn keys: Fn with the arrows. ⌘↑ and ⌘↓ go to the transcript's
beginning and end (in a browser always; in a terminal when it sends them as ctrl+home/end). A
terminal's ⌘V pastes text only; a picture from the clipboard is ctrl+v. The Harness app's own
keys (its windows, the shell's tabs and splits) take ctrl+shift+t, w, o, e, ← and → from harness:
[environment.md](environment.md#the-harness-app).

## Your own keys: /cfg:keys

`/cfg:keys` (or `keys...` on the panel's UI tab) lists the global actions in the field's place, each with
its keys as chips: its default first, then the client's own keys for it, then an empty slot. Under
them the commands: the client's (but those that are actions already, and those that need an
argument) and the active session's — its extensions', prompts' and skills', each with whose it is;
a command has no default. A command's key runs it without arguments (each row of the panel is there too, as `/panel <row>`: its key opens the panel on it) in the active session (never
in a task chosen in the list; the message being written stays), as if typed; one the session does
not have is said, not sent. A command with keys that this session does not have stays listed,
marked `not in this session`, until its last key goes.

| Key | What it does |
|---|---|
| ↑ ↓ | Another action (its slot) |
| ← → | Another key of the action |
| a key with ctrl or alt | Set at once: on the slot it is added (a new slot follows), on an own key it replaces it, on the default it is added |
| enter | The slot: another key |
| backspace | The own key selected goes |
| esc | Close |

Those keys alone are the dialog's; any other key is set. A key is set with ctrl or alt and the action
takes it with both (ctrl+k and alt+k alike); shift is kept (ctrl+shift+k). It is read as every key
is ([In any layout](#in-any-layout)): in a Russian layout ctrl with the key of K on a US keyboard is ctrl+k.

A default stays: it is struck while another action's own key has it, and is the action's again
once that key goes there. A key another action has as its own moves here. Not set: a key without
ctrl or alt, ctrl and alt together, editing's and the chat's keys, ctrl+space (the model list's),
ctrl+i, j, m and [ (tab, a new line, enter and esc in a terminal without the kitty protocol). The
keys are this client's (`keys.<action>`, `keys./<command>`, [settings.md](settings.md#interface-settings)): every window
of it takes them at once. The app on a phone shows them and removes them by touch; a key is set from
a keyboard (the TUI or a browser).

An extension's component (an MCP server's sign-in, an extension's own dialog) is drawn by the
agent with the default keys: its hints name them, and a key added here acts in it as its action's
default.

## What harness receives: `harness keys`

`harness keys` shows, key by key, what this terminal sends — the bytes, the key's name as a window
reads it, and what the chat does with it (an action, editing, or nothing). It puts the terminal in a
window's modes (the kitty keyboard protocol, bracketed paste), so what arrives here arrives in a
window on the same stack (terminal, multiplexer). ctrl+c twice ends it. `harness keys --list` lists
the keys harness expects (`--json`: one JSON object a line). `harness keys --check` asks for each
of them in turn (`Press: ctrl+n — New session`), tells what came (`ok`, `got <another key>`, `nothing`) and
ends with the count of those not as expected (its exit code 1 then); `--wait <seconds>` is how
long it waits for each (5), `--skip <key>,<key>` leaves keys out (those the OS keeps), `--json`
gives each result as a line, `--out <file>` writes the results to a file as well (the terminal's
output stays the terminal's: redirected, its modes would not reach it). How to set a terminal up when a
key does not arrive: [environment.md](environment.md).

## The help: ctrl+h

ctrl+h (`/help`) opens a list in the field's place. Its first row prints the keys, the commands
and what the session loaded (as the session last recorded it) at the transcript's end; the others
are harness's documents of the session's hub, `index.md` first, each printed there as Markdown. A
click on a link to another document prints that one too. What the help prints is the window's
own: not in the session, never the model's, gone when the window closes. In a terminal without the
kitty keyboard protocol ctrl+backspace sends ctrl+h's byte: there alt+backspace deletes a word.
