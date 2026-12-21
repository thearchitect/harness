# harness: config template
# Your machine's configuration, one repository (git): home-manager here, nix-darwin or NixOS
# beside it when you need the system too. harness's agents change it for you, declaratively
# (their `system-config` skill); what you decided is in AGENTS.md.
#
#   home-manager switch --flake ~/.config/home-manager      apply
#   nix flake update                                       newer versions (then switch)
#   home-manager switch --rollback                         back to the previous state
{
  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixpkgs-unstable";
    home-manager = {
      url = "github:nix-community/home-manager";
      inputs.nixpkgs.follows = "nixpkgs";
    };
    # harness pins its own nixpkgs (no `follows`): its browser, Claude Code and tools are checked with it
    harness.url = "github:thearchitect/harness";
  };

  outputs =
    {
      nixpkgs,
      home-manager,
      harness,
      ...
    }:
    let
      machine = import ./machine.nix;
    in
    {
      homeConfigurations.${machine.user} = home-manager.lib.homeManagerConfiguration {
        pkgs = nixpkgs.legacyPackages.${machine.system};
        extraSpecialArgs = { inherit harness; };
        modules = [
          ./home.nix
          {
            home.username = machine.user;
            home.homeDirectory = machine.home;
          }
        ];
      };
    };
}
