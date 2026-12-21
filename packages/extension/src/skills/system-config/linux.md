# Linux (any distribution)

## home-manager standalone

The user's programs and settings are home-manager's, in `~/.config/home-manager`, on any
distribution and without root:

```bash
home-manager build --flake ~/.config/home-manager
nix store diff-closures ~/.local/state/nix/profiles/home-manager ./result
home-manager switch --flake ~/.config/home-manager -b backup
home-manager generations
home-manager switch --rollback
```

Typical modules: `home.packages`, `programs.git`, `programs.bash`/`zsh`/`fish`, `programs.direnv`,
`services.*` (user services under systemd's user manager), `xdg.desktopEntries`,
`fonts.fontconfig`. On a distribution that is not NixOS, `targets.genericLinux.enable = true` makes
desktop entries and the session's variables of Nix's programs visible to the desktop.

## What stays the distribution's

The kernel, drivers (the GPU's especially), boot, the display manager, system services that run as
root, and what the system's package manager installed for the whole machine: they stay with
`apt`/`dnf`/`pacman` and the distribution's own tools, because a user's home-manager cannot own
them. A change there is done with the user's consent, named in the repository's `AGENTS.md` (what,
why, the exact command) so that the machine can be rebuilt from it.

## The system's proxy

The hub as a user service reads its variables from systemd's user manager:
`systemd.user.sessionVariables = { HTTPS_PROXY = "…"; NO_PROXY = "localhost,127.0.0.1"; }`, then
`systemctl --user restart harness-hub` (a hub inside a window takes its terminal's environment).
Shells and the window: `home.sessionVariables`, the same values. A proxy's password is a secret:
not in the repository.

## Notes

- GUI programs from nixpkgs need OpenGL from the host: on a non-NixOS distribution a wrapper such as
  `nixGL` may be needed; say so before installing such a program.
- Prefer a package of nixpkgs over a `flatpak` or a distribution package for the user's programs;
  keep a program in one place only.
