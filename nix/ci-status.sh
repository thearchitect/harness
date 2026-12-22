#!/usr/bin/env bash
# Where CI stands, before any work on harness (AGENTS.md): the check of master's last commit, the
# last scheduled dependency update (.github/workflows/update.yml) and whether its branch
# (auto-update) waits on origin. Exits 1 when anything is red or waiting: a red update is fixed
# before the work it precedes.
#
#   nix/ci-status.sh
#
# Requires: gh (signed in), git.
set -euo pipefail
cd "$(dirname "$0")/.."

REPO="thearchitect/harness"
problems=0

# a workflow's last run on master, as one line; a red one counts
run_line() {
  local workflow="$1" json conclusion status
  json="$(gh run list -R "$REPO" -w "$workflow" -b master -L 1 --json conclusion,status,headSha,createdAt,url)"
  if [[ "$(jq length <<<"$json")" == 0 ]]; then
    printf '%-8s no run\n' "$workflow"
  else
    status="$(jq -r '.[0].status' <<<"$json")"
    conclusion="$(jq -r '.[0].conclusion' <<<"$json")"
    printf '%-8s %s %s  %s  %s\n' "$workflow" "$status" "${conclusion:-…}" "$(jq -r '.[0].headSha[0:7] + "  " + .[0].createdAt' <<<"$json")" "$(jq -r '.[0].url' <<<"$json")"
    if [[ "$status" == completed && "$conclusion" != success && "$conclusion" != skipped ]]; then
      problems=1
    else
      : # green, or still running
    fi
  fi
}

master="$(git ls-remote origin refs/heads/master | cut -c1-7)"
printf 'master   %s\n' "$master"
run_line check
run_line update

if git ls-remote --exit-code origin refs/heads/auto-update >/dev/null; then
  printf 'auto-update waits on origin: the dependency update did not reach master; fix it first\n'
  problems=1
else
  : # no update waiting
fi

exit "$problems"
