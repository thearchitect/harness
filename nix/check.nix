# `nix flake check`'s test run: nix/check.sh on a copy of the sources, with
# the bundle's node_modules, manifest (the language servers of the lsp tests),
# the bundle itself (its smoke tests) and the toolchains of the language
# servers' fixtures, and the real Claude Code of the claude-code provider's tests.
{
  lib,
  stdenvNoCC,
  nodejs,
  git,
  procps,
  xkeyboard_config,
  xorgproto,
  bash,
  zsh,
  fish,
  mandoc,
  mesa-demos,
  desktop-file-utils,
  stdenv,
  bundle,
  claudeCode,
}:
let
  # the inputs the development shell gives (flake.nix), and the bundle itself (the smoke tests); the
  # virtual machines' checks run their tests with the same (nix/vm-check.nix)
  testEnv = {
    HARNESS_NPM_MODULES = "${bundle.passthru.npmTools}/node_modules";
    HARNESS_APP_MODULES = "${bundle.passthru.appModules}/node_modules";
    HARNESS_MANIFEST = "${bundle.passthru.manifest}";
    HARNESS_APP_WEB = "${bundle.passthru.appWeb}";
    HARNESS_BUNDLE = "${bundle}";
    HARNESS_TEST_CLAUDE = "${claudeCode}/bin/claude";
    HARNESS_XKB_SYMBOLS = "${xkeyboard_config}/share/X11/xkb/symbols";
    HARNESS_KEYSYMDEF = "${xorgproto}/include/X11/keysymdef.h";
  };
in
stdenvNoCC.mkDerivation {
  name = "harness-tests";
  passthru = { inherit testEnv; };
  src = lib.fileset.toSource {
    root = ../.;
    fileset = lib.fileset.unions [
      ../packages
      ../tests
      ../docs
      ../README.md
      ../package.json
      ../tsconfig.json
      ./check.sh
      # git review's script: its selftest (tests/git-review.test.ts)
      ./git-review
      # the libraries' patches: each names its package and version (tests/patches.test.ts)
      ./npm/patches
      # the installer and the configuration it makes (tests/install.test.ts)
      ../install.sh
      ../templates
      # the Harness window's script (tests/harness-shell.test.ts)
      ./harness-shell.sh
    ];
  };
  nativeBuildInputs = [
    nodejs
    git
    procps # ps: the lsp tests find the servers they started
    # the shells whose completion scripts the smoke tests parse
    bash
    zsh
    fish
    # man: git review --help opens the bundle's manual page
    mandoc
  ]
  # Linux: the Harness app's OpenGL (eglinfo) and its desktop entry (tests/smoke/linux.test.ts)
  ++ lib.optionals stdenv.hostPlatform.isLinux [
    mesa-demos
    desktop-file-utils
  ]
  ++ bundle.passthru.toolchain;
  dontConfigure = true;
  buildPhase = ''
    runHook preBuild
    export HOME=$TMPDIR/home
    mkdir -p $HOME
    # the build's sandbox is one Chrome's cannot nest in (it dies at launch): the browsers without theirs
    if ! env HARNESS_CHECK_INSIDE=1 \
      ${lib.concatStringsSep " " (lib.mapAttrsToList (name: value: "${name}=${value}") testEnv)} \
      HARNESS_BROWSER_SANDBOX=0 \
      bash nix/check.sh; then
      # each failed scenario's report and log into the build's log: the build directory goes with the
      # build, and a failure is read from its report, never found again by a rerun
      find .test-reports -name report.md -print0 2>&1 | while IFS= read -r -d "" report; do
        if grep -q ': failed at' "$report"; then
          echo "=== $report"
          cat "$report"
          if [ -f "$(dirname "$report")/log.txt" ]; then
            echo "=== $(dirname "$report")/log.txt"
            cat "$(dirname "$report")/log.txt"
          else
            echo "=== no log.txt beside it"
          fi
        else
          : # a scenario that passed
        fi
      done
      exit 1
    fi
    runHook postBuild
  '';
  installPhase = ''
    touch $out
  '';
}
