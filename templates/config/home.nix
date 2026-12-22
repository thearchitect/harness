# What this user's account has: programs, their settings. One topic a file as it grows (apps.nix,
# shell.nix, git.nix…), each decision with a comment saying why.
{
  config,
  pkgs,
  harness,
  ...
}:
{
  home.packages = [
    # harness, as configured here (docs: https://github.com/thearchitect/harness/blob/master/docs/operations/install.md)
    (harness.packages.${pkgs.stdenv.hostPlatform.system}.default.override {
      # the mode of each bundled tool: "none", "hidden" (the agents' PATH only), "path" (yours too)
      bundled = {
        # go = "hidden";
        # documents = "path";
      };
      # your packages for harness alone: on its agents' PATH, not on yours
      agentPackages = [
        # pkgs.libreoffice
      ];
      # the panel's update (and `harness update`) updates harness here: bump, build, switch
      update = harness.lib.update.homeManager {
        flake = "${config.xdg.configHome}/home-manager";
        user = config.home.username;
      };
    })
  ];

  # home-manager manages itself
  programs.home-manager.enable = true;

  # disk space: old generations and unused store paths go once a week
  nix.gc = {
    automatic = true;
    dates = "weekly";
    options = "--delete-older-than 30d";
  };
  nix.package = pkgs.nix;
  nix.settings.auto-optimise-store = true;

  # the release of home-manager this configuration started with: never changed by an update
  home.stateVersion = "26.05";
}
