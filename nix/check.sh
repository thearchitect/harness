#!/usr/bin/env bash
# The checks of the harness sources: the type check, then every unit and
# integration test (node's test runner), against the working tree's bundle.
# Its inputs are the development shell's (flake.nix: the manifest, the
# modules, the language servers' toolchains) and the app's web build, never
# those of the environment it was started from: run from a checkout, it enters
# the shell itself (the flake takes git-tracked files, so stage new ones);
# `nix flake check` (nix/check.nix) runs it in a copy of the sources with the
# same inputs.
#
# The shell is made of Nix's inputs alone: it is kept as a profile
# (.harness-dev/dev-shell, a root of its store paths), built again only when
# the files it is made of changed (shell_key) and entered without evaluating
# the flake. The web build is made of the sources: it is built here, only for
# a run whose tests may draw it (every test, tests/scenarios/, tests/smoke/,
# the gallery).
#
#   nix/check.sh [test files or globs…]   default: every *.test.ts
set -euo pipefail
cd "$(dirname "$0")/.."

# The files the development shell is made of, as the flake takes them (git-tracked, with their
# working-tree contents): Nix's, the npm locks of its modules, the browser extension's sources
# (the manifest names its build). A new input of the shell from the checkout joins this list.
shell_key() {
  git ls-files -z -- flake.nix flake.lock nix package.json packages/app/package.json packages/app/package-lock.json \
    packages/browser-extension/src packages/protocol/src/browser-extension.ts |
    while IFS= read -r -d '' file; do
      if [[ -e $file ]]; then
        shasum -a 256 "$file"
      else
        echo "deleted $file"
      fi
    done | shasum -a 256 | cut -d ' ' -f 1
}

