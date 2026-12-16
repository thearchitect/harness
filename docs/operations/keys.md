# Keys

The same keys in every client — the TUI, the app, a browser — on macOS and Linux, in any keyboard
layout ([In any layout](#in-any-layout)). A new session shows them (with the client's commands) at
its start; Ctrl+H (`/help`) shows them again, with what the session loaded, and harness's
documents.

Every global key works with Ctrl and with Alt alike (Option on a Mac): where one does not reach
harness (a browser keeps Ctrl+N, macOS keeps Ctrl+↑ for Mission Control), the other does. The keys
are listed with Ctrl alone. On a Mac's own keyboard PgUp/PgDn are Fn+↑/↓ (and Home/End Fn+←/→):
Ctrl+PgDn is Fn+Ctrl+↓, which is not Mission Control's. The strip takes no keyboard: its rows are
reached by these keys, and by the pointer.

## Global

In the chat, a dialog and the panel; a terminal and the prompt editor take every key but their own
way out.

| Key | What it does |
|---|---|
| Ctrl+N | New session |
| Ctrl+O | Open a session of this hub |
| Ctrl+D | Close what is shown: the tab (its agent keeps running); on a task's view, stop the task — a command gets SIGTERM, and a second Ctrl+D while it still runs kills it (SIGKILL); a subagent stops with its tasks |
| Ctrl+↓ / Ctrl+↑ | Next / previous session |
| Ctrl+Shift+↓ / ↑ | Move the session down / up among its hub's |
| Ctrl+PgDn / Ctrl+PgUp | Next / previous task or subagent of the session |
| Ctrl+Shift+PgDn / PgUp | Next / previous hub, round, offline ones skipped (its last session opens) |
| Ctrl+L | Choose the model |
| Ctrl+R | Reload what the session loaded (a change of what it loaded reloads by itself) |
| Ctrl+U | The queued messages back into the field |
| Ctrl+E | Expand tool output |
| Ctrl+F | Search the session |
| Ctrl+G | Write the message in an editor |
| Ctrl+/ | The session's terminal |
| Ctrl+\ | The panel |
| Ctrl+V | Paste: text, or a picture from the clipboard |
| Ctrl+H | Help: the keys, the commands, what the session loaded; harness's documents |
| Ctrl+Q | Quit |

## Chat

| Key | What it does |
|---|---|
| Ctrl+Enter | Send |
| Enter | New line |
| Esc | Stop the run; close what is open (one level) |
| Shift+Tab | Next thinking level |
| PgUp / PgDn | The transcript a page up / down |
| Ctrl+Home / Ctrl+End | The transcript's beginning / its end, followed again |

## A command's output

A command chosen among the session's items shows its output alone, down to the window's bottom:
no field, nothing of the chat under it (the model writes to its input with `task_send`). Its keys
(a dialog's; global keys act as everywhere):

| Key | What it does |
|---|---|
| ↑ / ↓ | The output a line up / down |
| PgUp / PgDn | A page up / down |
| Ctrl+Home / Ctrl+End | Its beginning / its end, followed again |
| Esc | Back to the session |

## Editing

The message field and every single-line field.

| Key | What it does |
|---|---|
| ← → ↑ ↓ | Cursor |
| Home / End | Line start / end |
| Ctrl+← / Ctrl+→ | A word left / right |
| Backspace / Delete | Delete a character |
| Ctrl+Backspace / Ctrl+Delete | Delete a word |
| Ctrl+Z | Undo |

## In any layout

A key is the character it types: in Dvorak, Ctrl+N is the key that types N. Where that character
cannot name a key, the key is the one at its place on the keyboard (the PC-101 layout's key there):

- another script's letter: in a Russian layout Ctrl+N is Ctrl with the key that types a Cyrillic
  letter there, the key of N on a US keyboard;
- a character composed by a modifier: a Mac's Option+N (a dead ˜) is Alt+N;
- a non-US layout's punctuation at another punctuation's place: Russian – PC's key that types `.`
  is Ctrl+/ there, German's `-` too (its `/`, Shift+7, is Ctrl+/ as well).

A Latin letter or digit, and punctuation at a letter's place, are never taken by their place: in
Dvorak the key that types B is Ctrl+B, no key of harness, wherever Ctrl+N is on a US keyboard.

The place comes from the terminal (the kitty keyboard protocol's base layout key) or the browser.
Where the terminal does not tell it (zellij passes the protocol's first level only; a legacy Alt
sends the layout's character), harness guesses it: another script's letter by the standard layout
of its script (xkeyboard-config's), the punctuation non-US layouts have where the US one has `/` and
`\` (`. - = !` and `# * '`) as those. A guessed key is no key of its own: hints and the help do not
list it, `harness keys` marks it `(place guessed)`; in the session's terminal a guessed Alt is the
shell's (its Alt+. and Alt+-), Ctrl+/ still leaves it. A browser takes a Mac Option chord's character
from the layout it saw typing (and from `navigator.keyboard` where the browser has it); before
any typing there, Option goes by its place.

## Lists

Lists in the field's place: models, sessions, the tree, settings, logins, the help.

| Key | What it does |
|---|---|
| typing | Filter |
| ↑ ↓, PgUp PgDn | Select a row |
| Enter | Choose |
| Esc | Cancel |
| Tab | Favorites / All (models) |
| ← → | The row's thinking level (models) |
| Space | The row into the favorites or out (models) |
| Ctrl+Space | The row, at its level, the model new sessions start with (models): `◉` marks it; it is a favorite while it is the default |

## On a Mac

Without Home, End, PgUp and PgDn keys: Fn with the arrows. ⌘↑ and ⌘↓ go to the transcript's
beginning and end (in a browser always; in a terminal when it sends them as Ctrl+Home/End). A
terminal's ⌘V pastes text only; a picture from the clipboard is Ctrl+V.

## Your own keys: /cfg:keys

`/cfg:keys` (or `keys…` in `/settings`) lists the global actions in the field's place, each with
its keys as chips: its default first, then the client's own keys for it, then an empty slot. Under
them the commands: the client's (but those that are actions already, and those that need an
argument) and the active session's — its extensions', prompts' and skills', each with whose it is;
a command has no default. A command's key runs it without arguments in the active session (never
in a task chosen in the list; the message being written stays), as if typed; one the session does
not have is said, not sent. A command with keys that this session does not have stays listed,
marked `not in this session`, until its last key goes.

| Key | What it does |
|---|---|
| ↑ ↓ | Another action (its slot) |
| ← → | Another key of the action |
| a key with Ctrl or Alt | Set at once: on the slot it is added (a new slot follows), on an own key it replaces it, on the default it is added |
| Enter | The slot: another key |
| Backspace | The own key selected goes |
| Esc | Close |

Those keys alone are the dialog's; any other key is set. A key is set with Ctrl or Alt and the action
takes it with both (Ctrl+K and Alt+K alike); Shift is kept (Ctrl+Shift+K). It is read as every key
is ([In any layout](#in-any-layout)): in a Russian layout Ctrl with the key of K on a US keyboard is Ctrl+K.

A default stays: it is struck while another action's own key has it, and is the action's again
once that key goes there. A key another action has as its own moves here. Not set: a key without
Ctrl or Alt, Ctrl and Alt together, editing's and the chat's keys, Ctrl+Space (the model list's),
Ctrl+I, J, M and [ (Tab, a new line, Enter and Esc in a terminal without the kitty protocol). The
keys are this client's (`keys.<action>`, `keys./<command>`, [settings.md](settings.md#interface-settings)): every window
of it takes them at once. The app on a phone shows them and removes them by touch; a key is set from
a keyboard (the TUI or a browser).

## What harness receives: `harness keys`

`harness keys` shows, key by key, what this terminal sends — the bytes, the key's name as a window
reads it, and what the chat does with it (an action, editing, or nothing). It puts the terminal in a
window's modes (the kitty keyboard protocol, bracketed paste), so what arrives here arrives in a
window on the same stack (terminal, multiplexer). Ctrl+C twice ends it. `harness keys --list` lists
the keys harness expects (`--json`: one JSON object a line). `harness keys --check` asks for each
of them in turn (`Press: Ctrl+N — New session`), tells what came (`ok`, `got <another key>`, `nothing`) and
ends with the count of those not as expected (its exit code 1 then); `--wait <seconds>` is how
long it waits for each (5), `--skip <key>,<key>` leaves keys out (those the OS keeps), `--json`
gives each result as a line, `--out <file>` writes the results to a file as well (the terminal's
output stays the terminal's: redirected, its modes would not reach it). How to set a terminal up when a
key does not arrive: [environment.md](environment.md).

## The help: Ctrl+H

Ctrl+H (`/help`) opens a list in the field's place. Its first row prints the keys, the commands
and what the session loaded (as the session last recorded it) at the transcript's end; the others
are harness's documents of the session's hub, `index.md` first, each printed there as Markdown. A
click on a link to another document prints that one too. What the help prints is the window's
own: not in the session, never the model's, gone when the window closes. In a terminal without the
kitty keyboard protocol Ctrl+Backspace sends Ctrl+H's byte: there Alt+Backspace deletes a word.
