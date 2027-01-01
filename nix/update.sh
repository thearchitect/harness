#!/usr/bin/env bash
# Bumps every pinned component of the bundle to its latest release:
#   - nix/npm/package.json + package-lock.json (pi, pi packages, npm MCP servers, typescript)
#   - nix/sources.json (prebuilt release binaries: lightpanda, agent-desktop)
#   - flake.lock (nixpkgs: gopls, rust-analyzer, nodejs, bun, the fonts,
#     chromium / google-chrome; uv2nix and its kin, which build telegram-mcp)
#   - flake.nix's inputs pinned by a release tag (telegram-mcp), then flake.lock
# The app's packages (packages/app/package-lock.json) follow its Expo SDK and
# move with it, by hand (`npx expo install --fix` in packages/app).
#
#   nix/update.sh            update everything
#   nix/update.sh --no-flake skip `nix flake update`
#
# Prints one "<component> <old> -> <new>" line per change on stdout (used as
# the body of the "Update bundle pins" commit by .github/workflows/update.yml;
# update.ts reads these lines back to show users what an update changes, so the
# format is a contract). Requires: node/npm, jq, curl,
# nix. Never edit package-lock.json or sources.json by hand.
set -euo pipefail

ROOT="$(cd "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")/.." && pwd)"
NPM_DIR="$ROOT/nix/npm"
SOURCES="$ROOT/nix/sources.json"
SYSTEMS=(x86_64-linux aarch64-linux aarch64-darwin)
UPDATE_FLAKE=1
[[ "${1-}" == "--no-flake" ]] && UPDATE_FLAKE=0

log() { printf '%s\n' "$*" >&2; }

# Packages held at their version, each with why and until when: the update says each, with the
# latest release, on every run (its commit's body), so a hold is looked at again, never forgotten.
declare -A HELD=(
  [typescript]="7.1.2's language server panics (nil SyncMapEntry in acquireConfigForFile) once a file changes under an API session (packages/extension/src/tools/lsp/test/servers.test.ts); until a release whose servers.test.ts passes"
)
changed() { printf '%s %s -> %s\n' "$1" "$2" "$3"; }

gh_api() {
  local auth=()
  [[ -n "${GITHUB_TOKEN-}" ]] && auth=(-H "Authorization: Bearer $GITHUB_TOKEN")
  curl -fsSL "${auth[@]}" "https://api.github.com/$1"
}

# sha256 of a URL as an SRI hash, without touching the nix store.
sri_of_url() {
  local tmp
  tmp="$(mktemp)"
  curl -fsSL -o "$tmp" "$1"
  nix hash file --type sha256 --sri "$tmp"
  rm -f "$tmp"
}

# ---------------------------------------------------------------------------
# npm
# ---------------------------------------------------------------------------
update_npm() {
  local pkg old new tmp
  for pkg in $(jq -r '.dependencies | keys[]' "$NPM_DIR/package.json"); do
    old="$(jq -r --arg p "$pkg" '.dependencies[$p]' "$NPM_DIR/package.json")"
    if [[ "$old" == git+* ]]; then
      # a dependency from its git tag (@themakers/proxy): not in the registry, bumped by hand
      continue
    fi
    new="$(npm view "$pkg" version)"
    [[ -n "$new" ]] || { log "npm: cannot resolve $pkg"; return 1; }
    if [[ -n "${HELD[$pkg]-}" ]]; then
      # held: said with the latest release, never bumped
      printf 'held %s %s (latest %s): %s\n' "$pkg" "$old" "$new" "${HELD[$pkg]}"
      continue
    fi
    if [[ "$old" != "$new" ]]; then
      tmp="$(mktemp)"
      jq --arg p "$pkg" --arg v "$new" '.dependencies[$p] = $v' "$NPM_DIR/package.json" >"$tmp"
      mv "$tmp" "$NPM_DIR/package.json"
      changed "$pkg" "$old" "$new"
    fi
  done
  log "npm: regenerating package-lock.json"
  (cd "$NPM_DIR" && rm -f package-lock.json && npm install --package-lock-only --ignore-scripts --no-audit --no-fund >&2)
}

# ---------------------------------------------------------------------------
# release binaries
# ---------------------------------------------------------------------------
asset_lightpanda() {
  case "$1" in
    x86_64-linux) echo lightpanda-x86_64-linux ;;
    aarch64-linux) echo lightpanda-aarch64-linux ;;
    aarch64-darwin) echo lightpanda-aarch64-macos ;;
  esac
}

latest_lightpanda() {
  gh_api "repos/lightpanda-io/browser/releases?per_page=30" |
    jq -r '[.[] | select(.prerelease | not) | select(.tag_name | test("^[0-9]+\\.[0-9]+\\.[0-9]+$"))][0].tag_name'
}

