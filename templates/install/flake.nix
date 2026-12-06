# harness, as you configure it: `nix profile add .` installs it, `nix flake update` and
# `nix profile upgrade harness` upgrade it, the profile's previous generation rolls it back.
# Its pinned nixpkgs stays its own (no `inputs.harness.inputs.nixpkgs.follows`): the bundle's
# browser, Claude Code and tools are checked together with it.
{
  inputs = {
    harness.url = "github:thearchitect/harness";
    # the packages you give harness come from your own nixpkgs
    nixpkgs.url = "github:NixOS/nixpkgs/nixpkgs-unstable";
  };

  outputs =
    { harness, nixpkgs, ... }:
    let
      systems = [
        "x86_64-linux"
        "aarch64-linux"
        "aarch64-darwin"
      ];
      forAllSystems = f: nixpkgs.lib.genAttrs systems (system: f nixpkgs.legacyPackages.${system});
    in
    {
      packages = forAllSystems (pkgs: {
        default = harness.packages.${pkgs.stdenv.hostPlatform.system}.default.override {
          # the mode of each bundled tool: "none", "hidden" (the agents' PATH only), "path" (yours too)
          bundled = {
            # go = "hidden";
            # rust = "hidden";
            # documents = "path";
          };
          # your packages for harness alone: on its agents' PATH, not on yours
          agentPackages = [
            # pkgs.libreoffice
            # pkgs.tesseract
          ];
        };
      });
    };
}
