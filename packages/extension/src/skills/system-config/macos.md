# macOS

## Without root: home-manager alone

What the user's account owns — programs, the shell, git, editors, fonts, `~/Library` preferences of
the user's apps — is home-manager's, in `~/.config/home-manager`, without an administrator:

```bash
home-manager build --flake ~/.config/home-manager                     # build, nothing changes
nix store diff-closures ~/.local/state/nix/profiles/home-manager ./result   # what would change
home-manager switch --flake ~/.config/home-manager -b backup          # apply
home-manager generations                                              # earlier states
home-manager switch --rollback                                        # undo the last switch
```

Typical modules: `programs.git`, `programs.zsh`/`programs.fish`, `programs.direnv`, `home.packages`,
`fonts.fontconfig`, `targets.darwin.defaults` (the user's own preferences, `defaults` of their apps).
macOS apps from nixpkgs go to `~/Applications/Home Manager Apps`.

## When the system is needed: nix-darwin in the same flake

System settings (`/Library`, the Dock, Finder's system defaults, keyboard, Touch ID for `sudo`),
Homebrew casks and App Store apps need nix-darwin, which runs as root:

- add `nix-darwin` as an input and `darwinConfigurations."<host>"` to the same flake, with
  home-manager as its module (the user's part moves under it, unchanged);
- Homebrew through `homebrew = { enable = true; casks = [ … ]; masApps = { … }; }`;
  `homebrew.onActivation.cleanup = "zap"` only when the user wants the configuration to own every
  cask (it removes the others);
- each switch asks for the administrator's password (or Touch ID): say so before.

```bash
darwin-rebuild build --flake ~/.config/home-manager
nix store diff-closures /run/current-system ./result
sudo darwin-rebuild switch --flake ~/.config/home-manager
sudo darwin-rebuild switch --rollback
```

## The system's proxy

The hub, run by launchd, takes the `EnvironmentVariables` of its job: set `HTTPS_PROXY` and
`NO_PROXY = "localhost,127.0.0.1"` there in the repository, then restart the hub (the panel's
`restart hub`). A hub inside a window takes its terminal's environment: `home.sessionVariables`.
macOS's own proxy settings (System Settings → Network) are not read by harness. A proxy's password
is a secret: not in the repository.

## A Mac without administrator rights

A managed Mac whose user is no administrator: home-manager only. What needs root (casks, system
settings) is the organisation's: say so, never look for a way around it.

## Notes

- An App Store app new to the Apple Account must be "Get" once by hand before `mas` installs it.
- Many macOS settings take effect after logging out and in: say so.
- After a macOS update, nix-darwin's `/etc/zshrc` and `/etc/zprofile` may be reset: a
  `darwin-rebuild switch` brings them back.
