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
- On macOS, `harness-setup` after each switch installs the Finder item (it opens kitty: the
  user's own, else the bundled one).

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
