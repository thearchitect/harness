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
  bundle,
  claudeCode,
}:
stdenvNoCC.mkDerivation {
  name = "harness-tests";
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
    ];
  };
  nativeBuildInputs = [
    nodejs
    git
    procps # ps: the lsp tests find the servers they started
  ]
  ++ bundle.passthru.toolchain;
  dontConfigure = true;
  buildPhase = ''
    runHook preBuild
    export HOME=$TMPDIR/home
    mkdir -p $HOME
    # the inputs the development shell gives (flake.nix), and the bundle itself (the smoke tests)
    HARNESS_CHECK_INSIDE=1 \
      HARNESS_NPM_MODULES=${bundle.passthru.npmTools}/node_modules \
      HARNESS_APP_MODULES=${bundle.passthru.appModules}/node_modules \
      HARNESS_MANIFEST=${bundle.passthru.manifest} \
      HARNESS_APP_WEB=${bundle.passthru.appWeb} \
      HARNESS_BUNDLE=${bundle} \
      HARNESS_TEST_CLAUDE=${claudeCode}/bin/claude \
      bash nix/check.sh
    runHook postBuild
  '';
  installPhase = ''
    touch $out
  '';
}
