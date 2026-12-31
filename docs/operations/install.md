# Installing harness

harness is delivered through Nix (flakes) for x86_64 and aarch64 Linux and Apple Silicon macOS;
on Windows, the Linux bundle in WSL2 ([windows.md](windows.md)).
It is kept by a flake of your own: it pins the version (`flake.lock`), says how harness is
configured (the bundled tools' modes, your packages for harness, its skills) and makes an upgrade
and its rollback one command each.

## The installer: your machine's configuration

`install.sh` (the [README](../../README.md#install)) makes that flake for you:
`~/.config/home-manager`, a git repository from the template `github:thearchitect/harness#config`
(`templates/config/`):

- `flake.nix` — nixpkgs (unstable), home-manager, harness; `homeConfigurations.<user>` for this
  machine (`machine.nix`: the user, home and system the installer wrote);
- `home.nix` — harness with its settings, home-manager itself, `nix.gc` weekly and the store's
  optimisation;
- `AGENTS.md` — the decisions you make, kept by harness's agents: they change this configuration
  for you, declaratively (the `system-config` skill), never the machine by hand.

It applies it (files of yours it takes over are kept as `*.backup`) and commits. Run again, it
updates harness there (`nix flake update harness` and a switch; nothing committed: the lock is
yours to commit). The template's harness declares its update (`update =
harness.lib.update.homeManager { … }`), so the panel's update and `harness update` work there
([Updating harness](#updating-harness)). Going back: the panel's `rollback`, `harness update
rollback`, or `home-manager switch --rollback`.

The installer knows its configuration by the template's first line (`# harness: config
template`). A Nix configuration of yours that it did not make — `~/.config/home-manager`,
`/etc/nix-darwin`, NixOS — it does not touch: it prints the two lines to add there and exits 3.
An earlier install (harness in the Nix profile) is replaced by the configuration's; an earlier
`~/.config/harness` flake is left for you to carry its settings into `home.nix`.

## A flake of your own

Rules for every flake that installs harness:

- `inputs.harness.url = "github:thearchitect/harness";` and **no**
  `inputs.harness.inputs.nixpkgs.follows`: harness pins its own nixpkgs, with which its browser,
  Claude Code and tools are checked; another nixpkgs rebuilds the bundle into a combination nobody
  checked.
- The package is `harness.packages.${system}.default`, configured with `.override`:
  - `bundled = { <tool> = "none" | "hidden" | "path"; }`: the mode of each bundled tool (the table
    in the [README](../../README.md#install)); `hidden` puts it on the agents' PATH only;
    `agent-desktop = "none"` takes the desktop of this machine from the agents, with its MCP server
    `desktop` and its skill ([the desktop](../extending/tools.md#the-desktop-of-this-machine));
    telegram-mcp, the agents' Telegram MCP server, is in every bundle, on no PATH: harness runs it
    once Telegram is set up;
  - `agentPackages = [ … ]`: your own packages for harness alone, from your nixpkgs: their programs
    are on the PATH of harness (its hub, its agents, their commands and terminals), at its end, and
    never on yours; the agents are told which they are. `pkgs.libreoffice` makes the `documents`
    skill convert office documents as they look.
  - `desktop = false`: a server's bundle, without the Harness app (kitty, on Linux Mesa)
    and agent-desktop (its only mode is `none`);
  - `skills = { system-config = false; }`: bundled skills turned off
    ([skills](../extending/skills.md)); a name the bundle has not fails the evaluation;
  - `update = { dir; bump; build; switch; lock?; stage?; }`: how this configuration updates
    harness in it, for the panel's update and `harness update` ([Updating harness](#updating-harness));
    none: harness offers no update, the configuration updates it its own way.
- On macOS, `harness-setup` after each switch (a remote one too) places and signs the Harness app
  and installs the Finder item; on Linux `harness __apps` places the app's menu entry. The hub does
  it at each start too.

## Updating harness

Nix does not record which flake installed a package, so the configuration says how harness is
updated in it: the package's `update`, a recipe of three commands run in its directory `dir`, in
three phases.

1. `bump` — harness to the newest in the configuration (`nix flake update harness`). The
   configuration's lock (`lock`, default `<dir>/flake.lock`) is kept first.
2. `build` — the configuration built; nothing running changes. With `stage = true` the directory's
   files are added to git first where it is a repository (a flake sees only what git tracks);
   harness never commits. The last line of its output is what was built.
3. `switch` — that applied (it gets it as `$HARNESS_UPDATE_BUILT`): the hub and every harness
   window of the machine restart.

Ready recipes, `harness.lib.update` (`nix/update-recipes.nix`), each `stage = true`:

| Recipe | Builds | Switches |
|---|---|---|
| `homeManager { flake; user; }` | `homeConfigurations."<user>".activationPackage` | its `activate`, as you |
| `nixos { flake; host; }` | `nixosConfigurations.<host>.config.system.build.toplevel` | the system profile and `switch-to-configuration switch`, by `sudo` |
| `darwin { flake; host; }` | `darwinConfigurations.<host>.system` | the system profile and `activate`, by `sudo` |

```nix
harness.packages.${system}.default.override {
  update = harness.lib.update.homeManager { flake = "/home/you/.config/home-manager"; user = "you"; };
}
```

A recipe of your own is any three commands (`ops bump harness`, `ops build`, `ops switch`).

The panel's UPDATE tab (`/panel update`) is the hub's update (the hub of the shown session):
`update` starts bump and build in the background, the agents working meanwhile; the phases show as
they go (`✓`, `◐` with the build's derivations, `✗` — `enter` shows why); `● switch`, red when the
build is ready, asks first (the working agents it stops), stops the hub's agents and applies it —
in the window's own terminal when the hub is that window's machine's (`sudo` asks there), else by
the hub apart from itself, where a password cannot be asked. Before the switch `cancel` puts the
lock back; after it `rollback` builds and switches to the lock it had. The line over the field
follows an update underway (building, ready, failed), and the UPDATE tab takes its colour while it
waits for you (ready, failed). Nothing updates by itself.

An update harness was updated past another way (its configuration bumped and switched by hand, or
by another tool) is superseded: it was bumped from another revision than the one the hub runs, so
its switch would take harness back. It waits for nothing — no line over the field, no colour of
the tab, no switch — and the hub removes its state when it starts, logging `update_superseded`
with both revisions (`from`, `running`). An update one of whose processes still runs, a switched
one (its rollback) and a hub whose version is no commit (a build of a working tree) are left as
they are.

An update whose bump finds the revision harness runs ends there: nothing is built, the lock is put
back as it was (when the bump changed it at all), and nothing waits for a switch — the UPDATE tab's
row reads `<rev> is up to date`, with no line over the field and no colour of the tab, and
`harness update status` prints `harness <rev> is up to date`. A bump that leaves the revision as it
was while another one runs (the configuration updated without a switch) builds and offers its switch
as always.

Without a hub or a window: `harness update [status|run|prepare|bump|build|switch|cancel|rollback]`
(`run`: all three). One update runs at a time, whoever started it; its state is
`~/.harness/update/state.json`, each phase's output `~/.harness/update/<phase>.log`.

## The Harness app

harness in the bundle's kitty with harness's own configuration (`nix/kitty/harness.conf`):
Terminus, the Deep colors, the bell heard and seen; its first window and every new one
(cmd+n, ctrl+shift+n) run harness through your login shell (its PATH, your projects'
toolchains), its tabs and splits (ctrl+shift+t, o, e) your shell. It reads nothing of
`~/.config/kitty`, and a kitty of your own stays as it is. Every key not listed there reaches
harness.

- macOS: `~/Applications/Harness.app` — a copy of the bundle's, so Spotlight and the Dock know it,
  signed by harness (below) so that the permissions you grant it outlive updates; the hub
  refreshes it after an update.
- Linux: `~/.local/share/applications/harness.desktop` (Development, a launcher shows it), running
  `harness-open`. OpenGL: on NixOS the host's drivers; elsewhere the bundle's Mesa — the GPU's
  driver where Mesa has one (Intel, AMD, a VM's), software (llvmpipe) otherwise, NVIDIA's own
  driver outside NixOS included.
- From a terminal: `harness-open [DIR...]`, a window in each directory.

### Harness.app on macOS

macOS grants Privacy & Security permissions (full disk access, accessibility, screen capture, the
camera…) to the app that started a process, and remembers a grant by the app's signature. Harness.app
is that app for everything harness runs — its windows, the hub inside them, its agents and their
programs ([architecture](../architecture.md#who-answers-to-macoss-privacy-checks)) — so a permission is
granted once, to **Harness**.

- **Its executables** (`Contents/MacOS`): `Harness Launcher`, harness's own program — with no flag it runs the
  `kitty` beside it (the window), `--launch <command>` runs a command through your login shell as its
  child (the hub as a service), `--swap` puts a new copy in place — and `kitty`, kitty's program itself. Both are real
  copies inside the signed app; `kitten`, kitty's resources and frameworks are links into the bundle.
  The app's Info.plist names `~/.harness/macos/kitty-config`, a link to the bundle's kitty
  configuration, so the copy changes only when kitty or `Harness Launcher` does. No executable there
  is named like a command of harness in any letter case: kitty puts `Contents/MacOS` first on its
  windows' PATH, and `harness` there is your profile's.
- **Its identifier**: `io.github.thearchitect.harness.app` (and Harness Browser's
  `io.github.thearchitect.harness.browser`) is carried only by the copy harness places in
  `~/Applications`: `harness __apps` writes it into the copy's Info.plist before it signs it. macOS
  keeps a grant by the identifier and the signature it was granted to, and another program with the
  same identifier and another signature can make it change that grant: so the bundle's own copies,
  which run from the store, carry `….unplaced`, and the tests' copies `….test` (set through
  `HARNESS_MACOS_APP_ID` and `HARNESS_MACOS_BROWSER_ID`, which only tests set).
- **harness's own signing**: a self-signed certificate `harness code signing` in a keychain of its
  own, `~/.harness/macos/signing.keychain-db`, its random password in `signing.password` (0600, in
  `macos/`, 0700). It is made the first time `harness __apps` or the hub needs it, with no
  administrator and no dialog, also outside a GUI session (a remote switch); it is not in your
  keychains' search list (but for a signing on a macOS whose codesign finds it only there, such as
  macOS 26: then for that signing alone), and it never locks by itself. `harness doctor` checks its modes and that it
  opens.
- **Replacing the copy**: each change is built beside it (`~/Applications/.staging-Harness.app`),
  signed, checked against harness's requirement and swapped in at once — an unsigned app never
  stands there. When the signing cannot be made or used, nothing is placed: `harness __apps` fails
  with the reason (the activation shows it) and the hub logs `app_signing_failed`. A window or the
  hub's service started from the earlier copy has no permissions until it is started again (`harness
  __apps` says so when it replaces the copy).
- **The boundary**: the key is protected by its files' permissions, like a key in `~/.ssh` without a
  passphrase. Code running as you can sign itself as Harness and get Harness's permissions. A
  Developer ID signature would be the stronger way.
- **Losing it**: harness never moves or removes `~/.harness/macos/`. Without it (`~/.harness` wiped)
  harness makes a new certificate, Harness's requirement changes, and its permissions are granted
  again. One of its two files without the other is never made over: move both away for a new one.
- **A Mac under MDM** that allows only listed apps: Harness windows open only if
  `io.github.thearchitect.harness.app` is allowed.

#### Permissions

Without a permission an agent cannot do what it is asked, and says little: a screenshot, a click, a
file in `~/Documents`, a system switch. The panel's HUB tab lists Harness's in PERMISSIONS (on a
hub that runs on macOS: [app.md](app.md#the-strips-and-the-panel-by-keyboard-and-pointer)), and `harness permissions` prints them
(`harness permissions request <service> [target]` asks for one), through this machine's hub:

| Permission | Service | Asked | Granted in System Settings → Privacy & Security |
|---|---|---|---|
| full disk access | `FullDiskAccess` | the pane | Full Disk Access |
| app management | `AppManagement` | the pane | App Management |
| accessibility | `Accessibility` | macOS's question (macOS 27.3: the pane) | Accessibility (macOS 27.0–27.2: Device Control and Data Access; 27.3: System & App Protection Override, Harness added with +) |
| post events | `PostEvent` | macOS's question (macOS 27.3: the pane) | the same pane, its Events (macOS 27.3: the same grant as accessibility, for every app) |
| screen recording | `ScreenCapture` | macOS's question | Screen & System Audio Recording |
| listen events | `ListenEvent` | macOS's question | Input Monitoring |
| developer tools | `DeveloperTool` | the pane | Developer Tools |
| camera, microphone, contacts, calendars, reminders, photos, bluetooth | `Camera` … `Bluetooth` | macOS's question | each its own pane |
| local network | `LocalNetwork` | macOS's question | Local Network |
| automation: System Events, Finder, the apps asked during work | `Automation <bundle id>` | macOS's question for the first two, the pane otherwise | Automation |

- **How it is asked**: macOS asks a question once; after an answer (or for a permission it has no
  question for) `enter` opens its pane in System Settings, and the row says `System Settings opened
  on <machine>` — on the hub's machine, where the permission is granted, whatever machine the
  window is on. What is granted there shows when the HUB tab opens again.
- **The states**: `✓ granted`; `✗ denied`; `✗ not granted` (a switch macOS tells only as on or off;
  with full disk access the TCC database tells a refusal from no answer); `· not asked`; `? unknown`,
  with why: app management, developer tools and the apps asked during work are read from the TCC
  databases, which open only with full disk access, and a database that is not there tells nothing;
  from macOS 27 app management and the apps asked during work are out of any app's reach (the
  user's TCC database moved): check them in System Settings; local network is told only by asking;
  System Events or Finder not running. Accessibility not granted names its pane as the running
  macOS calls it.
- **macOS 27.3** grants accessibility for every app or for chosen apps only: `✓ granted` with
  `chosen apps only`, and post events `✗ not granted` (macOS drops the agents' input) — the agents
  need every app. macOS asks no question for it there: `enter` opens the pane, where Harness is
  added with +.
- **Automation** is granted per app: System Events (agent-desktop needs it) and Finder are always
  listed; another app is listed once an agent's program asked to control it (macOS asked then).
  Harness Browser and Harness.app have no AppleScript dictionary: agents drive the browser through
  its MCP.
- **From anywhere**: `Harness Launcher --permissions` answers for Harness.app whoever starts it
  ([architecture](../architecture.md#who-answers-to-macoss-privacy-checks)): what a terminal shows is
  Harness's, not the terminal's.

### The hub as a service on macOS

The hub runs in one of two ways: inside the first window, or as a service, which keeps agents
running with no window open. On macOS the service is a LaunchAgent of harness's own (on Linux:
`systemd` and the NixOS module, [hub.md](hub.md#the-hub-inside-a-window)):

```bash
harness hub service install [--config F]   # writes and loads it
harness hub service status                 # installed, loaded, its pid, whether the hub answers
harness hub service remove                 # unloads and removes it
```

`install` writes `~/Library/LaunchAgents/io.github.thearchitect.harness.hub.plist` and loads it
(`launchctl bootstrap gui/<uid>`); run again, it writes and loads it again. launchd runs

```
"~/Applications/Harness.app/Contents/MacOS/Harness Launcher" --launch <your profile's harness> hub [--config F]
```

at login and again whenever it fails (`KeepAlive.SuccessfulExit = false`, `ThrottleInterval = 2`).

- **Its permissions are Harness's**: `Harness Launcher --launch` stays the hub's parent, so the hub, its agents
  and their programs answer to Harness for macOS's privacy checks, as in a window
  ([architecture](../architecture.md#who-answers-to-macoss-privacy-checks)). Harness.app must be
  placed first (the first start of harness, or `harness __apps`).
- **Your profile's harness**: the path `install` was run by (`~/.nix-profile/bin/harness`,
  `/etc/profiles/per-user/<you>/bin/harness`), which an update moves to the new bundle; the next
  start of the service runs the new harness. `install` refuses a harness run by its store path,
  which would keep the service on that version.
- **From a harness whose launcher was `Harness`**: the job loaded names `Contents/MacOS/Harness`,
  which the next copy of Harness.app no longer has, and launchd starts the job it loaded: run
  `install` again (it restarts the hub) — `harness __apps` says so while the plist names the old
  launcher. harness never reloads the job by itself: that stops the hub and its agents.
- **After a window's hub**: while a window holds the hub, `harness hub` waits for it to close (its
  log says so), then takes the hub. A hub run as a service is never replaced by a window.
- **Your login environment**: `Harness Launcher --launch` starts `harness hub` through your login shell
  (`$SHELL`, which launchd sets to your account's), `-l` without `-i` (no terminal to be
  interactive in), and the shell `exec`s it: launchd's environment is bare, and agents need your
  PATH and variables. A path with `'` or `\` cannot go through the shell: `Harness Launcher` refuses it. zsh reads `~/.zshenv` and `~/.zprofile` then, not `~/.zshrc`; bash
  `~/.bash_profile`; fish its `config.fish` (with `status is-login`, not `status is-interactive`).
  `HARNESS_HOME`, when set at `install`, is kept in the job.
- **Restart**: `restart hub` ends the hub with 75, and launchd starts it again; `remove` stops it.
- **Its log**: `~/.harness/log/hub-service.log`, what the job prints (its start, the wait, a
  failure before the hub's own log opens); the hub's log is `harness logs`. The hub moves what
  it holds into a file a day, `~/.harness/log/hub-service/<day>.log`, at its start and every hour,
  and removes the days older than `log.retentionDays` ([data.md](data.md#logs)).
- **At login** `/nix` may be mounted after launchd starts its agents: the service fails and is
  started again until it is.

With home-manager the same job is declarative (instead of `install`: its label differs, and
`harness hub service status` does not see it). A job written for a harness whose launcher was
`Contents/MacOS/Harness` names `Contents/MacOS/Harness Launcher` in its `ProgramArguments`, as here:

```nix
{ config, ... }:
{
  launchd.agents.harness-hub = {
    enable = true;
    config = {
      ProgramArguments = [
        "${config.home.homeDirectory}/Applications/Harness.app/Contents/MacOS/Harness Launcher"
        "--launch"
        "${config.home.profileDirectory}/bin/harness"
        "hub"
      ];
      RunAtLoad = true;
      KeepAlive.SuccessfulExit = false;
      ThrottleInterval = 2;
      StandardOutPath = "${config.home.homeDirectory}/.harness/log/hub-service.log";
      StandardErrorPath = "${config.home.homeDirectory}/.harness/log/hub-service.log";
    };
  };
}
```

### home-manager (any Linux or macOS)

```nix
{ inputs, pkgs, lib, ... }:
let
  harness = inputs.harness.packages.${pkgs.stdenv.hostPlatform.system}.default.override {
    bundled = { go = "hidden"; };
    agentPackages = [ pkgs.libreoffice ];
  };
in
{
  home.packages = [ harness ];
  # macOS: the Finder item
  home.activation.harnessSetup = lib.mkIf pkgs.stdenv.hostPlatform.isDarwin (
    lib.hm.dag.entryAfter [ "writeBoundary" ] "${harness}/bin/harness-setup"
  );
}
```

with `inputs.harness.url = "github:thearchitect/harness";` in the flake that holds the
configuration. nix-darwin with home-manager takes the same module.

### NixOS

The package in `environment.systemPackages` (or through home-manager as above), and a hub as a
service for users who want one without a window open ([nixos.md](nixos.md)), configured with the
same package:

```nix
{ inputs, pkgs, ... }:
let
  harness = inputs.harness.packages.${pkgs.stdenv.hostPlatform.system}.default.override {
    agentPackages = [ pkgs.libreoffice ];
  };
in
{
  imports = [ inputs.harness.nixosModules.default ];
  environment.systemPackages = [ harness ];
  services.harness.package = harness;
  services.harness.hubs.alice = { };
}
```

Upgrade: `nix flake update harness` and a rebuild; roll back to the previous generation.

## Secrets

Secrets that outlive a session — the providers' proxy's credentials, an MCP server's key, your own
tokens — live in your store of secrets: a cage (the bundle has
cage; `cage skill` describes it) at one root per user, shared by all your machines. Its root is the hub's configuration's
`secrets.root` (`~/.harness/hub/config.json` or the service's `--config`, absolute or `~/…`; the
NixOS module's `services.harness.hubs.<name>.secrets.root`), else `~/.harness`. In it, `.cage/`:
`cage.yaml` and `store/` (the ciphertext) are meant for your own git (your dotfiles: one store for
every machine), cage keeps the rest out of git (its `.gitignore`). harness never commits.

It is kept by purpose, a section each:

| Section | What | Written by |
|---|---|---|
| `harness:` | harness's own: `harness:proxy.env` (`HARNESS_PROVIDER_PROXY`), `harness:telegram-app.env` (`TELEGRAM_API_ID`, `TELEGRAM_API_HASH`), `harness:telegram.<machine>.env` (`TELEGRAM_SESSION_STRING`, each machine its own) | harness's commands only |
| `mcp:` | a server's of `~/.harness/agent/mcp.json`, a file per server: `mcp:<server>.env` | you, `harness secret set` |
| `user:` | your own, for work beyond one project: `user:<name>.env` | you, `harness secret set` |

A project's secret never goes there: it lives in the project's own cage. A server's secret is in the
cage of the place that declares the server; a person's is `user:`.

```bash
printf '%s' "$TOKEN" | harness secret set mcp:github.env GITHUB_TOKEN --stdin   # a value from stdin, never an argument
harness secret run user:deploy.env - ./deploy.sh                               # a command with the variables (its output masked)
harness secret get mcp:github.env:GITHUB_TOKEN                                 # the value on stdout
harness secret list                                                            # references and variables' names
harness secret reencrypt                                                       # for a new machine's key
```

`get` is for pi's `!command` in an `mcp.json`, which runs it when the server starts:
`"env": { "GITHUB_TOKEN": "!harness secret get mcp:github.env:GITHUB_TOKEN" }` (a stdio server's
`env`, an HTTP server's `headers`). pi runs a `!command` in the agent's process and waits for it,
which stops the agent meanwhile; a stdio server can instead run under `harness secret run
--no-mask` (`"command": "harness", "args": ["secret", "run", "--no-mask", "mcp:github.env", "-",
"github-mcp"]`): its own process reads the secrets, and `--no-mask` leaves its output, the MCP
stream, as it is. `set` adds the file to its section in `cage.yaml`, encrypts it
and removes the plaintext copy: cage reads the store.

The key is yours: harness creates and chooses none. cage finds it — `CAGE_SSH_IDENTITY` when set,
else an `id_*` key of `~/.ssh` without a passphrase. The hub, at its start, `harness __apps` and
`harness doctor --fix` make the store when it is missing and add this machine's key to the
recipients' group `owner` in `cage.yaml` (keys you added there stay). Without a usable key the store
waits without a recipient: the hub logs `secrets_no_identity`, and `harness doctor` and the panel
(HUB → ADVANCED, `secrets`) say why; the next start adds the key once there is one.

A new machine (the store came through git): its start adds its key to `owner`; it reads the store
once a machine that already reads it runs `harness secret reencrypt` and that change comes back
through git. Until then `harness doctor` names what is not readable and what to run where.

What it protects: the key lies on the machine next to the ciphertext, so a secret is protected as a
0600 file of yours is. What it gives: one mechanism with the remote image's per-user secrets, an
agent that uses a secret (`harness secret run`) never sees its value, and moving to a new machine or
keeping a copy goes through your own recipients and your git.

An agent loads a secret of the store (or of another cage, a file, a command's output) into its
session and saves one to it with the codemode tools `harness_secrets`, on your request, without
seeing its value ([tools.md](../extending/tools.md#secrets-of-the-session)).

Not in it: a system's deployment secrets — the NixOS service's proxy credential
(`providerProxy.file`), the remote image's per-user envs — and the signing password of the Harness
app, which must work at the first switch, before any store.

### Telegram

The agents reach your own Telegram account through the bundle's telegram-mcp
([tools](../extending/tools.md#telegram)), each machine with a session of its own (Telegram revokes a
session it sees from two addresses at once). The `telegram-setup` skill does all of it with you; by
hand:

1. The application's keys, once for every machine: an application at
   [my.telegram.org](https://my.telegram.org) (API development tools), its `api_id` and `api_hash`
   kept in `harness:telegram-app.env`:

   ```bash
   printf '%s' "$API_ID" | harness secret set harness:telegram-app.env TELEGRAM_API_ID --stdin
   printf '%s' "$API_HASH" | harness secret set harness:telegram-app.env TELEGRAM_API_HASH --stdin
   ```

2. A machine's session: `harness telegram login` on it — a QR code to scan in Telegram on your
   phone (Settings → Devices → Link Desktop Device), or a phone number and its code; then the 2FA
   password, read from stdin, never an argument. The session goes straight into
   `harness:telegram.<machine>.env` and is never shown. `harness telegram login --machine
   <user>@<host>` makes the session of another machine of the same store, from this one.
3. Commit `.cage/cage.yaml` and `.cage/store` and bring them to the machine: its sessions get the
   `telegram` server at their next run. Its tools open once your own skill `telegram`
   (`~/.harness/agent/skills/telegram/SKILL.md`, your rules of its use) is read in the run.

## From an earlier install

harness in the Nix profile (an earlier `install.sh`, `nix profile add`): run the installer, which
moves it into the configuration it makes, or `nix profile remove harness` and the flake of your
choice above. Your sessions, settings and logins stay in `~/.harness`.
