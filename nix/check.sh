#!/usr/bin/env bash
# The checks of the harness sources: the type check, then every unit and
# integration test (node's test runner), against the working tree's bundle.
# Its inputs are the development shell's (flake.nix: the manifest, the web
# build, the modules, the language servers' toolchains), never those of the
# environment it was started from: run from a checkout, it enters the shell
# itself (`nix develop`: the flake takes git-tracked files, so stage new ones);
# `nix flake check` (nix/check.nix) runs it in a copy of the sources with the
# same inputs.
#
#   nix/check.sh [test files or globs…]   default: every *.test.ts
set -euo pipefail
cd "$(dirname "$0")/.."

if [[ -z "${HARNESS_CHECK_INSIDE:-}" ]]; then
  exec nix develop --command env HARNESS_CHECK_INSIDE=1 bash nix/check.sh "$@"
else
  # the shell's (or nix/check.nix's) inputs and the runs' own switches stay; the rest of harness's
  # variables are a running harness's (its home, its agents' directory, its editor…), not the tests'
  for name in $(env | sed -n 's/^\(HARNESS_[A-Za-z0-9_]*\)=.*/\1/p'); do
    case "$name" in
      HARNESS_CHECK_INSIDE | HARNESS_NPM_MODULES | HARNESS_APP_MODULES | HARNESS_MANIFEST | HARNESS_APP_WEB | HARNESS_BUNDLE | HARNESS_XKB_SYMBOLS | HARNESS_KEYSYMDEF | HARNESS_BROWSER_SANDBOX) ;;
      HARNESS_UPDATE_* | HARNESS_TEST_* | HARNESS_KEEP_HOMES | HARNESS_LIVE_*) ;;
      *) unset "$name" ;;
    esac
  done
fi

# the bundle's modules: the root's and the app's own
ln -sfn "${HARNESS_NPM_MODULES:?not set: the development shell (flake.nix) or nix/check.nix sets it}" node_modules
ln -sfn "${HARNESS_APP_MODULES:?not set: the development shell (flake.nix) or nix/check.nix sets it}" packages/app/node_modules

node_modules/.bin/tsc -p .
node_modules/.bin/tsc -p packages/app/tsconfig.json

if [[ $# -gt 0 ]]; then
  tests=("$@")
else
  tests=('packages/**/*.test.ts' 'tests/**/*.test.ts')
fi
# every test has a guard against hanging: a test that hangs fails with its name instead of holding the run
node --test --test-concurrency=4 --test-timeout=300000 "${tests[@]}"
