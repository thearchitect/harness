{
  description = "harness: a multi-session coding agent platform on pi (nodes, protocol, TUI, agents, pinned tools)";

  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
  # cage pins its own nixpkgs: its vendorHash is computed against it.
  inputs.cage.url = "github:themakers/cage";
  # The remote image's builder: layers straight from the Nix store to a registry, no tarball.
  inputs.nix2container = {
    url = "github:nlewo/nix2container";
    inputs.nixpkgs.follows = "nixpkgs";
  };
  # The config template's home-manager (checks.config-template, the install's VM check): never in the bundle.
  inputs.home-manager = {
    url = "github:nix-community/home-manager";
    inputs.nixpkgs.follows = "nixpkgs";
  };
  # Telegram: tele, the user's terminal client, by its release tag from its own flake (its
  # vendorHash is checked against its own nixpkgs: no follows; a static Go binary, nothing of that
  # nixpkgs at run time); telegram-mcp, the agents' MCP server, by its release tag, built from its
  # uv.lock with uv2nix (nix/telegram-mcp.nix). nix/update.sh moves both tags to their latest releases.
  inputs.tele.url = "github:sorokin-vladimir/tele/v2.1.10";
  inputs.telegram-mcp = {
    url = "github:chigwell/telegram-mcp/v3.5.86";
    flake = false;
  };
  inputs.pyproject-nix = {
    url = "github:pyproject-nix/pyproject.nix";
    inputs.nixpkgs.follows = "nixpkgs";
  };
  inputs.uv2nix = {
    url = "github:pyproject-nix/uv2nix";
    inputs.nixpkgs.follows = "nixpkgs";
    inputs.pyproject-nix.follows = "pyproject-nix";
  };
  inputs.pyproject-build-systems = {
    url = "github:pyproject-nix/build-system-pkgs";
    inputs.nixpkgs.follows = "nixpkgs";
    inputs.pyproject-nix.follows = "pyproject-nix";
    inputs.uv2nix.follows = "uv2nix";
  };

  outputs =
    {
      self,
      nixpkgs,
      cage,
      nix2container,
      home-manager,
      tele,
      telegram-mcp,
      pyproject-nix,
      uv2nix,
      pyproject-build-systems,
    }:
    let
      # The systems CI builds (check.yml on x86_64-linux, compatibility.yml on all); Intel macOS is not one of them.
      systems = [
        "x86_64-linux"
        "aarch64-linux"
        "aarch64-darwin"
      ];
      forAllSystems = f: nixpkgs.lib.genAttrs systems (system: f nixpkgs.legacyPackages.${system});
      # The real Claude Code the tests run the claude-code provider on (against an emulated Messages
      # API, never Anthropic's): Anthropic's release pinned in nix/claude-code.json, the version
      # harness requires at least. Unfree, allowed for this one package, and only the tests': never in
      # the bundle, harness runs the user's own Claude Code.
      claudeCodeFor =
        pkgs:
        (import nixpkgs {
          system = pkgs.stdenv.hostPlatform.system;
          config.allowUnfreePredicate = p: pkgs.lib.getName p == "claude-code";
        }).claude-code.override
          { manifest = pkgs.lib.importJSON ./nix/claude-code.json; };
    in
    {
      packages = forAllSystems (
        pkgs:
        let
          system = pkgs.stdenv.hostPlatform.system;
          # The real browser of the `browser` MCP server, never built locally:
          # Chromium comes prebuilt from cache.nixos.org (Linux only); on macOS
          # Google Chrome, which nixpkgs repackages from Google's release (unfree,
          # allowed for this one package; not redistributable, so never exported
          # to the harness binary cache - nix/cache-export.sh).
          browser =
            if pkgs.stdenv.hostPlatform.isLinux then
              pkgs.chromium
            else
              (import nixpkgs {
                inherit system;
                config.allowUnfreePredicate = p: pkgs.lib.getName p == "google-chrome";
              }).google-chrome;
          telegramMcp = pkgs.callPackage ./nix/telegram-mcp.nix {
            inherit uv2nix pyproject-nix pyproject-build-systems;
            src = telegram-mcp;
          };
          # its version is its release tag's (the flake's own is the commit)
          teleClient = tele.packages.${system}.default.overrideAttrs {
            version = pkgs.lib.removePrefix "v" (pkgs.lib.importJSON ./flake.lock).nodes.tele.original.ref;
          };
          bundle = pkgs.callPackage ./nix/package.nix {
            harnessSrc = self;
            cage = cage.packages.${system}.default;
            inherit browser telegramMcp;
            tele = teleClient;
            # the package's own parameter (bundled skills turned off), not nixpkgs' package of that name
            skills = { };
          };
        in
        {
          default = bundle;
          harness = bundle;
          inherit (bundle.passthru) npmTools lightpanda appWeb appModules appFonts icons;
          telegram-mcp = telegramMcp;
          tele = teleClient;
        }
      );

      devShells = forAllSystems (
        pkgs:
        let
          bundle = self.packages.${pkgs.stdenv.hostPlatform.system}.default;
        in
        {
          default = pkgs.mkShell {
            # harness-dev: the bundle running the working tree; what the tests
            # need (the language servers' toolchains, git for the fixtures,
            # coreutils' timeout on macOS) and the inputs of nix/check.sh: the
            # working tree's bundle, never those of a harness the shell was
            # entered from (whose wrapper exports its own manifest and web build).
            # Made of Nix's inputs alone, never of the sources (the browser
            # extension's aside): a change of the sources leaves it built, and
            # nix/check.sh keeps it as a profile by the files it is made of (its
            # `shell_key`: a new input from the checkout joins that list). The
            # app's web build is no input of it: nix/check.sh and harness-test
            # build it for the runs that may draw it; empty here, so that the
            # entering harness's own is never taken.
            HARNESS_MANIFEST = bundle.passthru.devManifest;
            HARNESS_APP_WEB = "";
            HARNESS_NPM_MODULES = "${bundle.passthru.npmTools}/node_modules";
            HARNESS_APP_MODULES = "${bundle.passthru.appModules}/node_modules";
            HARNESS_TEST_CLAUDE = "${claudeCodeFor pkgs}/bin/claude";
            # the layouts the TUI guesses other scripts' letters' places by (write-layout-places.ts)
            HARNESS_XKB_SYMBOLS = "${pkgs.xkeyboard_config}/share/X11/xkb/symbols";
            HARNESS_KEYSYMDEF = "${pkgs.xorgproto}/include/X11/keysymdef.h";
            packages = [
              bundle.passthru.harnessDev
              bundle.passthru.harnessTest
              bundle.passthru.harnessBench
              pkgs.nodejs
              pkgs.jq
              pkgs.curl
            ]
            ++ bundle.passthru.toolchain
            ++ [
              pkgs.git
              pkgs.zip
              pkgs.unzip
              pkgs.findutils
              pkgs.coreutils
              # the shells whose completion scripts the smoke tests parse
              pkgs.bash
              pkgs.zsh
              pkgs.fish
              # man: git review --help opens the bundle's manual page
              pkgs.mandoc
            ]
            # Linux: the Harness app's OpenGL (eglinfo) and its desktop entry (tests/smoke/linux.test.ts)
            ++ pkgs.lib.optionals pkgs.stdenv.hostPlatform.isLinux [
              pkgs.mesa-demos
              pkgs.desktop-file-utils
            ];
          };
        }
      );

      checks = forAllSystems (
        pkgs:
        let
          bundle = self.packages.${pkgs.stdenv.hostPlatform.system}.default;
        in
        {
          inherit bundle;
          # Type check, unit and integration tests of the sources (nix/check.sh).
          tests = pkgs.callPackage ./nix/check.nix {
            inherit bundle;
            claudeCode = claudeCodeFor pkgs;
          };
        }
        // pkgs.lib.optionalAttrs pkgs.stdenv.hostPlatform.isLinux {
          # The NixOS module in a VM: a hub and a node linked to it, as two users.
          module = import ./nix/module-test.nix { inherit pkgs self; };
          # The machine's browser's calls (WebRTC) as their way is set: a machine with a network.
          browser-webrtc = import ./nix/vm-check.nix {
            inherit pkgs;
            tests = self.checks.${pkgs.stdenv.hostPlatform.system}.tests;
            name = "browser-webrtc";
            file = "tests/vm/browser-webrtc.vm.ts";
          };
        }
        // pkgs.lib.optionalAttrs (pkgs.stdenv.hostPlatform.system == "x86_64-linux") {
          # The template's configuration builds into an image.
          remote-image = self.lib.mkRemoteImage {
            inherit pkgs;
            config = ./templates/remote/remote.yaml;
            envs = ./nix/testdata/remote-envs;
            tag = "check";
          };
          # The image boots in podman: the hub and the users' nodes run, each as its user, linked.
          remote-image-boot = import ./nix/remote-image-test.nix {
            inherit pkgs;
            image = self.checks.${pkgs.stdenv.hostPlatform.system}.remote-image;
          };
          # The agents' tools run, prebuilt binaries run through nix-ld.
          remote-tools = (import ./nix/remote-tools.nix pkgs).check;
          # Fly unpacks images of at most 8 GB: the image's closure stays under 7.
          remote-image-size =
            let
              image = self.checks.${pkgs.stdenv.hostPlatform.system}.remote-image;
              closure = pkgs.closureInfo { rootPaths = [ image ]; };
            in
            pkgs.runCommand "remote-image-size" { } ''
              bytes=$(du -scb $(cat ${closure}/store-paths) | tail -1 | cut -f1)
              echo "image closure: $((bytes / 1048576)) MB"
              [ "$bytes" -lt $((7 * 1024 * 1024 * 1024)) ]
              echo "$bytes" > $out
            '';
        }
        // {
          # Every bundled tool on the user's PATH, and a package of the operator's for harness alone.
          bundle-full = self.packages.${pkgs.stdenv.hostPlatform.system}.default.override {
            bundled = {
              go = "path";
              rust = "path";
              ffmpeg = "path";
              exiftool = "path";
              documents = "path";
              agent-desktop = "path";
            };
            agentPackages = [ pkgs.hello ];
          };
          # The config template evaluates against this harness: its home configuration, harness in its
          # packages, the store's collection on (its derivation, nothing built).
          config-template =
            let
              template = import ./templates/config/flake.nix;
              outputs = template.outputs {
                harness = self;
                inherit nixpkgs home-manager;
              };
              # the template's example machine (install.sh writes the real one): evaluated, never built
              machine = import ./templates/config/machine.nix;
              home = outputs.homeConfigurations.${machine.user}.config;
              packages = map (p: p.pname or p.name) home.home.packages;
            in
            assert nixpkgs.lib.elem "harness" packages;
            assert home.nix.gc.automatic;
            # the path alone (its context dropped): the derivation is evaluated, its sources are not fetched
            pkgs.writeText "config-template" (builtins.unsafeDiscardStringContext home.home.activationPackage.drvPath);
          # skills: a bundled skill turned off is named in the manifest (index.ts leaves it out, and its
          # rule with it); a name the bundle has not fails the evaluation.
          skills-off =
            let
              package = self.packages.${pkgs.stdenv.hostPlatform.system}.default;
              off = package.override { skills.system-config = false; };
              unknown = builtins.tryEval (package.override { skills.no-such-skill = false; }).drvPath;
            in
            assert !unknown.success;
            pkgs.runCommand "skills-off" { nativeBuildInputs = [ pkgs.jq ]; } ''
              jq -e '.disabledSkills == ["system-config"]' ${off}/share/harness/manifest.json
              jq -e '.disabledSkills == []' ${package}/share/harness/manifest.json
              touch $out
            '';
          # agent-desktop: a desktop bundle's by default (its server and skills with it); a server's
          # bundle (the remote image's) never has it, nor anything of it in its closure.
          agent-desktop-server =
            let
              package = self.packages.${pkgs.stdenv.hostPlatform.system}.default;
              server = package.override { desktop = false; };
              forced = builtins.tryEval
                (package.override {
                  desktop = false;
                  bundled.agent-desktop = "hidden";
                }).drvPath;
              closure = pkgs.closureInfo { rootPaths = [ server ]; };
            in
            assert !forced.success;
            pkgs.runCommand "agent-desktop-server" { nativeBuildInputs = [ pkgs.jq ]; } ''
              jq -e '.bundled."agent-desktop".mode == "none" and (.bin | has("agent-desktop") | not) and ([.skills | keys[] | select(startswith("agent-desktop"))] == [])' \
                ${server}/share/harness/manifest.json
              if grep -- '-agent-desktop' ${closure}/store-paths; then
                echo "the server's bundle holds agent-desktop" >&2
                exit 1
              else
                jq -e '.bundled."agent-desktop".mode == "hidden" and (.bin | has("agent-desktop")) and (.skills | has("agent-desktop"))' \
                  ${package}/share/harness/manifest.json
                touch $out
              fi
            '';
          # telegram-mcp: in every bundle, on no PATH (the manifest names it), and it starts: with no
          # application's keys it says so, past its imports and its install guard. tele: on the user's
          # PATH in a desktop bundle, not in a server's.
          telegram-mcp-starts =
            let
              package = self.packages.${pkgs.stdenv.hostPlatform.system}.default;
              server = package.override { desktop = false; };
            in
            pkgs.runCommand "telegram-mcp-starts" { nativeBuildInputs = [ pkgs.jq ]; } ''
              manifest=${package}/share/harness/manifest.json
              jq -e '(.versions | has("telegram-mcp") and has("tele")) and .bundled.tele.mode == "path" and (.bundled | has("telegram-mcp") | not)' "$manifest"
              jq -e '.bundled.tele.mode == "none" and (.bin | has("telegram-mcp") and has("telegram-python"))' ${server}/share/harness/manifest.json
              test -x ${package}/bin/tele
              test ! -e ${server}/bin/tele
              server=$(jq -r '.bin."telegram-mcp"' "$manifest")
              python=$(jq -r '.bin."telegram-python"' "$manifest")
              if [ -e ${package}/bin/telegram-mcp ] || grep -qF "$(dirname "$server")" ${package}/bin/harness; then
                echo "telegram-mcp is on a PATH" >&2
                exit 1
              fi
              $python -c 'import telethon'
              mkdir work && cd work
              if env -i HOME=$PWD "$server" </dev/null >out 2>err; then
                echo "telegram-mcp started without the application's keys" >&2
                exit 1
              elif grep -q 'TELEGRAM_API_ID and TELEGRAM_API_HASH must be set' err && ! grep -q -e 'Refusing to start' -e Traceback err; then
                touch $out
              else
                echo "telegram-mcp failed otherwise than for the missing keys:" >&2
                cat err >&2
                exit 1
              fi
            '';
          # agentPackages: on harness's PATH (the launcher's), named in the manifest, never in bin/.
          agent-packages =
            let
              bundle = self.checks.${pkgs.stdenv.hostPlatform.system}.bundle-full;
            in
            pkgs.runCommand "agent-packages" { nativeBuildInputs = [ pkgs.jq ]; } ''
              manifest=${bundle}/share/harness/manifest.json
              jq -e '.agentPackages == [{ "name": "hello", "version": "${pkgs.hello.version}" }]' "$manifest"
              path=$(jq -r .agentPath "$manifest")
              test -x "$path/hello"
              grep -qF "$path" ${bundle}/bin/harness
              if [ -e ${bundle}/bin/hello ]; then
                echo "hello is linked in the bundle's bin/: it is on the user's PATH" >&2
                exit 1
              else
                touch $out
              fi
            '';
        }
      );

      # services.harness.hubs.<user>: a hub as a systemd service for each user (nix/module.nix).
      nixosModules.default = import ./nix/module.nix { inherit self; };

      # The OCI image of a machine of users' hubs behind a router (under s6): nix/remote-image.nix.
      lib.mkRemoteImage = import ./nix/remote-image.nix { inherit self nix2container; };

      # Ready recipes of an update of harness in its configuration, for the package's `update`: nix/update-recipes.nix.
      lib.update = import ./nix/update-recipes.nix;

      # Your machine's configuration with harness in it: home-manager, one repository (docs/operations/install.md).
      templates.config = {
        path = ./templates/config;
        description = "Your machine's configuration (home-manager) with harness in it, changed by its agents declaratively";
      };

      templates.remote = {
        path = ./templates/remote;
        description = "A remote harness deployment: its users' hubs behind one router on Fly.io (cage secrets, CI deploys)";
      };

      formatter = forAllSystems (pkgs: pkgs.nixfmt);
    };
}
