# NixOS

## The system and the user in one flake

On NixOS the whole machine is the configuration. The repository holds both: the system
(`nixosConfigurations."<host>"`) with home-manager as its module for the user
(`home-manager.users.<name>`), in one flake, one git history.

- A machine still configured by `/etc/nixos`: move it in once — `configuration.nix` and
  `hardware-configuration.nix` into the repository, `nixosConfigurations."<host>"` importing them,
  checked to build the same system (`nix store diff-closures` shows nothing) before the first switch
  from the flake.
- The system takes nixpkgs' stable release unless the user decided otherwise; the user's programs
  may come from `nixpkgs-unstable` (a second input).

```bash
nixos-rebuild build --flake ~/.config/home-manager#<host>
nix store diff-closures /run/current-system ./result
sudo nixos-rebuild switch --flake ~/.config/home-manager#<host>
sudo nixos-rebuild switch --rollback          # or the previous generation in the boot menu
```

## Notes

- `nixos-rebuild switch` needs root: announce it, the user types the password.
- A change of the kernel, the boot loader or a driver takes effect after a reboot: say so, never
  reboot on your own.
- Services: `services.*` options, never units written by hand in `/etc/systemd`.
- `system.stateVersion` and `home.stateVersion` are never changed when upgrading.
