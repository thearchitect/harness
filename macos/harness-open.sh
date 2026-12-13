#!@runtimeShell@
# harness-open [DIRECTORY...]: a new kitty window running harness in each
# directory (default: the current one); the window closes when harness exits. The
# Finder Quick Action "Harness" runs it with the selected folders.
set -euo pipefail
source @macosLib@

die() {
  printf 'harness-open: %s\n' "$*" >&2
  exit 1
}

# Absolute directories, checked before anything starts.
directories=()
for argument in "${@:-$PWD}"; do
  if [[ -d "$argument" ]]; then
    directories+=("$(cd "$argument" && pwd)")
  else
    die "not a directory: $argument"
  fi
done

# kitty: the user's own, else the bundled one.
kitty="$(own_kitty)"
if [[ -z "$kitty" ]]; then
  kitty=@kitty@
else
  : # the user's own: their configuration and updates
fi

# harness through the user's login shell, interactive: the PATH of their terminal
# (the projects' toolchains), not the bare one of GUI apps.
shell="$(dscl . -read "/Users/$(id -un)" UserShell)"
shell="${shell#UserShell: }"
if [[ -x "$shell" ]]; then
  : # their shell
else
  die "no login shell for $(id -un) (dscl UserShell: $shell)"
fi

# One window a directory, in the kitty running already (--single-instance: a new
# instance hands its window to it and exits), else in a kitty it starts; kitty's
# own update check off (Nix updates the bundled one).
for directory in "${directories[@]}"; do
  open -n -a "$kitty" --args --single-instance --directory "$directory" -o update_check_interval=0 -- "$shell" -l -i -c "exec @harness@"
done
