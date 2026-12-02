#!/usr/bin/env bash
# Builds the image of the committed tree and deploys it:
#   cage run @root - ./deploy.sh        (operator, inside `nix develop`, on Linux)
#   cage run @ci-deploy - ./deploy.sh   (CI)
# Needs FLY_APP and FLY_API_TOKEN (ops:fly.env).
#
# The image's layers go to Fly's registry straight from the Nix store (nix2container), no tarball;
# a layer the registry has is not sent again, by skopeo's cache of what it sent
# (~/.local/share/containers/cache: CI keeps it between deploys).
set -euo pipefail
cd "$(dirname "$0")"
: "${FLY_APP:?run through cage run with ops:fly.env}" "${FLY_API_TOKEN:?run through cage run with ops:fly.env}"

if [[ -n "$(git status --porcelain)" ]]; then
  echo "deploy: the tree has uncommitted changes; commit them first" >&2
  exit 1
fi
tag="$(git rev-parse --short HEAD)"
image="registry.fly.io/$FLY_APP:$tag"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

printf '%s' "$FLY_API_TOKEN" | skopeo login --authfile "$work/auth.json" -u x --password-stdin registry.fly.io
nix run .#image.copyTo -- --dest-authfile "$work/auth.json" "docker://$image"
flyctl deploy -a "$FLY_APP" --image "$image"
