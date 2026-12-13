#!@runtimeShell@
# harness-setup: the bundle's macOS integration. Run by install.sh, after an
# update from the panel and by a home-manager activation; idempotent.
#   - the Finder Quick Action "Harness" (~/Library/Services/Harness.workflow):
#     a copy, macOS does not reliably pick up symlinked services;
#   - which kitty the Quick Action opens: the user's own, else the bundled one
#     (its update check off on each start: Nix updates it).
set -euo pipefail
source @macosLib@

workflow=@workflow@
installed="$HOME/Library/Services/Harness.workflow"
if diff -r "$workflow" "$installed" >/dev/null 2>&1; then
  echo "Finder: the Harness Quick Action is up to date"
else
  mkdir -p "$HOME/Library/Services"
  rm -rf "$installed"
  cp -R "$workflow" "$installed"
  chmod -R u+w "$installed"
  /System/Library/CoreServices/pbs -flush
  echo "Finder: the Harness Quick Action is installed (right-click a folder → Harness)"
fi

own="$(own_kitty)"
if [[ -z "$own" ]]; then
  echo "kitty: the bundled one (Nix updates it)"
else
  echo "kitty: your own, $own"
fi
