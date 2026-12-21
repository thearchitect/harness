# Installing harness

harness is delivered through Nix (flakes) for x86_64 and aarch64 Linux and Apple Silicon macOS.
The way to keep it is a flake of your own: it pins the version (`flake.lock`), says how harness is
configured (the bundled tools' modes, your packages for harness) and makes an upgrade and its
rollback one command each. The script and `nix profile add github:thearchitect/harness` install it
imperatively: good for a try.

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
  - `desktop = false`: a server's bundle, without the Harness app (kitty, on Linux Mesa).
- On macOS, `harness-setup` after each switch places the Harness app and installs the Finder item;
  on Linux `harness __apps` places the app's menu entry. The hub does it at each start too.

## The Harness app

harness in the bundle's kitty with harness's own configuration (`nix/kitty/harness.conf`):
Terminus, the Deep colors, the bell heard and seen; its first window and every new one
(cmd+n, ctrl+shift+n) run harness through your login shell (its PATH, your projects'
toolchains), its tabs and splits (ctrl+shift+t, o, e) your shell. It reads nothing of
`~/.config/kitty`, and a kitty of your own stays as it is. Every key not listed there reaches
harness.

- macOS: `~/Applications/Harness.app` — a copy of the bundle's of a few kilobytes (links into its
  kitty), so Spotlight and the Dock know it; the hub refreshes it after an update.
- Linux: `~/.local/share/applications/harness.desktop` (Development, a launcher shows it), running
  `harness-open`. OpenGL: on NixOS the host's drivers; elsewhere the bundle's Mesa — the GPU's
  driver where Mesa has one (Intel, AMD, a VM's), software (llvmpipe) otherwise, NVIDIA's own
  driver outside NixOS included.
- From a terminal: `harness-open [DIR...]`, a window in each directory.

### Only Nix

A flake that is your harness, made from the template:

```bash
mkdir -p ~/.config/harness && cd ~/.config/harness
nix flake init -t github:thearchitect/harness#install
nix profile add ~/.config/harness
harness-setup      # macOS
```

The template (`templates/install/flake.nix`):

```nix
{
  inputs = {
    harness.url = "github:thearchitect/harness";
    nixpkgs.url = "github:NixOS/nixpkgs/nixpkgs-unstable";
  };

  outputs =
    { harness, nixpkgs, ... }:
    let
      systems = [ "x86_64-linux" "aarch64-linux" "aarch64-darwin" ];
      forAllSystems = f: nixpkgs.lib.genAttrs systems (system: f nixpkgs.legacyPackages.${system});
    in
    {
      packages = forAllSystems (pkgs: {
        default = harness.packages.${pkgs.stdenv.hostPlatform.system}.default.override {
          bundled = {
            # go = "hidden";
            # rust = "hidden";
            # documents = "path";
          };
          agentPackages = [
            # pkgs.libreoffice
            # pkgs.tesseract
          ];
        };
      });
    };
}
```

Upgrade: `nix flake update --flake ~/.config/harness && nix profile upgrade harness` (then
`harness-setup` on macOS). Roll back: `nix profile rollback`.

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

## From the script to a flake

`nix profile remove harness`, then the flake of your choice above. Your sessions, settings and
logins stay in `~/.harness`.
