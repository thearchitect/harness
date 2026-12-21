#!@runtimeShell@
# harness-shell: harness through the user's login shell, interactive — the PATH of their terminal
# (the projects' toolchains), not the bare one of an app started by the desktop. The command of
# every Harness window (harness-open, kitty's "new window" in the Harness app). When harness ends
# with an error, the window stays open on its output until a key is pressed: closing at once would
# take the reason with it (a hub of another protocol, a broken configuration).
set -euo pipefail

user="$(id -un)"
if [[ "$(uname -s)" == Darwin ]]; then
  shell="$(dscl . -read "/Users/$user" UserShell)"
  shell="${shell#UserShell: }"
else
  shell="$(getent passwd "$user" | cut -d: -f7)"
fi
if [[ -x "$shell" ]]; then
  : # their shell
elif [[ -n "${SHELL-}" && -x "$SHELL" ]]; then
  shell="$SHELL"
else
  printf 'harness-shell: no login shell for %s\n' "$user" >&2
  exit 1
fi

# no arguments passed on: `-c` reads its command alike in sh, bash, zsh and fish
status=0
"$shell" -l -i -c "exec @harness@" || status=$?
if [[ $status -eq 0 ]]; then
  exit 0 # harness ended as asked: the window closes
elif { : </dev/tty; } 2>/dev/null; then
  printf '\n\033[2mharness ended with status %d · press any key to close\033[0m' "$status" >/dev/tty
  # one key, raw; the terminal gone (the window closed) ends the wait at once
  read -r -s -n 1 _ </dev/tty || true
  exit "$status"
else
  exit "$status" # no terminal to wait on
fi
