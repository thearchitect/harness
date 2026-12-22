# harness.lib.update: ready recipes of an update of harness in the configuration that installs it,
# for the package's `update` (nix/package.nix; protocol/update-run.ts). Each phase is a command run
# in the configuration's directory: bump (the flake's harness input to the newest), build (the
# configuration built; its output's last line is what was built), switch (that applied: it gets it
# as HARNESS_UPDATE_BUILT). The configuration's lock is kept before the bump and put back by a
# cancel or a rollback; `stage` adds the directory's files to git first, where it is a repository
# (a flake sees only what git tracks).
let
  nix = "nix --extra-experimental-features 'nix-command flakes'";
  recipe =
    { flake, output }:
    {
      dir = flake;
      bump = "${nix} flake update harness --flake .";
      build = "${nix} build --no-link --print-out-paths '.#${output}'";
      stage = true;
    };
  # a system's generation: the profile set to it, then activated (root's: sudo asks in the terminal)
  systemSwitch = activate: ''sudo nix-env -p /nix/var/nix/profiles/system --set "$HARNESS_UPDATE_BUILT" && sudo ${activate}'';
in
{
  # home-manager (the configuration install.sh makes): its activation, as the user
  homeManager =
    { flake, user }:
    recipe {
      inherit flake;
      output = ''homeConfigurations."${user}".activationPackage'';
    }
    // {
      switch = ''"$HARNESS_UPDATE_BUILT/activate"'';
    };

  # NixOS: the host's system
  nixos =
    { flake, host }:
    recipe {
      inherit flake;
      output = "nixosConfigurations.${host}.config.system.build.toplevel";
    }
    // {
      switch = systemSwitch ''"$HARNESS_UPDATE_BUILT/bin/switch-to-configuration" switch'';
    };

  # nix-darwin: the host's system
  darwin =
    { flake, host }:
    recipe {
      inherit flake;
      output = "darwinConfigurations.${host}.system";
    }
    // {
      switch = systemSwitch ''"$HARNESS_UPDATE_BUILT/activate"'';
    };
}
