# harness

<img src="nix/icon/harness.svg" alt="" width="96" align="right">

A multi-session coding agent platform on [pi](https://github.com/earendil-works/pi), distributed as
a Nix bundle. A user's hub runs their agents — pi sessions with the harness extension — on its
machine and serves the user's devices; the full-screen TUI (`harness`) works with sessions on
this machine's hub and on other machines' hubs at once. The documents start at [docs/index.md](docs/index.md).

On PATH: `harness`, `harness-dev`, `pnpm`, `cage`, `lightpanda`, `playwright-mcp`,
`chrome-devtools-mcp` (telemetry off by default), and the runtimes `node`, `npm`, `npx`, `bun`,
`bunx` at a low priority (your own node or bun wins). Agents also have `ffmpeg`, `ffprobe`,
`exiftool` and the documents tools (`harness-python` with the office and PDF libraries, `pandoc`)
on their PATH, not on yours, and in a desktop bundle `agent-desktop`, the desktop of this machine
(bundled tools: see Install). The bundled MCP servers:
`lightpanda` (search and reading), `browser` (a real Chromium through Patchright for logins and
bot checks; Chromium from cache.nixos.org on Linux, Google Chrome from Google on macOS),
`playwright` and `chromium-devtools` (your own browser; registered disabled, enable them in
`/mcp`), `desktop` (apps' windows on this machine through agent-desktop, with its own skill:
[docs/extending/tools.md](docs/extending/tools.md#the-desktop-of-this-machine)). The browser you work in with the models (`/browser`, `harness browser run`), and a
session on another machine working in this one's: [docs/operations/browser.md](docs/operations/browser.md).
`git review` reviews a branch in the working copy — its commits staged, your fixes committed on top
without leaving the review: [docs/operations/git-review.md](docs/operations/git-review.md).
The shells' completions of `harness` (bash, zsh, fish) come with the package
(`harness completions <shell>` prints one to install by hand).

The **Harness** app comes with it, among your apps (`~/Applications/Harness.app` on macOS, a menu
entry `harness.desktop` on Linux, placed at the install and kept current by the hub): `harness` in
the bundle's kitty with harness's own configuration — Terminus, the Deep colors, its new windows
running harness, its tabs and splits your own shell; your own kitty and its configuration are
not touched. On Linux it brings Mesa: the host's drivers on NixOS, else Mesa's own (software
where it has no driver for the GPU). `harness-open [DIR...]` opens it from a terminal; on macOS
right-click a folder → **Harness** does the same (`harness-setup` installs the Finder item,
`~/Library/Services/Harness.workflow`), and `kitty`, `kitten` are on PATH.

## For agents

To install harness for a user, follow
[install/SKILL.md](https://raw.githubusercontent.com/thearchitect/harness/master/install/SKILL.md).

## Install

```bash
curl -fsSL https://raw.githubusercontent.com/thearchitect/harness/master/install.sh | bash
```

It installs Nix first if needed (after asking), then makes your machine's configuration:
`~/.config/home-manager`, one git repository (home-manager) with harness in it, which harness's
agents change for you declaratively (their `system-config` skill; your decisions in its
`AGENTS.md`). Run again, it updates harness there; the panel's update does the same. Already
configuring your machine with Nix (home-manager, nix-darwin, NixOS)? It changes nothing and prints
what to add: [docs/operations/install.md](docs/operations/install.md). Windows: in WSL2,
[docs/operations/windows.md](docs/operations/windows.md).

The package is configured in `home.nix`. It chooses the mode of each bundled tool with `bundled` (unlisted tools keep their
defaults): `"none"` leaves it out, `"hidden"` puts it on the agents' PATH only (appended, so your
own or a project's version wins), `"path"` also on yours at a low priority.

| tool | executables | default | modes |
|---|---|---|---|
| `node` | `node`, `npm`, `npx` | `path` | `hidden`, `path` |
| `bun` | `bun`, `bunx` | `path` | `hidden`, `path` |
| `ffmpeg` | `ffmpeg`, `ffprobe` (ffmpeg-headless) | `hidden` | `hidden`, `path` |
| `exiftool` | `exiftool` | `hidden` | `hidden`, `path` |
| `documents` | `harness-python` (Python with python-docx, openpyxl, python-pptx, pypdf, pdfplumber, weasyprint), `pandoc`; fonts DejaVu and Liberation; the `documents` skill comes with it. Not in it: LibreOffice, OCR, pandas, matplotlib | `hidden` | `none`, `hidden`, `path` |
| `agent-desktop` | `agent-desktop` (its helper beside it); the MCP server `desktop` and its skill `agent-desktop` come with it | `hidden` (`none` without `desktop`) | `none`, `hidden`, `path` (only `none` without `desktop`) |
| `go` | `go`, `gofmt` | `none` | `none`, `hidden`, `path` |
| `rust` | `rustc`, `rustdoc`, `cargo`, clippy, rustfmt, `cc`, `c++` (rustc's linker) | `none` | `none`, `hidden`, `path` |
| `tele` | `tele`, a Telegram client in the terminal, for you | `path` (`none` without `desktop`) | `none`, `path` (only `none` without `desktop`) |

telegram-mcp, the agents' Telegram MCP server, comes in every bundle and is on no PATH: harness
runs it itself once Telegram is set up.

```nix
(harness.packages.${pkgs.stdenv.hostPlatform.system}.default.override {
  bundled = { go = "path"; rust = "hidden"; ffmpeg = "path"; };
  # your packages for harness alone: on its agents' PATH, not on yours
  agentPackages = [ pkgs.libreoffice ];
  # bundled skills turned off
  skills = { system-config = false; };
})
```

Hubs as services: [docs/operations/nixos.md](docs/operations/nixos.md); a hub on Fly.io:
[docs/operations/fly.md](docs/operations/fly.md). Upgrade: the panel's update or `harness update`
(bump, build, then a switch you confirm; a rollback after it) wherever the configuration declares
how — the installer's does; in a configuration of your own, declare it or update its harness input
and rebuild ([install.md](docs/operations/install.md#updating-harness)). A window and every
hub it is connected to tell over the field what is new for their own harness, checked at start and
every hour, until it is no longer so: another bundle installed than the one running (start it
again: the window, or `restart hub` in the panel), or master's new commits. Host settings: `HARNESS_BROWSER` (your own Chrome/Chromium for `browser` and
playwright), `HARNESS_BROWSER_USER_DATA_DIR` (its profile for chromium-devtools), `HARNESS_HOME`
(instead of `~/.harness`), `HARNESS_UPDATE_CHECK=off` (the window and the hub ask nothing: neither
GitHub nor the installed harness).

## Using it

- `harness` opens the TUI in the current directory: tabs of open sessions on the left, the active
  session in the middle, its background tasks and subagents on the right. A new session shows the
  client's keys and commands, and what the session loaded (extensions, packages, skills, MCP
  servers, context files), each with where it comes from: harness, the user, the project or a
  package; the session keeps that record, and later shows only what changed. Every project is
  trusted; this is what to look at. A message plans; a message starting with `!` builds.
  ctrl+enter sends, enter breaks the line; pgup/pgdn
  turn the transcript's pages from the field, ctrl+home/end (⌘↑/↓ on a Mac) go to its beginning
  and end. Every key of the workbench works with ctrl and with alt alike (where one does not reach
  harness — a browser keeps ctrl+n — the other does): N a new session, O an existing one of this
  hub, D closes the tab (its agent keeps running), ↑/↓ the sessions, shift+↑/↓ move the session,
  pgup/pgdn the session's tasks and subagents, shift+pgup/pgdn the hubs, U the messages queued
  while the model works back into the field (esc, stopping the run, brings them back too; a click
  on the queue as well), \
  the panel, / a terminal in the session's directory on its hub (the shell runs on while hidden),
  G writes the message in an editor in the same frame (`$HARNESS_EDITOR`, else the bundle's micro;
  its exit puts the text back, from any client), F searches the session (in the field's place: ↑
  older, ↓ newer, enter stays at the match, esc goes back), L chooses the model, E expands tool
  output, V pastes (text or a picture), Q quits. The message is edited by arrows, home/end,
  ctrl+←/→, backspace and delete (ctrl: words), ctrl+z undo; a key is the character it types, or
  its place where that names no key, so they work in any keyboard layout. One mode owns the keyboard at a time: the chat, a dialog, the
  panel or the strip, or a terminal (every key is its own but ctrl+/). `/cfg:keys` gives an action
  more keys, a press on its row each (`keys.<action>` in the client's settings:
  [docs/operations/settings.md](docs/operations/settings.md#interface-settings)); every key:
  [docs/operations/keys.md](docs/operations/keys.md).
- Sessions live on their hub: closing the TUI leaves a hub started as a service (and its
  agents) running; reopening shows everything again. Every client of a user sees the same tabs.
- Other machines: `harness connect ssh://user@host` (their hub over SSH) or a pairing link from
  the panel's HUB tab there (browsers and phones too, behind a TLS proxy): [docs/operations/hub.md](docs/operations/hub.md).
- Provider accounts: `/login` in any client (the login runs on the session's hub; its steps show in
  the editor's place: open the sign-in link in this machine's browser or copy it, ← goes back a
  step, esc cancels). MCP servers: `/mcp`; the interface's settings: the panel's UI tab; pi packages: `/packages`.

## Code intelligence

The extension drives the bundle's language servers itself — TypeScript 7 (`tsc --lsp`, for
TypeScript and JavaScript), gopls and rust-analyzer — and gives the model one set of tools over
them: `lsp_definition`, `lsp_type_definition`, `lsp_implementations`, `lsp_references`,
`lsp_hover`, `lsp_symbols`, `lsp_call_hierarchy`, `lsp_type_hierarchy`, `lsp_diagnostics`,
`lsp_code_actions`, `lsp_workspace` and `lsp_refactor` (renames, moves, code actions, exact
edits; reviewed once by the gate). The workspace is the git repository of the session: every
TypeScript project, Go module and Cargo workspace in it. Before each request the servers hear
about every file changed on disk; anything that fails is an error, never a partial answer.
Sources: `packages/extension/src/tools/lsp/`.

## Project tree

`project_tree` gives the model a project's layout in two steps: without arguments the whole
directory tree with file counts and the first line of each directory's `.dirinfo.md`, then `path`
with `files: true` for the files of a subtree. It honors `.ignore`, `.gitignore` and the
repository's `info/exclude` like fd and ripgrep.

## Banners

`banner` puts a banner (a text in a figlet font's large letters) into a file in place of the
`@banner` marker the model writes, under a source line it draws the banner again or removes it
by; the model never types or reads a banner. `harness banner` draws the same on stdout. Fonts,
frames and licences: [docs/operations/banners.md](docs/operations/banners.md).

## Development

```bash
nix develop                         # harness-dev, harness-test, node, the tests' toolchains
harness-dev                         # the bundle running this checkout (restart after edits)
HARNESS_APP_WEB=$(nix build --no-link --print-out-paths .#appWeb) harness-dev   # and serving its web app
nix/check.sh [test files…]          # type check and tests from the checkout
harness-test [unit|integration|gallery|up …]   # the test harness (docs/extending/testkit.md)
nix develop --command nix flake check          # before every commit (AGENTS.md)
```

The sources are TypeScript that node runs as it is (types stripped); the bundle builds its process
entries into `dist/` (`nix/dist.ts`, AGENTS.md). npm dependencies come from
`nix/npm` (never edit its lock by hand); the checkout's `node_modules` is a symlink to the
bundle's. The plan of the platform and its progress: `plans/harness-platform-plan.md`.

## TODO

Deliberately postponed:

- Native push notifications: APNs (iOS) and FCM (Android) through our push relay (`harness relay`
  role) deployed on Fly; hubs send through it with per-device handles bound to the hub key.
- End-to-end encrypted push payloads: the hub encrypts for the device key, the iOS Notification
  Service Extension and the Android FCM data-message handler decrypt; the relay, Apple and Google
  see only ciphertext.
- Native desktop on React Native (Linux, macOS, Windows) once the desktop platforms of RN mature;
  until then the desktop runs the web build in a native window (`harness app`).

Waiting on upstream:

- TypeScript refactorings in TypeScript 7. The native language server (`tsc --lsp`) has no
  refactorings yet (extract function/constant/variable, move to file, infer return type). When
  typescript-go ports them they arrive as code actions (`refactor.*`) through `lsp_code_actions` and
  the `codeAction` operation of `lsp_refactor`; check that it handles their interactive arguments
  (move to file needs a target file).

## License

[MIT](LICENSE)
