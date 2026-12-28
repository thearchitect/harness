#!@runtimeShell@
# harness-open [DIRECTORY...]: a window of the Harness app (the bundle's kitty with its own
# configuration, nix/kitty/) running harness in each directory, the current one by default; the
# window closes when harness exits. The Finder Quick Action "Harness" runs it with the selected
# folders, the Linux desktop entry with none.
set -euo pipefail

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

# One window a directory, in the Harness app running already (--single-instance: a new instance
# hands its window to it and exits), else in one it starts.
if [[ "$(uname -s)" == Darwin ]]; then
  # the copy in ~/Applications (the Dock and Spotlight know it by that path; its Info.plist names
  # the kitty configuration), else the bundle's own, told the configuration here
  app="$HOME/Applications/Harness.app"
  configuration=()
  if [[ -d "$app" ]]; then
    : # placed by the hub or the install (harness __apps)
  else
    app=@harnessApp@
    configuration=(--env KITTY_CONFIG_DIRECTORY=@kittyConfig@)
  fi
  for directory in "${directories[@]}"; do
    open -n -a "$app" "${configuration[@]}" --args --single-instance --directory "$directory" -- @harnessShell@
  done
else
  for directory in "${directories[@]}"; do
    # its own session: the window outlives the command that opened it
    @setsid@ -f @harnessKitty@ --single-instance --class Harness --directory "$directory" -- @harnessShell@ < /dev/null > /dev/null 2>&1
  done
fi
