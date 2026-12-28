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
  - `agentPackages = [ … ]`: your own packages for harness alone, from your nixpkgs: their programs
    are on the PATH of harness (its hub, its agents, their commands and terminals), at its end, and
    never on yours; the agents are told which they are. `pkgs.libreoffice` makes the `documents`
    skill convert office documents as they look.
  - `desktop = false`: a server's bundle, without the Harness app (kitty, on Linux Mesa);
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

- **Its executables** (`Contents/MacOS`): `Harness`, harness's own program — with no flag it runs the
  `kitty` beside it (the window), `--launch <command>` runs a command as its child (the hub as a
  service), `--swap` puts a new copy in place — and `kitty`, kitty's program itself. Both are real
  copies inside the signed app; `kitten`, kitty's resources and frameworks are links into the bundle.
  The app's Info.plist names `~/.harness/macos/kitty-config`, a link to the bundle's kitty
  configuration, so the copy changes only when kitty or `Harness` does.
- **harness's own signing**: a self-signed certificate `harness code signing` in a keychain of its
  own, `~/.harness/macos/signing.keychain-db`, its random password in `signing.password` (0600, in
  `macos/`, 0700). It is made the first time `harness __apps` or the hub needs it, with no
  administrator and no dialog, also outside a GUI session (a remote switch); it is not in your
  keychains' search list, and it never locks by itself. `harness doctor` checks its modes and that it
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

## From an earlier install

harness in the Nix profile (an earlier `install.sh`, `nix profile add`): run the installer, which
moves it into the configuration it makes, or `nix profile remove harness` and the flake of your
choice above. Your sessions, settings and logins stay in `~/.harness`.
