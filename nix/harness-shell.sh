#!@runtimeShell@
# harness-shell: harness through the user's login shell, interactive — the PATH of their terminal
# (the projects' toolchains), not the bare one of an app started by the desktop. The command of
# every Harness window (harness-open, kitty's "new window" in the Harness app).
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
exec "$shell" -l -i -c "exec @harness@"