# Whether the run's tests may draw the app's web: every test, or any file or glob that reaches
# tests/scenarios/, tests/smoke/ or the gallery; never a run of the packages' unit tests alone.
needs_web() {
  local arg prefix dir
  if [[ $# -eq 0 ]]; then
    return 0
  else
    for arg in "$@"; do
      arg=${arg#"$PWD"/}
      arg=${arg#./}
      # a glob reaches what its fixed beginning does
      prefix=${arg%%[*?[]*}
      for dir in tests/scenarios/ tests/smoke/ packages/testkit/src/gallery/; do
        if [[ $arg == "$dir"* || $dir == "$prefix"* ]]; then
          return 0
        else
          : # not this one
        fi
      done
    done
    return 1
  fi
}

if [[ -z "${HARNESS_CHECK_INSIDE:-}" ]]; then
  profile=.harness-dev/dev-shell
  key=$(shell_key)
  if [[ -e $profile && -f $profile.key && "$(<"$profile.key")" == "$key" ]]; then
    : # the shell is as its files are
  else
    mkdir -p .harness-dev
    nix develop --profile "$profile" --command true
    echo "$key" >"$profile.key"
  fi
  # the web build is this run's, never one an entering harness exports
  if needs_web "$@"; then
    web=$(nix build --no-link --print-out-paths .#appWeb)
  else
    web=""
  fi
  exec nix develop "$PWD/$profile" --command env HARNESS_CHECK_INSIDE=1 HARNESS_APP_WEB="$web" bash nix/check.sh "$@"
else
  # the shell's (or nix/check.nix's) inputs and the runs' own switches stay; the rest of harness's
  # variables are a running harness's (its home, its agents' directory, its editor…), not the tests'
  for name in $(env | sed -n 's/^\(HARNESS_[A-Za-z0-9_]*\)=.*/\1/p'); do
    case "$name" in
      HARNESS_CHECK_INSIDE | HARNESS_CHECK_GUARD_SECONDS | HARNESS_NPM_MODULES | HARNESS_APP_MODULES | HARNESS_MANIFEST | HARNESS_APP_WEB | HARNESS_BUNDLE | HARNESS_XKB_SYMBOLS | HARNESS_KEYSYMDEF | HARNESS_BROWSER_SANDBOX) ;;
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
# test files at once: HARNESS_TEST_CONCURRENCY, else by the machine's cores (measured: 6 on 10 cores,
# where 8 starves the browsers' tests), never fewer than CI's 4
concurrency=${HARNESS_TEST_CONCURRENCY:-$(node -p 'Math.min(8, Math.max(4, require("node:os").availableParallelism() - 4))')}
# no test has a timeout: no test waits by time, and a hang is the watchdog's (packages/testkit/src/watchdog.ts),
# which fails the test whose system under test fell silent, saying what it waited for and where; a
# file whose tests are over but whose process lives on is its too (file-end.ts, in every file's process)
# The runner's own report (spec on a terminal, tap otherwise, as it picks itself), and the tests
# skipped for an environment the run lacks, told at its end (packages/testkit/src/report/skips.ts);
# on stderr, a line as each test file starts and ends (packages/testkit/src/report/progress.ts): the
# runner holds a file's own results until the files ahead of it in its queue are reported, and a run
# would fall silent for minutes behind a long file
if [[ -t 1 ]]; then
  reporter=spec
else
  reporter=tap
fi
node --test --test-concurrency="$concurrency" --import ./packages/testkit/src/file-end.ts \
  --test-reporter="$reporter" --test-reporter-destination=stdout \
  --test-reporter=./packages/testkit/src/report/skips.ts --test-reporter-destination=stdout \
  --test-reporter=./packages/testkit/src/report/progress.ts --test-reporter-destination=stderr \
  "${tests[@]}" &
run=$!

# the run's own guard, for what no watchdog sees: a runner that never ends, or a file's process
# whose watchdog cannot tick (its event loop blocked). A run that has not ended in its time
# (HARNESS_CHECK_GUARD_SECONDS, 40 minutes by default; a whole run takes a few) shows the machine's
# load and what runs, then is interrupted: the runner names the files it was running and fails.
guard=${HARNESS_CHECK_GUARD_SECONDS:-2400}

# every process below one, by its parent
descendants() {
  local child
  for child in $(pgrep -P "$1"); do
    echo "$child"
    descendants "$child"
  done
}

(
  waited=0
  while kill -0 "$run" 2>/dev/null; do
    if ((waited >= guard)); then
      echo "=== the tests did not end in ${guard} s: the machine's load and what runs" >&2
      uptime >&2
      if [[ -r /proc/meminfo ]]; then
        grep -E '^(MemTotal|MemAvailable|SwapTotal|SwapFree):' /proc/meminfo >&2
      else
        : # macOS: ps's memory columns say it
      fi
      # whole command lines: the test files' processes name their files
      ps -ww -eo pid,ppid,pcpu,pmem,rss,etime,args >&2
      # the runner stops on SIGTERM, naming the files it was running (it lets a test go on past
      # SIGINT); what it leaves behind — a test file's process that does not end, its agents and
      # browsers, which would hold the run's output open — is killed after a grace
      left_behind=$(descendants "$run")
      kill -TERM "$run"
      for ((left = 12; left > 0 && $(kill -0 "$run" 2>/dev/null && echo 1 || echo 0) == 1; left--)); do
        sleep 5
      done
      alive=$(for pid in $left_behind; do kill -0 "$pid" 2>/dev/null && echo "$pid"; done)
      if [[ -n $alive ]]; then
        echo "=== left behind by the tests, killed:" >&2
        ps -ww -o pid,ppid,etime,args -p "$(echo $alive | tr ' ' ',')" >&2 || true
        kill -KILL $alive 2>/dev/null || true
      else
        : # nothing left behind
      fi
      kill -KILL "$run" 2>/dev/null || true
      exit 0
    else
      sleep 5
      waited=$((waited + 5))
    fi
  done
) &
if wait "$run"; then
  status=0
else
  status=$?
fi
exit "$status"