# agent-desktop: the desktop of this machine for the agents (its archive: the binary and its helper)
asset_agent_desktop() {
  case "$1" in
    x86_64-linux) echo "agent-desktop-v$2-x86_64-unknown-linux-gnu.tar.gz" ;;
    aarch64-linux) echo "agent-desktop-v$2-aarch64-unknown-linux-gnu.tar.gz" ;;
    aarch64-darwin) echo "agent-desktop-v$2-aarch64-apple-darwin.tar.gz" ;;
  esac
}

latest_agent_desktop() {
  gh_api "repos/vercel-labs/agent-desktop/releases?per_page=30" |
    jq -r '[.[] | select(.prerelease | not) | select(.tag_name | test("^v[0-9]+\\.[0-9]+\\.[0-9]+$"))][0].tag_name | ltrimstr("v")'
}

# update_release <id> <repo> <tag-prefix> <latest-fn> <asset-fn: system, version>
update_release() {
  local id="$1" repo="$2" prefix="$3" version old system asset url hash tmp
  version="$("$4")"
  [[ -n "$version" && "$version" != null ]] || { log "$id: cannot resolve latest release"; return 1; }
  old="$(jq -r --arg id "$id" '.[$id].version // ""' "$SOURCES")"
  [[ "$old" == "$version" ]] && return 0
  local entry
  entry="$(jq -n --arg v "$version" '{version: $v, assets: {}}')"
  for system in "${SYSTEMS[@]}"; do
    asset="$("$5" "$system" "$version")"
    url="https://github.com/$repo/releases/download/$prefix$version/$asset"
    log "$id: hashing $url"
    hash="$(sri_of_url "$url")"
    entry="$(jq --arg s "$system" --arg u "$url" --arg h "$hash" '.assets[$s] = {url: $u, hash: $h}' <<<"$entry")"
  done
  tmp="$(mktemp)"
  jq --arg id "$id" --argjson e "$entry" '.[$id] = $e' "$SOURCES" >"$tmp"
  mv "$tmp" "$SOURCES"
  changed "$id" "${old:-none}" "$version"
}

[[ -f "$SOURCES" ]] || echo '{}' >"$SOURCES"
update_npm
update_release lightpanda lightpanda-io/browser "" latest_lightpanda asset_lightpanda
update_release agent-desktop vercel-labs/agent-desktop v latest_agent_desktop asset_agent_desktop

# lock_input <input> <field>: <field> of flake.lock's node of harness's own input <input>, found through
# the root's inputs: a node's name is not its input's (`nixpkgs` is cage's nixpkgs; harness's is `nixpkgs_2`).
lock_input() { jq -r --arg i "$1" ".nodes[.nodes.root.inputs[\$i]]$2 // \"\"" "$ROOT/flake.lock"; }

# update_flake_tag <input> <repo>: flake.nix's input pinned by its release tag (github:<repo>/<tag>)
# moved to the repository's latest release; flake.lock follows with `nix flake update` below.
update_flake_tag() {
  local input="$1" repo="$2" old new tmp
  old="$(lock_input "$input" .original.ref)"
  new="$(gh_api "repos/$repo/releases/latest" | jq -r '.tag_name')"
  if [[ -z "$old" ]]; then
    log "$input: no tag in flake.lock"
    return 1
  elif [[ -z "$new" || "$new" == null ]]; then
    log "$input: cannot resolve latest release"
    return 1
  elif [[ "$old" == "$new" ]]; then
    return 0
  elif ! grep -qF "\"github:$repo/$old\"" "$ROOT/flake.nix"; then
    log "$input: flake.nix does not pin github:$repo/$old"
    return 1
  else
    tmp="$(mktemp)"
    awk -v from="\"github:$repo/$old\"" -v to="\"github:$repo/$new\"" \
      '{ while ((i = index($0, from)) > 0) { $0 = substr($0, 1, i - 1) to substr($0, i + length(from)) } print }' \
      "$ROOT/flake.nix" >"$tmp"
    mv "$tmp" "$ROOT/flake.nix"
    changed "$input" "${old#v}" "${new#v}"
  fi
}

if ((UPDATE_FLAKE)); then
  update_flake_tag telegram-mcp chigwell/telegram-mcp
  old="$(lock_input nixpkgs .locked.rev 2>/dev/null || true)"
  old="${old:-none}"
  nix flake update --flake "$ROOT" >&2
  new="$(lock_input nixpkgs .locked.rev)"
  [[ "$old" == "$new" ]] || changed nixpkgs "${old:0:12}" "${new:0:12}"
fi
