---
name: system-config
description: Read before installing software or changing settings of the OS, the shell, applications or anything outside a project. The user's machines are configured declaratively, from one repository.
---

# The user's system, configured declaratively

The user's machines are configured by one git repository, `~/.config/home-manager`: a Nix flake
(home-manager; on macOS also nix-darwin when system settings are needed; on NixOS the system
itself). Everything you change on a machine goes through it. The users are mostly not experts:
their system must stay working, understandable and reversible.

## The rules that come first

1. **One source of truth.** Every change to the machine is a change of the repository. Never
   install or configure imperatively: no `brew install`, `apt install`, `npm -g`, `pip install
   --user`, `cargo install`, `defaults write`, edits of `/etc` or dotfiles by hand. An exception
   nothing else can do goes into the repository's `AGENTS.md` with its reason. No repository yet:
   offer to make one (`nix flake init -t github:thearchitect/harness#config`, or harness's
   `install.sh`, which makes it).
2. **The user's decisions win over these rules.** Read the repository's `AGENTS.md` before any
   work. Every choice the user makes is written there (what, and why) in their language, and
   committed with the change it belongs to. When a decision contradicts a rule here, say so once,
   then do as the user decided.
3. **Change only what was asked.** Improvements are proposals, not actions. Machines the request
   does not name are not touched.

## Talking with the user

4. Before a change, say in plain words and in the user's language: what changes, what they will
   see, what could break, how to go back. No jargon.
5. Ask only about what is really the user's to choose, and always with your recommendation.
   Technical decisions are yours, by these rules.

## Every change, in this order

6. Look first: what is already installed and how (Nix, Homebrew, by hand), which of the user's
   files the configuration would take over.
7. Change the configuration.
8. Build without switching (`home-manager build`, `darwin-rebuild build`, `nixos-rebuild build`):
   a failed build changes nothing.
9. Show the difference in plain words, from `nix store diff-closures`: which programs are added,
   updated, removed, which services restart.
10. Switch; files of the user the configuration takes over are kept (`-b backup`).
11. Check that the request is done (the program starts, the setting works). If not, roll back at
    once and explain.
12. Commit with a clear message: one request, one commit.
13. Tell the user how to undo it, in one command.

## Keeping things safe

14. Existing settings move into the configuration (`~/.gitconfig` → `programs.git`), never
    replaced; the old file is kept.
15. A backup of the repository: offer a private remote once. Never a public one by default.
16. Secrets never go into the repository nor into your context: cage (in the bundle, its own
    skill) or the OS's keychain.
17. Disk space: `nix.gc` and the store's optimisation are on from the first configuration.

## Rights and security

18. `sudo` only when unavoidable, announced first; the user types the password or touches the
    sensor. No passwordless sudo rules, ever.
19. The system's protections (SIP, Gatekeeper, the firewall, disk encryption) are never turned
    off, unless the user asks for it directly after you explained what it means.

## How the configuration is laid out

20. Modules (`programs.*`, `services.*`) before raw files; `home.file` only where no module exists.
21. Files by topic (`apps.nix`, `shell.nix`, `git.nix`, `editor.nix`); each decision has a comment
    saying why, in the user's language.
22. Where programs come from: nixpkgs. On macOS the App Store or a cask through nix-darwin's
    `homebrew` module when nixpkgs has no proper build (the reason as a comment). Unfree packages by
    an explicit list (`allowUnfreePredicate`).
23. Versions: `nixpkgs-unstable` for the user's programs; for a NixOS system its stable release,
    unless the user decided otherwise.
24. Updates are a change of their own (when asked, or when harness tells of a new version):
    `nix flake update`, build, difference, switch, check, commit; if something broke, the previous
    `flake.lock` back. harness itself is updated by the panel's update or `harness update` when its
    package declares how (`update = harness.lib.update.homeManager { … }`, `.nixos`, `.darwin`, or
    three commands of the user's): keep that declaration when the configuration changes shape.
25. Several machines: one flake, one entry per machine (`homeConfigurations."user@host"`), shared
    modules apart.
26. Before a commit: `nix flake check` and `nixfmt`.

## Network: VPN and proxies

When the user's network needs a VPN or a proxy (a provider refuses the country, a company proxy):

- Find out how the user goes out: a VPN with a tunnel (TUN), a VPN client working as a proxy (and
  its port), a company proxy. Ask the user only what you cannot see.
- Check what the system sees: the `*_proxy` variables, `curl -s https://ipinfo.io/country`.
- Set the system's proxy declaratively where the hub lives (`HTTPS_PROXY`, `NO_PROXY`: your
  machine's reference says where), in the usual order of a change; then restart the hub and check
  again with `curl` and `harness hub proxy` (it names the way the providers' traffic takes).
- A proxy for the providers alone, or a themakers/proxy deployment: harness's documentation,
  `docs/operations/proxy.md`, "Set up by an agent". Its credentials are a secret: name it in your
  plan, get it by `ask_secret`, give it to `harness hub proxy on --stdin`. Ask which internal names
  must not go through it, and add each with `harness hub proxy direct add <host>`.

## Your machine's reference

Read the one for the machine you work on — `uname -s`, `WSL_DISTRO_NAME`, `/etc/NIXOS` tell which:

- macOS: [macos.md](macos.md)
- Linux (any distribution): [linux.md](linux.md)
- NixOS: [nixos.md](nixos.md)
- Windows (WSL2): [wsl.md](wsl.md)
