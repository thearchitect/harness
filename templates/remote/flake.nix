{
  description = "A remote harness deployment: its users' hubs on Fly.io";

  inputs.harness.url = "github:thearchitect/harness";
  inputs.nixpkgs.follows = "harness/nixpkgs";

  outputs =
    {
      self,
      harness,
      nixpkgs,
    }:
    let
      pkgs = nixpkgs.legacyPackages.x86_64-linux;
      # The operator's tools: flyctl, jq and yq for the scripts; cage comes with the harness bundle.
      shell =
        system:
        let
          tools = nixpkgs.legacyPackages.${system};
        in
        tools.mkShell {
          packages = [
            harness.packages.${system}.default
            tools.flyctl
            tools.jq
            tools.yq-go
          ]
          # deploy.sh builds the (Linux) image and pushes it: on Linux, as CI does
          ++ nixpkgs.lib.optional tools.stdenv.hostPlatform.isLinux tools.skopeo;
        };
    in
    {
      packages.x86_64-linux.image = harness.lib.mkRemoteImage {
        inherit pkgs;
        config = ./remote.yaml;
        envs = ./.cage/store/envs;
        # Tools the agents may use besides the base userland.
        extraPackages = [ ];
        tag = self.shortRev or "dirty";
      };

      devShells = nixpkgs.lib.genAttrs [ "x86_64-linux" "aarch64-linux" "aarch64-darwin" ] (system: {
        default = shell system;
      });
    };
}
