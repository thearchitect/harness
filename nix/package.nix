# The harness bundle: the `harness` command (TUI, node, agents: packages/ run
# by the bundled node), the bundled pi packages its agents load, plus every
# pinned MCP tool the extension registers (published to it through
# $HARNESS_MANIFEST). Further tools are bundled in a
# mode each (`bundledTools`; `.override { bundled = { go = "path"; }; }`):
# "none" leaves the tool out, "hidden" appends it to the agent's PATH only
# (the user's or the project's own wins), "path" also puts it on the user's
# PATH through the bundle's bin/ at a low priority. By default node and bun
# (runtimes of last resort) are on the user's PATH, ffmpeg, exiftool and the
# documents tools (`harness-python` with the office and PDF libraries, pandoc,
# fonts) on the agent's only, and the go and rust toolchains are not bundled.
# A desktop bundle also gives the agents the desktop of its machine
# (agent-desktop: on their PATH, the MCP server `desktop`, its own skill); a
# server's bundle never has it.
# Telegram: tele, the user's terminal client, on the user's PATH in a desktop
# bundle (a server's has none); telegram-mcp, the agents' Telegram MCP server
# (telegram-mcp.nix), in every bundle and on no PATH: the manifest names it.
# `agentPackages` (`.override { agentPackages = [ pkgs.libreoffice ]; }`) are
# the operator's own packages for harness: their bin/ on the PATH of harness
# (its hub, agents, their commands and terminals) at its end, as the hidden
# tools, never on the user's; the manifest and the agents' prompt name them.
# A desktop bundle (`desktop`, the default) carries the Harness app: kitty with
# harness's configuration (kitty/), on Linux with Mesa (harness-kitty.sh),
# placed among the system's apps by `harness __apps` and the hub; `harness-open`
# opens it. On macOS also the Finder Quick Action "Harness" (macos/),
# installed by `harness-setup`. A server's bundle (the remote image) has none.
{
  lib,
  callPackage,
  stdenv,
  stdenvNoCC,
  fetchurl,
  importNpmLock,
  nodejs,
  esbuild,
  patchelfUnstable,
  autoPatchelfHook,
  python3,
  libxcb,
  writeText,
  writeShellScriptBin,
  jq,
  runCommand,
  writeShellApplication,
  git,
  coreutils,
  replaceVars,
  runtimeShell,
  kitty,
  # macOS: the certificate harness signs its Harness.app with (packages/hub/src/macos-signing.ts)
  openssl,
  # macOS: Harness reads the TCC databases (macos-app/permissions.m)
  sqlite,
  mesa,
  libglvnd,
  terminus_font_ttf,
  util-linux,
  installShellFiles,
  gopls,
  rust-analyzer,
  # The shell parser of the commands' recording (tools/record.ts).
  shfmt,
  pnpm,
  ripgrep,
  fd,
  micro,
  cage,
  # Banners (packages/extension/src/banner/): .flf fonts, .tlf fonts, frames; on no PATH.
  figlet,
  toilet,
  boxes,
  bun,
  ffmpeg-headless,
  exiftool,
  pandoc,
  dejavu_fonts,
  liberation_ttf,
  makeFontsConf,
  go,
  rustc,
  cargo,
  clippy,
  rustfmt,
  # The real browser of the `browser` MCP server (flake.nix picks it per platform).
  browser,
  # Telegram (flake.nix): the agents' MCP server (telegram-mcp.nix) and the user's client.
  telegramMcp,
  tele,
  harnessSrc,
  # Modes of the bundled tools over their defaults (bundledTools).
  bundled ? { },
  # The operator's packages for harness alone: on its PATH, not on the user's.
  agentPackages ? [ ],
  # The Harness app (kitty, on Linux Mesa): a machine with a desktop; a server's bundle goes without.
  desktop ? true,
  # Bundled skills turned off: { system-config = false; } (docs/extending/skills.md).
  skills ? { },
  # How the configuration that installs this package updates harness in it, for the panel's update
  # and `harness update` (docs/operations/install.md): { dir; bump; build; switch; lock?; stage?; },
  # harness.lib.update's ready ones (nix/update-recipes.nix). None: it updates harness its own way.
  update ? null,
}:
let
  system = stdenv.hostPlatform.system;
  sources = lib.importJSON ./sources.json;
  npmLock = lib.importJSON ./npm/package-lock.json;
  npmVersion = name: npmLock.packages."node_modules/${name}".version;
  asset = id: sources.${id}.assets.${system} or (throw "${id}: no release asset for ${system}");

  harnessVersion = harnessSrc.shortRev or harnessSrc.dirtyShortRev or "dev";

  # --------------------------------------------------------------------------
  # Components
  # --------------------------------------------------------------------------

  # The harness sources (TypeScript; packages/ resolve each other through package.json
  # `imports` and their npm dependencies, nix/npm, through node_modules next to it) and
  # their process entries built into dist/ (nix/dist.ts): processes run dist/<entry>.js,
  # prompts, skills and documents are read from the sources beside it.
  app = stdenvNoCC.mkDerivation {
    pname = "harness-app";
    version = harnessVersion;
    src = lib.fileset.toSource {
      root = ../.;
      fileset = lib.fileset.unions [
        ../packages
        ../docs
        ../package.json
        ../tsconfig.json
        ../LICENSE
        ../README.md
      ];
    };
    nativeBuildInputs = [ nodejs ];
    buildPhase = ''
      runHook preBuild
      ln -s ${nodeModules} node_modules
      node ${./dist.ts} ${lib.getExe esbuild} .
      rm node_modules
      runHook postBuild
    '';
    # docs/ links into pi/ (../pi/coding-agent/docs/…): the pi packages of this bundle, so the
    # links point at the documents of the pi that runs.
    installPhase = ''
      runHook preInstall
      cp -r . $out
      ln -s ${nodeModules} $out/node_modules
      mkdir $out/pi
      ln -s ${nodeModules}/@earendil-works/pi-coding-agent $out/pi/coding-agent
      ln -s ${nodeModules}/@earendil-works/pi-tui $out/pi/tui
      ln -s ${nodeModules}/@earendil-works/pi-ai $out/pi/ai
      ln -s ${nodeModules}/@earendil-works/pi-agent-core $out/pi/agent-core
      # a copy, not a link: the running holder's own file keeps this app (browser/holder.ts)
      install -Dm755 ${browserHolder}/bin/harness-browser-holder $out/libexec/harness-browser-holder
      cp -r ${browserExtension} $out/browser-extension
      runHook postInstall
    '';
  };

  # harness's icon in every format (icons.nix): the apps, the web, the desktop entry.
  icons = callPackage ./icons.nix { };

  # The app (Expo + React Native): its web build is served by hubs and `harness app`.
  appBuild = callPackage ./app.nix { inherit nodejs icons; };

  # pi, the bundled pi packages and the npm-distributed MCP servers, from one
  # generated lockfile (nix/npm). Install scripts are skipped: none of the
  # bundled packages needs them (onnxruntime-node's only downloads optional GPU
  # providers; prebuilt native modules ship in the packages) but node-pty on
  # Linux, whose addon is built here by node-gyp against this node (macOS
  # takes the package's prebuilds).
  npmTools = importNpmLock.buildNodeModules {
    npmRoot = ./npm;
    # npm writes a GitHub dependency as git+ssh (a key the builder has not): fetched over https
    packageLock =
      let
        lock = lib.importJSON ./npm/package-lock.json;
        overHttps =
          module:
          if lib.hasPrefix "git+ssh://git@github.com/" (module.resolved or "") then
            module // { resolved = "git+https://github.com/" + lib.removePrefix "git+ssh://git@github.com/" module.resolved; }
          else
            module;
      in
      lock // { packages = lib.mapAttrs (_: overHttps) lock.packages; };
    inherit nodejs;
    # named by its own inputs (the lockfile), never by the commit: a change of harness's sources
    # leaves it built
    derivationArgs = {
      pname = "harness-npm-tools";
      version = npmVersion "@earendil-works/pi-coding-agent";
      npmRebuildFlags = [ "--ignore-scripts" ];
      nativeBuildInputs = lib.optionals stdenv.hostPlatform.isLinux [
        patchelfUnstable
        autoPatchelfHook
        python3
      ];
      buildInputs = lib.optionals stdenv.hostPlatform.isLinux [
        stdenv.cc.cc.lib
        libxcb # pi-tui's X11 clipboard addon
      ];
      # The installed lockfiles point at every npm tarball in the store
      # (importNpmLock rewrites `resolved`); dropping them keeps the tarballs
      # out of the runtime closure.
      postInstall = ''
        rm -f $out/package.json $out/package-lock.json $out/node_modules/.package-lock.json
        # fixes of libraries harness needs before their releases have them (nix/npm/patches/: each
        # names its package, the version it was made for, when it goes and the test that proves it;
        # docs/architecture.md, Patches). Applied exactly, to that version only, or the build fails:
        # a library updated under a patch is told at once, never patched by a guess
        for fix in ${./npm/patches}/*.patch; do
          package=$(sed -n 's/^Package: //p' "$fix")
          made=$(sed -n 's/^Version: //p' "$fix")
          if [ -z "$package" ] || [ -z "$made" ]; then
            echo "$fix: no Package or Version in its header" >&2
            exit 1
          fi
          installed=$(python3 -c 'import json, sys; print(json.load(open(sys.argv[1]))["version"])' "$out/node_modules/$package/package.json")
          if [ "$installed" != "$made" ]; then
            echo "$fix: made for $package $made, installed is $installed: see whether the release has the fix (drop the patch) or make it again" >&2
            exit 1
          fi
          patch -p1 --forward --fuzz=0 --no-backup-if-mismatch -d "$out/node_modules/$package" < "$fix"
        done
        # pi-ask-user ships TypeScript only (node strips no types in node_modules) and harness takes
        # its tool definition as a library, by a plain import: its own files compiled into
        # harness.js at its root (a name with no TypeScript of its own, so harness type-checks its
        # declaration, not pi-ask-user's sources), every package it imports left an import (the
        # process's one pi, one typebox: the name pi's loader gives @sinclair/typebox). Its
        # createRequire reads ./package.json beside it: its own URL is fixed here, so the module
        # finds it wherever it is bundled into
        ${lib.getExe esbuild} $out/node_modules/pi-ask-user/index.ts --bundle --format=esm --platform=node \
          --packages=external --alias:@sinclair/typebox=typebox --log-level=warning \
          "--define:import.meta.url=\"file://$out/node_modules/pi-ask-user/harness.js\"" \
          --outfile=$out/node_modules/pi-ask-user/harness.js
        # @themakers/proxy comes from its git tag (nix/npm/package.json): TypeScript only, its build
        # (prepare) never ran; its client compiled into harness.js beside it the same way, undici left
        # an import (the process's one); its directory is a link to its git checkout: a copy of it here
        themakers=$out/node_modules/@themakers/proxy
        checkout=$(readlink -f $themakers)
        rm $themakers
        cp -r $checkout $themakers
        chmod -R u+w $themakers
        ${lib.getExe esbuild} $out/node_modules/@themakers/proxy/src/client/index.ts --bundle --format=esm --platform=node \
          --packages=external --log-level=warning \
          --outfile=$out/node_modules/@themakers/proxy/harness.js
        # its package's exports name what harness imports
        ${nodejs}/bin/node -e '
          const fs = require("node:fs");
          const manifest = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
          manifest.exports = { ...manifest.exports, "./harness.js": "./harness.js" };
          fs.writeFileSync(process.argv[1], JSON.stringify(manifest, null, 2) + "\n");
        ' $out/node_modules/@themakers/proxy/package.json
        # pi's way to rename a fork (its docs/cli-integration.md, "Fork and rebrand Pi"): the
        # library names itself harness, keeps its agent directory in ~/.harness/agent
        # (HARNESS_CODING_AGENT_DIR) and a project's resources in <project>/.harness/. Its
        # package.json is exported too: magic-context finds the library's own CLI through it to
        # run its historian (a child of the agent, never a command on PATH)
        find $out/node_modules -path '*/@earendil-works/pi-coding-agent/package.json' | while read -r manifest; do
          ${nodejs}/bin/node -e '
            const fs = require("node:fs");
            const manifest = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
            manifest.piConfig = { name: "harness", configDir: ".harness" };
            manifest.exports = { ...manifest.exports, "./package.json": "./package.json" };
            fs.writeFileSync(process.argv[1], JSON.stringify(manifest, null, 2) + "\n");
          ' "$manifest"
        done
      ''
      + (
        if stdenv.hostPlatform.isLinux then
          ''
            (
              cd $out/node_modules/node-pty
              HOME=$TMPDIR ${nodejs}/bin/node ${nodejs}/lib/node_modules/npm/node_modules/node-gyp/bin/node-gyp.js \
                rebuild --nodedir=${nodejs}
              find build -mindepth 1 -maxdepth 1 ! -name Release -exec rm -rf {} +
              find build/Release -mindepth 1 ! -name '*.node' -exec rm -rf {} +
            )
          ''
        else
          ''
            chmod +x $out/node_modules/node-pty/prebuilds/darwin-*/spawn-helper
          ''
      );
      # npm cannot detect the libc inside the sandbox and installs sharp's musl
      # builds next to the glibc ones; they can never load here.
      preFixup = lib.optionalString stdenv.hostPlatform.isLinux ''
        rm -rf $out/node_modules/@img/*-linuxmusl-*
      '';
      # onnxruntime-node ships GPU execution providers that link CUDA/TensorRT;
      # they are loaded only on request, never by the bundled packages.
      autoPatchelfIgnoreMissingDeps = [
        "libcuda.so.1"
        "libcudart.so.*"
        "libcublas*.so.*"
        "libcudnn*.so.*"
        "libcufft.so.*"
        "libcurand.so.*"
        "libnvinfer*.so.*"
        "libnvonnxparser.so.*"
      ];
    };
  };
  nodeModules = "${npmTools}/node_modules";

  lightpanda = stdenv.mkDerivation {
    pname = "lightpanda";
    inherit (sources.lightpanda) version;
    src = fetchurl { inherit (asset "lightpanda") url hash; };
    dontUnpack = true;
    nativeBuildInputs = lib.optionals stdenv.hostPlatform.isLinux [ autoPatchelfHook ];
    installPhase = ''
      runHook preInstall
      install -Dm755 $src $out/bin/lightpanda
      runHook postInstall
    '';
  };

  # agent-desktop (vercel-labs/agent-desktop): the desktop of this machine for the agents — apps'
  # windows as accessibility trees, clicks, keys, text, screenshots; its MCP server `desktop`
  # (deps.ts). The release binary with its helper beside it, a regular file of one link as the
  # binary checks it before it runs it: macOS's clipboard helper, Linux's X11 clipboard owner.
  # Stripped and (on macOS) signed by its release: left as it is.
  agentDesktop = stdenv.mkDerivation {
    pname = "agent-desktop";
    inherit (sources.agent-desktop) version;
    src = fetchurl { inherit (asset "agent-desktop") url hash; };
    # the archive has no directory of its own
    sourceRoot = ".";
    dontStrip = true;
    nativeBuildInputs = lib.optionals stdenv.hostPlatform.isLinux [ autoPatchelfHook ];
    # libgcc_s, libm, libc: AT-SPI is reached over D-Bus, never linked
    buildInputs = lib.optionals stdenv.hostPlatform.isLinux [ stdenv.cc.cc.lib ];
    installPhase = ''
      runHook preInstall
      install -Dm755 agent-desktop $out/bin/agent-desktop
      install -Dm755 ${agentDesktopHelper} $out/bin/${agentDesktopHelper}
      runHook postInstall
    '';
  };
  agentDesktopHelper = if stdenv.hostPlatform.isDarwin then "agent-desktop-macos-helper" else "agent-desktop-linux-clipboard-owner";
  # Its skill is its own (`agent-desktop skills get`), as cage's: it describes the tool exactly as
  # its version works. The shared loop alone: it sends the agent to `agent-desktop skills get
  # platform`, which prints the skill of the platform it runs on, so the bundle is the same text on
  # every system. Named without its version: its path stays put across the tool's updates.
  agentDesktopSkill = runCommand "agent-desktop-skill" { } ''
    export HOME=$TMPDIR
    mkdir -p $out/agent-desktop
    ${agentDesktop}/bin/agent-desktop skills get agent-desktop | ${lib.getExe jq} -er .data.content > $out/agent-desktop/SKILL.md
    grep -q '^name: agent-desktop$' $out/agent-desktop/SKILL.md
  '';

  # The native TypeScript 7 language server: the platform package npm installs
  # next to `typescript` (whose API lsp/ loads from the same version).
  tsgoPlatform =
    {
      x86_64-linux = "linux-x64";
      aarch64-linux = "linux-arm64";
      aarch64-darwin = "darwin-arm64";
    }
    .${system} or (throw "typescript: no native build for ${system}");
  tsgo = "${nodeModules}/@typescript/typescript-${tsgoPlatform}/lib/tsc";

  # The documents tools' Python: its own name, since the agent's PATH ends with
  # the hidden tools and a system python3 (always there on macOS) would come
  # first, without these libraries.
  documentsFonts = makeFontsConf {
    fontDirectories = [
      dejavu_fonts
      liberation_ttf
    ];
  };
  documentsEnv = python3.withPackages (p: [
    p.python-docx
    p.openpyxl
    p.python-pptx
    p.pypdf
    # without its own tests: they pull pandas-stubs, whose tests pull tables, and tables 3.11.1
    # fails its own (blosc2, HDF5) in nixpkgs cdaea04; none of them is pdfplumber's at run time.
    # Goes when nixpkgs builds tables again; tests/smoke/documents.test.ts reads PDFs with it.
    (p.pdfplumber.overridePythonAttrs { doCheck = false; })
    p.weasyprint
  ]);
  documentsPython = writeShellScriptBin "harness-python" ''
    export FONTCONFIG_FILE=${documentsFonts}
    exec ${documentsEnv}/bin/python3 "$@"
  '';
  # pandoc prints PDF through this environment's weasyprint (--pdf-engine=weasyprint), with its fonts.
  documentsPandoc = writeShellScriptBin "pandoc" ''
    export FONTCONFIG_FILE=${documentsFonts}
    export PATH="${documentsEnv}/bin:$PATH"
    exec ${lib.getExe pandoc} "$@"
  '';

  # Tools bundled in a mode (`bundled` over `default`, one of `modes`), each
  # its packages with the executables "path" links into the bundle's bin/.
  # node is pi's own runtime, ffmpeg and exiftool are always the agent's: they
  # cannot be left out.
  bundledTools = {
    node = {
      default = "path";
      modes = [
        "hidden"
        "path"
      ];
      version = nodejs.version;
      contents = [
        {
          package = nodejs;
          bins = [
            "node"
            "npm"
            "npx"
          ];
        }
      ];
    };
    bun = {
      default = "path";
      modes = [
        "hidden"
        "path"
      ];
      version = bun.version;
      contents = [
        {
          package = bun;
          bins = [
            "bun"
            "bunx"
          ];
        }
      ];
    };
    ffmpeg = {
      default = "hidden";
      modes = [
        "hidden"
        "path"
      ];
      version = ffmpeg-headless.version;
      contents = [
        {
          package = ffmpeg-headless;
          bins = [
            "ffmpeg"
            "ffprobe"
          ];
        }
      ];
    };
    exiftool = {
      default = "hidden";
      modes = [
        "hidden"
        "path"
      ];
      version = exiftool.version;
      contents = [
        {
          package = exiftool;
          bins = [ "exiftool" ];
        }
      ];
    };
    # Documents read, converted and made (the `documents` skill): Python with
    # the office and PDF libraries under its own name, pandoc, and fonts of
    # their own (a PDF looks the same on every machine).
    documents = {
      default = "hidden";
      modes = [
        "none"
        "hidden"
        "path"
      ];
      version = "pandoc ${pandoc.version}, weasyprint ${python3.pkgs.weasyprint.version}";
      contents = [
        {
          package = documentsPython;
          bins = [ "harness-python" ];
        }
        {
          package = documentsPandoc;
          bins = [ "pandoc" ];
        }
      ];
    };
    go = {
      default = "none";
      modes = [
        "none"
        "hidden"
        "path"
      ];
      version = go.version;
      contents = [
        {
          package = go;
          bins = [
            "go"
            "gofmt"
          ];
        }
      ];
    };
    # The C compiler is rustc's linker.
    rust = {
      default = "none";
      modes = [
        "none"
        "hidden"
        "path"
      ];
      version = rustc.version;
      contents = [
        {
          package = rustc;
          bins = [
            "rustc"
            "rustdoc"
          ];
        }
        {
          package = cargo;
          bins = [ "cargo" ];
        }
        {
          package = clippy;
          bins = [
            "cargo-clippy"
            "clippy-driver"
          ];
        }
        {
          package = rustfmt;
          bins = [
            "rustfmt"
            "cargo-fmt"
          ];
        }
        {
          package = stdenv.cc;
          bins = [
            "cc"
            "c++"
          ];
        }
      ];
    };
    # The desktop of this machine for the agents (agentDesktop): a desktop bundle's; a server's
    # has no desktop to work in, so never in it.
    agent-desktop = {
      default = if desktop then "hidden" else "none";
      modes =
        if desktop then
          [
            "none"
            "hidden"
            "path"
          ]
        else
          [ "none" ];
      version = agentDesktop.version;
      contents = [
        {
          package = agentDesktop;
          # its helper is found beside the binary's real path: "path" links the binary alone
          bins = [ "agent-desktop" ];
        }
      ];
    };
    # The user's Telegram in the terminal: a client for a person at a desktop, never the agents'
    # (they reach Telegram through telegram-mcp), so never hidden; a server's bundle has none.
    tele = {
      default = if desktop then "path" else "none";
      modes =
        if desktop then
          [
            "none"
            "path"
          ]
        else
          [ "none" ];
      version = tele.version;
      contents = [
        {
          package = tele;
          bins = [ "tele" ];
        }
      ];
    };
  };
  unknownBundled = lib.attrNames (removeAttrs bundled (lib.attrNames bundledTools));
  bundledModes = lib.mapAttrs (
    id: tool:
    let
      mode = bundled.${id} or tool.default;
    in
    assert lib.assertOneOf "bundled.${id}" mode tool.modes;
    mode
  ) bundledTools;
  installedTools = lib.filterAttrs (id: _: bundledModes.${id} != "none") bundledTools;
  toolsOnPath = lib.filterAttrs (id: _: bundledModes.${id} == "path") bundledTools;
  agentDesktopInstalled = bundledModes.agent-desktop != "none";
  toolPackages = tool: map (content: content.package) tool.contents;

  # Bundled pi packages: every agent loads them after the harness extension, in
  # this order (as package directories: their extensions and skills); the TUI
  # loads their renderers.
  piPackages = [
    "@cortexkit/pi-magic-context"
  ];

  # The cage skill is cage's own (`cage skill`): it always matches the bundled cage.
  cageSkill = runCommand "cage-skill" { } ''
    mkdir -p $out/cage
    ${cage}/bin/cage skill > $out/cage/SKILL.md
    grep -q '^name: cage$' $out/cage/SKILL.md
  '';

  # git review (nix/git-review/): a branch's commits as staged changes in the working copy, the
  # operator's edits on top; on PATH as git's subcommand. Its tests are its selftest
  # (tests/git-review.test.ts); shellcheck runs here.
  gitReview = writeShellApplication {
    name = "git-review";
    runtimeInputs = [
      git
      coreutils
    ];
    text = builtins.readFile ./git-review/git-review.sh;
  };
  # Its manual page (git review --help opens it), its shells' completions, its skill — its own
  # (`git review skill`), as cage's.
  gitReviewShare = runCommand "git-review-share" { } ''
    export HOME=$TMPDIR
    mkdir -p $out/share/man/man1 $out/share/bash-completion/completions $out/share/zsh/site-functions \
      $out/share/fish/vendor_completions.d $out/git-review
    if ${gitReview}/bin/git-review help | grep -q -e '^[.]' -e '[\]'; then
      echo "git review help has a line roff would read as a request: its manual page would be wrong" >&2
      exit 1
    fi
    {
      printf '%s\n' '.TH GIT-REVIEW 1 "" "harness" "git review"' '.SH NAME' \
        'git-review \- review a range of commits of the current branch in the working copy itself' \
        '.SH DESCRIPTION' '.nf'
      ${gitReview}/bin/git-review help
      printf '%s\n' '.fi'
    } > $out/share/man/man1/git-review.1
    cp ${./git-review/git-review.bash} $out/share/bash-completion/completions/git-review
    cp ${./git-review/_git-review} $out/share/zsh/site-functions/_git-review
    cp ${./git-review/git-review.fish} $out/share/fish/vendor_completions.d/git-review.fish
    ${gitReview}/bin/git-review skill > $out/git-review/SKILL.md
    grep -q '^name: git-review$' $out/git-review/SKILL.md
  '';

  # shfmt's syntax tree is a contract of tools/record.ts: operators as their text ("|", ">"), and a
  # tree it changed printed back (--from-json). A shfmt that does otherwise (3.13 and before encode
  # operators as numbers) fails the build, never a command.
  shfmtChecked = runCommand "shfmt-format-checked-${shfmt.version}" { } ''
    tree=$(printf 'a | b > f' | ${lib.getExe shfmt} --to-json -ln bash)
    printed=$(printf '%s' "$tree" | ${lib.getExe shfmt} --from-json -ln bash)
    if printf '%s' "$tree" | grep -Eq '"Op": ?"\|"' && printf '%s' "$tree" | grep -Eq '"Op": ?">"' && [ "$printed" = 'a | b >f' ]; then
      mkdir -p $out/bin
      ln -s ${lib.getExe shfmt} $out/bin/shfmt
    else
      echo "shfmt ${shfmt.version} encodes operators, or prints a tree back, otherwise than tools/record.ts reads:" >&2
      printf '%s\n%s\n' "$tree" "$printed" >&2
      exit 1
    fi
  '';

  # The tap of a recorded command's pipes (tools/record.ts): GNU tee, which writes to a file it opens
  # by its path (/dev/fd/N); its GNU options and messages are what the recording relies on.
  teeChecked = runCommand "tee-gnu-checked-${coreutils.version}" { } ''
    if ${coreutils}/bin/tee --version | grep -q 'GNU coreutils'; then
      mkdir -p $out/bin
      ln -s ${coreutils}/bin/tee $out/bin/tee
    else
      echo "${coreutils}/bin/tee is not GNU tee" >&2
      exit 1
    fi
  '';

  # The extension of the machine's browser (packages/browser-extension): its way out, set as the hub
  # decides. Chrome loads it unpacked from the app's copy (browser/extension-link.ts).
  browserExtension = stdenvNoCC.mkDerivation {
    name = "harness-browser-extension"; # its sources decide it, not the commit
    src = lib.fileset.toSource {
      root = ../.;
      fileset = lib.fileset.unions [
        ../package.json
        ../packages/browser-extension/src
        ../packages/protocol/src/browser-extension.ts
      ];
    };
    buildPhase = ''
      runHook preBuild
      for entry in background popup; do
        ${lib.getExe esbuild} packages/browser-extension/src/$entry.ts --bundle --format=esm \
          --platform=browser --target=chrome120 --outfile=out/$entry.js
      done
      cp packages/browser-extension/src/manifest.json packages/browser-extension/src/popup.html out/
      runHook postBuild
    '';
    installPhase = ''
      cp -r out $out
    '';
  };

  # The holder of the machine's browser (browser-holder.c): Chrome on its pipe beyond the hub's life,
  # the browser's proxy beside it; on macOS the browser runs as its own responsible process for the
  # privacy checks, so a page asking for the camera asks in the browser's name instead of killing it
  # (`--spawn`: a session's own browser so). The node the proxy runs on is in its closure; the bundle
  # runs a copy inside the app (app/libexec): a running holder keeps what its proxy and the
  # browser's extension run from out of the garbage collector's reach.
  browserHolder = stdenv.mkDerivation {
    name = "harness-browser-holder"; # its source and node decide it, not the commit
    src = ./browser-holder.c;
    dontUnpack = true;
    buildPhase = ''
      $CC -O2 -Wall -Wextra -Werror -DHARNESS_CLOSURE='"${nodejs}"' -o harness-browser-holder $src
    '';
    installPhase = ''
      install -Dm755 harness-browser-holder $out/bin/harness-browser-holder
    '';
    meta.mainProgram = "harness-browser-holder";
  };

  # macOS: the system's web browser that is harness's browser (browser-app/): each link goes to
  # `harness browser run <link>`; its copy in ~/Applications names the harness it runs
  # (packages/hub/src/browser-app.ts). Its icon is the icon of the browser it opens (Google Chrome's:
  # unfree like Chrome itself, and like it never exported to the binary cache, which is Linux's).
  # Its identifier here is `….unplaced`: the real one is the placed copy's alone (packages/hub/src/apps.ts).
  browserApp = stdenv.mkDerivation {
    name = "harness-browser-app"; # its sources and the browser's icon decide it, not the commit
    src = ./browser-app;
    buildPhase = ''
      $CC -O2 -Wall -Wextra -Werror -fobjc-arc -framework AppKit -o harness-browser main.m
    '';
    installPhase = ''
      app="$out/Applications/Harness Browser.app"
      install -Dm755 harness-browser "$app/Contents/MacOS/harness-browser"
      install -Dm644 Info.plist "$app/Contents/Info.plist"
      install -Dm644 "${browser}/Applications/Google Chrome.app/Contents/Resources/app.icns" "$app/Contents/Resources/app.icns"
    '';
  };

  # Read through extension/src/manifest.ts (deps.ts, the CLI, the diagrams' rasterizing in
  # tui/src/diagram-raster.ts): absolute
  # paths and versions of everything harness registers, reports or reads at run time. The bundle's
  # names its commit; the development shell's (devManifest) names `dev`, so that the shell is made
  # of Nix's inputs alone and a change of the sources leaves it built.
  manifestOf = version: writeText "harness-manifest.json" (
    builtins.toJSON {
      harness = version;
      versions = {
        pi = npmVersion "@earendil-works/pi-coding-agent";
        lightpanda = lightpanda.version;
        typescript = npmVersion "typescript";
        gopls = gopls.version;
        shfmt = shfmt.version;
        rust-analyzer = rust-analyzer.version;
        playwright-mcp = npmVersion "@playwright/mcp";
        chrome-devtools-mcp = npmVersion "chrome-devtools-mcp";
        patchright = npmVersion "patchright";
        browser = "${lib.getName browser} ${browser.version}";
        pnpm = pnpm.version;
        cage = cage.version;
        telegram-mcp = telegramMcp.version;
        figlet = figlet.version;
        toilet = toilet.version;
        boxes = boxes.version;
      }
      // lib.mapAttrs (_: tool: tool.version) installedTools
      // lib.optionalAttrs desktop { kitty = kitty.version; }
      // lib.genAttrs piPackages npmVersion;
      # The modes of the bundled tools, the executables "path" links and the
      # agent's PATH entries of the installed ones (nix/smoke.sh checks them).
      bundled = lib.mapAttrs (
        id: tool:
        {
          mode = bundledModes.${id};
          bins = lib.concatMap (content: content.bins) tool.contents;
        }
        // lib.optionalAttrs (bundledModes.${id} != "none") { path = lib.makeBinPath (toolPackages tool); }
      ) bundledTools;
      # Package directories: pi itself, the bundled pi packages, and typescript
      # (the API of the TypeScript language server, loaded by lsp/).
      packages = {
        pi = "${nodeModules}/@earendil-works/pi-coding-agent";
        typescript = "${nodeModules}/typescript";
      }
      // lib.genAttrs piPackages (p: "${nodeModules}/${p}");
      # What every agent loads after the harness extension, in order.
      piExtensions = map (p: "${nodeModules}/${p}") piPackages;
      bin = {
        lightpanda = "${lightpanda}/bin/lightpanda";
        inherit tsgo;
        gopls = lib.getExe gopls;
        shfmt = "${shfmtChecked}/bin/shfmt";
        tee = "${teeChecked}/bin/tee";
        rust-analyzer = lib.getExe rust-analyzer;
        playwright-mcp = "${nodeModules}/.bin/playwright-mcp";
        chrome-devtools-mcp = "${nodeModules}/.bin/chrome-devtools-mcp";
        # The `browser` MCP server runs on the bundle's node.
        node = lib.getExe nodejs;
        browser = lib.getExe browser;
        cage = "${cage}/bin/cage"; # cage sets no meta.mainProgram
        # a checkout's (the bundle's own is in its app: browser/holder.ts)
        browserHolder = lib.getExe browserHolder;
        browserExtension = "${browserExtension}";
      }
      # Telegram's MCP server, and its environment's Python (Telethon) for the login: on no PATH
      // {
        telegram-mcp = "${telegramMcp}/bin/telegram-mcp";
        telegram-python = "${telegramMcp}/bin/python";
      }
      # banners (banner/draw.ts): never on a PATH
      // {
        figlet = "${figlet}/bin/figlet";
        toilet = "${toilet}/bin/toilet";
        boxes = "${boxes}/bin/boxes";
      }
      # the MCP server `desktop` runs it (deps.ts)
      // lib.optionalAttrs agentDesktopInstalled {
        agent-desktop = "${agentDesktop}/bin/agent-desktop";
      }
      // lib.optionalAttrs stdenv.hostPlatform.isDarwin {
        browserApp = "${browserApp}/Applications/Harness Browser.app";
      }
      # macOS: harness's own signing of its Harness.app, hidden (never on a PATH)
      // lib.optionalAttrs (stdenv.hostPlatform.isDarwin && desktop) {
        openssl = "${lib.getBin openssl}/bin/openssl";
      }
      # Linux: the fonts a browser falls back to where the system has no fontconfig (a server, a
      # build's sandbox): Chrome aborts drawing its own pages without one
      // lib.optionalAttrs stdenv.hostPlatform.isLinux { browserFonts = "${documentsFonts}"; };
      # The operator's packages for harness (their names and versions: the prompt
      # and the dependencies report) and their PATH entries (nix/smoke.sh, bundle.test.ts).
      agentPackages = map (p: {
        name = lib.getName p;
        version = p.version or "";
      }) agentPackages;
      agentPath = lib.makeBinPath agentPackages;
      # Files read at run time: resvg's WebAssembly and the fonts Mermaid's diagrams are measured
      # with (Arial's metrics) and rasterized in (tui/src/diagram-raster.ts)
      files = {
        resvgWasm = "${nodeModules}/@resvg/resvg-wasm/index_bg.wasm";
        diagramFonts = map (style: "${liberation_ttf}/share/fonts/truetype/LiberationSans-${style}.ttf") [
          "Regular"
          "Bold"
          "Italic"
          "BoldItalic"
        ];
      };
      # Banners (banner/draw.ts): toilet's own fonts (harness's are in its sources: share/harness/fonts)
      # and boxes' designs, the only ones it reads
      banner = {
        toiletFonts = "${toilet}/share/figlet";
        boxesConfig = "${boxes}/share/boxes/boxes-config";
      };
      # the configuration's update (hub/updates.ts, cli/src/update/)
      update =
        if update == null then
          null
        else if !(builtins.all (key: builtins.isString (update.${key} or null)) [ "dir" "bump" "build" "switch" ]) then
          throw "harness: update needs dir, bump, build and switch, each a string (harness.lib.update has ready ones)"
        else
          update;
      # Bundled skills the package turned off (index.ts leaves them out); a name it has not is an error.
      disabledSkills =
        let
          known = [
            "web-research"
            "testing"
            "system-config"
            "server"
            "browser"
            "documents"
            "cage"
            "git-review"
            "agent-desktop"
          ];
          unknown = lib.filter (name: !(lib.elem name known)) (lib.attrNames skills);
        in
        if unknown != [ ] then
          throw "harness: skills: no bundled skill ${lib.concatStringsSep ", " unknown} (there are ${lib.concatStringsSep ", " known})"
        else
          lib.attrNames (lib.filterAttrs (_: on: !on) skills);
      # Skills generated from bundled tools (index.ts registers them).
      skills = {
        cage = "${cageSkill}/cage/SKILL.md";
        git-review = "${gitReviewShare}/git-review/SKILL.md";
      }
      // lib.optionalAttrs agentDesktopInstalled { agent-desktop = "${agentDesktopSkill}/agent-desktop/SKILL.md"; };
    }
  );
  manifest = manifestOf harnessVersion;
  devManifest = manifestOf "dev";

  # Bundled tools on PATH, with telemetry off unless the user sets otherwise
  # (as deps.ts runs them).
  lightpandaCli = writeShellScriptBin "lightpanda" ''
    export LIGHTPANDA_DISABLE_TELEMETRY="''${LIGHTPANDA_DISABLE_TELEMETRY-true}"
    exec ${lightpanda}/bin/lightpanda "$@"
  '';
  chromeDevtoolsMcpCli = writeShellScriptBin "chrome-devtools-mcp" ''
    export CHROME_DEVTOOLS_MCP_NO_USAGE_STATISTICS="''${CHROME_DEVTOOLS_MCP_NO_USAGE_STATISTICS-1}"
    exec ${nodeModules}/.bin/chrome-devtools-mcp "$@"
  '';

  # launcher { manifest; web } <entry of a process: name → its file, a shell expression> → body of the
  # `harness` command. `web`: the app's web build served unless HARNESS_APP_WEB names another; null:
  # HARNESS_APP_WEB's alone (the development shell's harness-dev: nix/check.sh builds the web).
  launcher =
    { manifest, web }:
    entry: ''
    # a Tab of the shell: the completions alone, nothing of the window loads
    if [ "''${1-}" = __complete ]; then
      shift
      exec ${lib.getExe nodejs} ${entry "complete"} "$@"
    fi
    export HARNESS_MANIFEST=${manifest}
    # the command itself as it was run (a profile's link stays across updates): what the system
    # runs for a link (packages/hub/src/browser-app.ts)
    export HARNESS_EXECUTABLE="$0"
    ${
      if web != null then
        ''export HARNESS_APP_WEB="''${HARNESS_APP_WEB:-${web}}"''
      else
        "# the app's web build: HARNESS_APP_WEB's alone"
    }
    export PI_SKIP_VERSION_CHECK=1
    export PI_TELEMETRY="''${PI_TELEMETRY-0}"
    # the prompt editor (Ctrl/Alt+G) when $HARNESS_EDITOR names none: kept off the PATH
    export HARNESS_BUNDLED_EDITOR=${lib.getExe micro}
    export PATH="${
      lib.makeBinPath [
        ripgrep
        fd
      ]
    }:$PATH:${lib.makeBinPath ((lib.concatMap toolPackages (lib.attrValues installedTools)) ++ agentPackages)}"
    exec ${lib.getExe nodejs} ${entry "cli"} "$@"
  '';

  # harness-dev: the same command (same pinned pi, packages and tools) running
  # a harness working tree ($HARNESS_DEV_DIR, default: the current directory).
  # Edit the checkout and restart: no rebuild needed. The bundle's runs with its manifest and web
  # build; the development shell's with the shell's (devManifest, the web of HARNESS_APP_WEB).
  devFor =
    { manifest, web }:
    writeShellScriptBin "harness-dev" (
    ''
      HARNESS_DEV_DIR="$(cd "''${HARNESS_DEV_DIR:-$PWD}" && pwd)"
      if [[ "$(${lib.getExe nodejs} -p 'require(process.argv[1]).name' "$HARNESS_DEV_DIR/package.json" 2>/dev/null)" != harness ]]; then
        echo "harness-dev: $HARNESS_DEV_DIR is not a harness checkout (run it from one or set HARNESS_DEV_DIR)" >&2
        exit 1
      fi
      # The npm dependencies, as in the bundle: the checkout's node_modules
      # (gitignored) points at the bundle's.
      if [[ -L "$HARNESS_DEV_DIR/node_modules" || ! -e "$HARNESS_DEV_DIR/node_modules" ]]; then
        ln -sfn ${nodeModules} "$HARNESS_DEV_DIR/node_modules"
      else
        echo "harness-dev: $HARNESS_DEV_DIR/node_modules is not a symlink; remove it so harness-dev can point it at the bundle's node_modules" >&2
        exit 1
      fi
      # the app's own modules (Metro and its type check), the same way
      if [[ -L "$HARNESS_DEV_DIR/packages/app/node_modules" || ! -e "$HARNESS_DEV_DIR/packages/app/node_modules" ]]; then
        ln -sfn ${appBuild.appModules}/node_modules "$HARNESS_DEV_DIR/packages/app/node_modules"
      else
        : # a node_modules of the developer's own
      fi
    ''
    + launcher { inherit manifest web; } (
      name:
      {
        complete = ''"$HARNESS_DEV_DIR"/packages/cli/src/complete-main.ts'';
        cli = ''"$HARNESS_DEV_DIR"/packages/cli/src/main.ts'';
      }
      .${name}
    )
  );
  dev = devFor {
    inherit manifest;
    web = appBuild.web;
  };
  shellDev = devFor {
    manifest = devManifest;
    web = null;
  };

  harness = writeShellScriptBin "harness" (
    launcher {
      inherit manifest;
      web = appBuild.web;
    } (name: "${app}/dist/${name}.js")
  );

  # harness-test: the test harness of a checkout (packages/testkit/src/control/cli.ts) with the
  # bundle's node_modules and the shell's manifest (its browser draws the screenshots). The app's web
  # build is HARNESS_APP_WEB's, else the checkout's, built for the commands whose tests may draw it.
  # Nothing of it is made of the sources: it is the development shell's.
  harnessTest = writeShellScriptBin "harness-test" ''
    HARNESS_DEV_DIR="$(cd "''${HARNESS_DEV_DIR:-$PWD}" && pwd)"
    if [[ ! -f "$HARNESS_DEV_DIR/packages/testkit/src/control/cli.ts" ]]; then
      echo "harness-test: $HARNESS_DEV_DIR is not a harness checkout (run it from one or set HARNESS_DEV_DIR)" >&2
      exit 1
    fi
    if [[ -L "$HARNESS_DEV_DIR/node_modules" || ! -e "$HARNESS_DEV_DIR/node_modules" ]]; then
      ln -sfn ${nodeModules} "$HARNESS_DEV_DIR/node_modules"
    fi
    if [[ -L "$HARNESS_DEV_DIR/packages/app/node_modules" || ! -e "$HARNESS_DEV_DIR/packages/app/node_modules" ]]; then
      ln -sfn ${appBuild.appModules}/node_modules "$HARNESS_DEV_DIR/packages/app/node_modules"
    fi
    export HARNESS_MANIFEST=${devManifest}
    if [[ -z "''${HARNESS_APP_WEB-}" ]]; then
      case "''${1-all}" in
        all | integration | gallery | up | -*)
          HARNESS_APP_WEB="$(nix build --no-link --print-out-paths "$HARNESS_DEV_DIR#appWeb")"
          export HARNESS_APP_WEB
          ;;
        *) ;; # unit tests, a stand's control, the review (each side its own build): no web
      esac
    fi
    export PATH="${lib.makeBinPath [ nodejs ]}:$PATH"
    exec ${lib.getExe nodejs} "$HARNESS_DEV_DIR/packages/testkit/src/control/cli.ts" "$@"
  '';

  # harness-bench: the development tool for what harness gives models (packages/bench/src/main.ts):
  # the current instruction sets' checks, comparisons and report, and the benchmark of the models' work with them.
  harnessBench = writeShellScriptBin "harness-bench" ''
    HARNESS_DEV_DIR="$(cd "''${HARNESS_DEV_DIR:-$PWD}" && pwd)"
    if [[ ! -f "$HARNESS_DEV_DIR/packages/bench/src/main.ts" ]]; then
      echo "harness-bench: $HARNESS_DEV_DIR is not a harness checkout (run it from one or set HARNESS_DEV_DIR)" >&2
      exit 1
    fi
    if [[ -L "$HARNESS_DEV_DIR/node_modules" || ! -e "$HARNESS_DEV_DIR/node_modules" ]]; then
      ln -sfn ${nodeModules} "$HARNESS_DEV_DIR/node_modules"
    fi
    export HARNESS_MANIFEST=${devManifest}
    export PATH="${lib.makeBinPath [ nodejs ]}:$PATH"
    exec ${lib.getExe nodejs} "$HARNESS_DEV_DIR/packages/bench/src/main.ts" "$@"
  '';

  # The Harness app (a desktop bundle): the bundle's kitty with harness's configuration
  # (kitty/harness.conf: its first and new windows run harness through the user's login shell,
  # tabs and splits the user's shell), whatever kitty of their own the user has. Placed among the
  # system's apps by packages/hub/src/apps.ts, which finds it in this bundle.
  #
  # Every entry that runs harness runs the bundle's own bin/harness, never the inner launcher's
  # store path: its $0 is HARNESS_EXECUTABLE, through which harness finds its bundle (the Harness
  # app, the kitty configuration). The bundle's $out cannot be named in its own inputs, so these
  # are templates whose paths into the bundle (null: left as they are) its install phase fills in:
  # harness-shell (libexec/), the kitty configuration, harness-kitty (libexec/, Linux),
  # harness-open and harness-setup (bin/).
  harnessShell = replaceVars ./harness-shell.sh {
    inherit runtimeShell;
    harness = null;
  };
  # Linux: the variables harness-kitty sets for kitty alone, its windows' programs without them
  kittyEnv = lib.optionalString stdenv.hostPlatform.isLinux ''
    env __EGL_VENDOR_LIBRARY_FILENAMES
    env __GLX_VENDOR_LIBRARY_NAME
    env LIBGL_DRIVERS_PATH
    env GBM_BACKENDS_PATH
    env LD_LIBRARY_PATH=''${HARNESS_HOST_LD_LIBRARY_PATH}
    env HARNESS_HOST_LD_LIBRARY_PATH
    env FONTCONFIG_FILE
  '';
  kittyConf = replaceVars ./kitty/harness.conf {
    harnessShell = null;
    linuxEnv = kittyEnv + "env KITTY_CONFIG_DIRECTORY\n";
  };
  # where the bundle keeps the kitty configuration: macOS's is found there by packages/hub/src/apps.ts
  kittyConfigDir = if stdenv.hostPlatform.isDarwin then "share/harness/macos/kitty-config" else "share/harness/kitty-config";
  kittyApp = "${kitty}/Applications/kitty.app";
  # macOS: Harness, the app's main executable (macos-app/harness.m): the window (kitty beside it,
  # with the PATH kitty's wrapper adds, taken from the wrapper here: kitty-path.py fails the build
  # when the wrapper changed), `--launch`, `--swap` and `--permissions` (macos-app/permissions.m:
  # the frameworks it asks, SQLite for the TCC databases)
  harnessExecutable = stdenv.mkDerivation {
    name = "harness-macos-executable"; # its sources and kitty decide it, not the commit
    src = ./macos-app;
    nativeBuildInputs = [ python3 ];
    buildInputs = [ sqlite ];
    buildPhase = ''
      python3 kitty-path.py ${kittyApp}/Contents/MacOS/kitty ${kittyApp}/Contents/MacOS/.kitty-wrapped kitty-path.h
      $CC -O2 -Wall -Wextra -Werror -fobjc-arc -o Harness harness.m permissions.m \
        -framework AppKit -framework ApplicationServices -framework AVFoundation -framework Contacts \
        -framework CoreBluetooth -framework CoreGraphics -framework EventKit -framework IOKit \
        -framework Network -framework Photos -lsqlite3
    '';
    installPhase = ''
      install -Dm755 Harness $out/bin/Harness
    '';
  };
  # macOS: an app of its own around the bundle's kitty — its name, identifier and icon
  # (harness-app.py); its executables real files, which the copy `harness __apps` signs answers for
  # (Harness, and kitty's program unwrapped); kitten, kitty's resources and frameworks by links
  # (kitty finds them through its real path), Terminus in its own fonts
  harnessApp = runCommand "harness-app-macos" { nativeBuildInputs = [ python3 ]; } ''
    app=$out/Applications/Harness.app
    mkdir -p $app/Contents/MacOS $app/Contents/Resources/fonts
    install -m755 ${harnessExecutable}/bin/Harness $app/Contents/MacOS/Harness
    install -m755 ${kittyApp}/Contents/MacOS/.kitty-wrapped $app/Contents/MacOS/kitty
    ln -s ${kittyApp}/Contents/MacOS/kitten $app/Contents/MacOS/kitten
    ln -s ${kittyApp}/Contents/Frameworks $app/Contents/Frameworks
    for resource in ${kittyApp}/Contents/Resources/*; do
      case "$(basename "$resource")" in
        kitty.icns | Assets.car) ;; # kitty's icons: the app has its own
        *) ln -s "$resource" $app/Contents/Resources/ ;;
      esac
    done
    cp ${icons}/Harness.icns $app/Contents/Resources/Harness.icns
    ln -s ${terminus_font_ttf}/share/fonts/truetype/TerminusTTF-Bold.ttf $app/Contents/Resources/fonts/
    ln -s ${terminus_font_ttf}/share/fonts/truetype/TerminusTTF.ttf $app/Contents/Resources/fonts/
    python3 ${./harness-app.py} ${kittyApp}/Contents/Info.plist $app/Contents/Info.plist
  '';
  # Linux: kitty with Mesa where the host has no drivers of its own, its fonts and configuration
  kittyFonts = writeText "harness-kitty-fonts.conf" ''
    <?xml version="1.0"?>
    <!DOCTYPE fontconfig SYSTEM "urn:fontconfig:fonts.dtd">
    <fontconfig>
      <include ignore_missing="yes">/etc/fonts/fonts.conf</include>
      <dir>${terminus_font_ttf}/share/fonts</dir>
      <cachedir prefix="xdg">fontconfig</cachedir>
    </fontconfig>
  '';
  harnessKitty = replaceVars ./harness-kitty.sh {
    inherit
      runtimeShell
      mesa
      libglvnd
      kitty
      ;
    fontsConf = kittyFonts;
    config = null;
  };
  # each platform's part alone (the other's names nothing that builds there)
  harnessOpen = replaceVars ./harness-open.sh (
    {
      inherit runtimeShell;
      harnessShell = null;
    }
    // (
      if stdenv.hostPlatform.isDarwin then
        {
          harnessApp = "${harnessApp}/Applications/Harness.app";
          kittyConfig = null;
          harnessKitty = "/no-kitty-wrapper-on-macos";
          setsid = "/no-setsid-on-macos";
        }
      else
        {
          harnessApp = "/no-harness-app-on-linux";
          kittyConfig = "/no-harness-app-on-linux";
          harnessKitty = null;
          setsid = "${util-linux}/bin/setsid";
        }
    )
  );
  # macOS: the Finder Quick Action "Harness" (macos/); static, it finds harness-open in the Nix
  # profiles, so a profile upgrade updates the behavior without reinstalling it
  workflow = ../macos/Harness.workflow;
  harnessSetup = replaceVars ../macos/harness-setup.sh {
    inherit runtimeShell workflow;
    harness = null;
  };
in
assert lib.assertMsg (unknownBundled == [ ])
  "bundled: unknown tools ${toString unknownBundled} (known: ${toString (lib.attrNames bundledTools)})";
stdenvNoCC.mkDerivation {
  pname = "harness";
  version = harnessVersion;
  dontUnpack = true;
  # share/man holds only a link to git review's page (gitReviewShare's): nothing of its own to
  # compress, and the hook's `xargs gzip` without files would write an empty gzip into the log
  dontGzipMan = true;
  # the shell's completions of harness (packages/cli/src/complete.ts), where the profiles find them
  nativeBuildInputs = [ installShellFiles ];
  postInstall = ''
    installShellCompletion --cmd harness \
      --bash <(HOME=$TMPDIR $out/bin/harness completions bash) \
      --zsh <(HOME=$TMPDIR $out/bin/harness completions zsh) \
      --fish <(HOME=$TMPDIR $out/bin/harness completions fish)
  '';
  installPhase = ''
    runHook preInstall
    mkdir -p $out/bin $out/share/harness
    # A copy, not a symlink: scripts resolve the bundle (and its manifest)
    # from `readlink -f $(command -v harness)`.
    install -Dm755 ${harness}/bin/harness $out/bin/harness
    ln -s ${dev}/bin/harness-dev $out/bin/harness-dev
    # share/harness: the sources, the documents (docs/ links into pi/), the pi packages
    ln -s ${app} $out/share/harness/src
    ln -s ${app}/docs $out/share/harness/docs
    ln -s ${app}/pi $out/share/harness/pi
    # the banners' fonts, each with its source and licence (toilet's own two: their attribution here)
    ln -s ${app}/packages/extension/src/banner/fonts $out/share/harness/fonts
    ln -s ${lib.getExe pnpm} $out/bin/pnpm
    ln -s ${cage}/bin/cage $out/bin/cage
    ln -s ${lightpandaCli}/bin/lightpanda $out/bin/lightpanda
    ln -s ${nodeModules}/.bin/playwright-mcp $out/bin/playwright-mcp
    ln -s ${chromeDevtoolsMcpCli}/bin/chrome-devtools-mcp $out/bin/chrome-devtools-mcp
    # git review: git's subcommand, with its manual page and completions
    ln -s ${gitReview}/bin/git-review $out/bin/git-review
    mkdir -p $out/share/man/man1 $out/share/bash-completion/completions $out/share/zsh/site-functions $out/share/fish/vendor_completions.d
    ln -s ${gitReviewShare}/share/man/man1/git-review.1 $out/share/man/man1/git-review.1
    ln -s ${gitReviewShare}/share/bash-completion/completions/git-review $out/share/bash-completion/completions/git-review
    ln -s ${gitReviewShare}/share/zsh/site-functions/_git-review $out/share/zsh/site-functions/_git-review
    ln -s ${gitReviewShare}/share/fish/vendor_completions.d/git-review.fish $out/share/fish/vendor_completions.d/git-review.fish
    ln -s ${manifest} $out/share/harness/manifest.json
    # the app's web build (hubs and `harness app` serve it)
    ln -s ${appBuild.web} $out/share/harness/app-web
  ''
  + lib.concatMapStrings (
    tool:
    lib.concatMapStrings (
      content:
      lib.concatMapStrings (bin: ''
        test -x ${content.package}/bin/${bin}
        ln -s ${content.package}/bin/${bin} $out/bin/${bin}
      '') content.bins
    ) tool.contents
  ) (lib.attrValues toolsOnPath)
  # the Harness app: found here by packages/hub/src/apps.ts (share/harness/macos/Harness.app, the
  # icon), which places its copy; never in Applications/, which home-manager and nix-darwin would copy too
  #
  # The window's entries, filled in here with this bundle's own paths (see harnessShell):
  # libexec/harness-shell runs $out/bin/harness; the kitty configuration's first and new windows run
  # it; harness-open opens windows with it
  + lib.optionalString desktop ''
    install -Dm755 ${harnessShell} $out/libexec/harness-shell
    substituteInPlace $out/libexec/harness-shell --replace-fail @harness@ $out/bin/harness
    mkdir -p $out/${kittyConfigDir}
    substitute ${kittyConf} $out/${kittyConfigDir}/kitty.conf --replace-fail @harnessShell@ $out/libexec/harness-shell
    # the first window when it is started with no command (the Dock, Spotlight, a launcher): harness
    echo "launch $out/libexec/harness-shell" > $out/${kittyConfigDir}/session.conf
    install -Dm755 ${harnessOpen} $out/bin/harness-open
    substituteInPlace $out/bin/harness-open \
      --replace-fail @harnessShell@ $out/libexec/harness-shell \
      ${if stdenv.hostPlatform.isDarwin then "--replace-fail @kittyConfig@ $out/${kittyConfigDir}" else "--replace-fail @harnessKitty@ $out/libexec/harness-kitty"}
    install -Dm644 ${icons}/share/icons/hicolor/256x256/apps/harness.png $out/share/icons/hicolor/256x256/apps/harness.png
  ''
  # WSL: the Windows desktop shortcut's icon (install.sh)
  + lib.optionalString (desktop && stdenv.hostPlatform.isLinux) ''
    install -Dm644 ${icons}/Harness.ico $out/share/harness/Harness.ico
  ''
  # Linux: the bundle's kitty with the configuration above
  + lib.optionalString (desktop && stdenv.hostPlatform.isLinux) ''
    install -Dm755 ${harnessKitty} $out/libexec/harness-kitty
    substituteInPlace $out/libexec/harness-kitty --replace-fail @config@ $out/${kittyConfigDir}
  ''
  + lib.optionalString (desktop && stdenv.hostPlatform.isDarwin) ''
    ln -s ${harnessApp}/Applications/Harness.app $out/share/harness/macos/Harness.app
    # the app's kitty configuration (made above, in share/harness/macos/kitty-config):
    # ~/.harness/macos/kitty-config links here (harness __apps)
    ln -s ${kitty}/bin/kitty $out/bin/kitty
    ln -s ${kitty}/bin/kitten $out/bin/kitten
    install -Dm755 ${harnessSetup} $out/bin/harness-setup
    substituteInPlace $out/bin/harness-setup --replace-fail @harness@ $out/bin/harness
    ln -s ${workflow} $out/share/harness/macos/Harness.workflow
  ''
  + ''
    runHook postInstall
  '';

  # Not `dev`: stdenv would take a `dev` attribute for the package's
  # development output and put harness-dev instead of the bundle into the
  # buildInputs and shells that list the bundle.
  passthru = {
    appWeb = appBuild.web;
    appFonts = appBuild.fonts;
    appModules = appBuild.appModules;
    inherit icons;
    inherit
      app
      npmTools
      lightpanda
      manifest
      devManifest
      cage
      ;
    # the development shell's harness-dev (the bundle's own is its bin/harness-dev)
    harnessDev = shellDev;
    inherit harnessTest harnessBench;
    # The toolchains of the bundled language servers (the development shell's, for nix/check.sh).
    toolchain = toolPackages bundledTools.go ++ toolPackages bundledTools.rust;
    inherit telegramMcp tele;
  };

  meta = {
    description = "harness: a multi-session coding agent platform on pi, with its pinned tools";
    homepage = "https://github.com/thearchitect/harness";
    license = lib.licenses.mit;
    mainProgram = "harness";
    # Lower than the default (5): the user's own node or bun wins a name
    # collision in a profile or buildEnv.
    priority = 10;
    platforms = [
      "x86_64-linux"
      "aarch64-linux"
      "aarch64-darwin"
    ];
  };
}
