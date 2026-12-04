# Keys

The same keys in every client — the TUI, the app, a browser — on macOS and Linux, in any keyboard
layout: a key is named by its place on the keyboard, not by the character it types. A new session
shows them (with the client's commands) at its start.

Every global key works with Ctrl and with Alt alike (Option on a Mac): where one does not reach
harness (a browser keeps Ctrl+N, macOS keeps Ctrl+↑ for Mission Control), the other does. The keys
are listed with Ctrl alone.

## Global

In the chat, a dialog and the panel; a terminal and the prompt editor take every key but their own
way out.

| Key | What it does |
|---|---|
| Ctrl+N | New session |
| Ctrl+O | Open a session of this hub |
| Ctrl+D | Close the tab (its agent keeps running) |
| Ctrl+↓ / Ctrl+↑ | Next / previous session |
| Ctrl+Shift+↓ / ↑ | Next / previous task or subagent of the session |
| Ctrl+S | The keyboard into the strip (sessions, tasks) |
| Ctrl+L | Choose the model |
| Ctrl+R | Reload what the session loaded |
| Ctrl+U | The queued messages back into the field |
| Ctrl+E | Expand tool output |
| Ctrl+F | Search the session |
| Ctrl+G | Write the message in an editor |
| Ctrl+/ | The session's terminal |
| Ctrl+\ | The panel |
| Ctrl+V | Paste: text, or a picture from the clipboard |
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

## Lists

Lists in the field's place: models, sessions, the tree, settings, logins.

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

## Another key for an action

A client's settings may give a global action another key (`keys.<action>`,
[settings.md](settings.md#interface-settings)), still taken with Ctrl and with Alt.

## What harness receives: `harness keys`

`harness keys` shows, key by key, what this terminal sends — the bytes, the key's name as a window
reads it, and what the chat does with it (an action, editing, or nothing). It puts the terminal in a
window's modes (the kitty keyboard protocol, bracketed paste), so what arrives here arrives in a
window on the same stack (terminal, multiplexer). Ctrl+C twice ends it. `harness keys --list` lists
the keys harness expects (`--json`: one JSON object a line).
