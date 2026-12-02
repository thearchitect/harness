#!/usr/bin/env bash
# The machine's logs:
#
#   cage run @root - ./logs.sh <user> [harness logs options]   a user's hub, its agents and clients
#                                                              (`harness logs` as that user:
#                                                              --since 1h, --follow, --source hub,agent, --json)
#   cage run @root - ./logs.sh router                          the router and the processes' stderr (flyctl logs)
set -euo pipefail
: "${FLY_APP:?run through cage run with ops:fly.env}" "${FLY_API_TOKEN:?run through cage run with ops:fly.env}"

case "${1-}" in
  "")
    echo "usage: logs.sh <user> [harness logs options] | logs.sh router" >&2
    exit 2
    ;;
  router)
    flyctl logs -a "$FLY_APP" --no-tail
    ;;
  *)
    user="$1"
    shift
    flyctl ssh console -a "$FLY_APP" -q -C "s6-setuidgid $user env HOME=/data/home/$user harness logs $*"
    ;;
esac
