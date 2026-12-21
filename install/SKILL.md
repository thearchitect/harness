---
name: install-harness
description: Install or upgrade harness (the multi-session agent platform on pi, with its bundled packages and tools) on NixOS, Linux, macOS or Windows (WSL2).
---

# Install harness

Supported: x86_64/aarch64 Linux, Apple Silicon macOS; Windows through WSL2
(docs/operations/windows.md). Delivered through Nix (flakes).

## The script

    curl -fsSL https://raw.githubusercontent.com/thearchitect/harness/master/install.sh | bash

It makes the user's machine configuration — `~/.config/home-manager`, one git repository
(home-manager, from the template `github:thearchitect/harness#config`) with harness in it — and
applies it; run again, it updates harness there. Its exit codes:

- **2**: Nix is missing. It prints the Nix install command: ask the user to approve it (it uses
  sudo and creates /nix), run it, then run the script again in a new shell.
- **3**: the user already configures the machine with Nix (their own home-manager, nix-darwin or
  NixOS), and the script changed nothing. Add harness to that configuration yourself:
  1. the input `harness.url = "github:thearchitect/harness";` — never
     `inputs.harness.inputs.nixpkgs.follows` (harness pins its own nixpkgs);
  2. the package `harness.packages.${pkgs.stdenv.hostPlatform.system}.default` (`.override { … }`
     as needed: docs/operations/install.md) in `home.packages` or `environment.systemPackages`;
  3. build without switching, show the user what changes (`nix store diff-closures`), switch,
     check `harness --version`, commit. Hubs as services on NixOS: `nixosModules.default`
     (docs/operations/nixos.md).

## After installing

- Act on the script's warnings, with the user's consent: another `harness` earlier on PATH;
  provider logins still only in `~/.pi/agent/auth.json` (harness reads `~/.harness`); an earlier
  install's `~/.config/harness` (carry its settings into `home.nix`, then remove it).
- The Harness app is among the system's apps (macOS: `~/Applications/Harness.app`; Linux: its menu
  entry; WSL: a shortcut on the Windows desktop).
- Optional host settings: `HARNESS_BROWSER` (your own Chrome/Chromium executable for the `browser`
  and playwright servers), `HARNESS_BROWSER_USER_DATA_DIR` (its profile, for chromium-devtools),
  `HARNESS_HOME`.
- Verify: `harness --version`; `harness` opens the TUI.
