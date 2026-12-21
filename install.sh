#!/usr/bin/env bash
# harness installer for Linux and macOS (Apple Silicon).
#
#   curl -fsSL https://raw.githubusercontent.com/thearchitect/harness/master/install.sh | bash
#
# Installs the harness bundle (the `harness` command: nodes, the TUI, agents on
# pi with the bundled packages and pinned tools) into a configuration of the
# user's own: ~/.config/home-manager, one git repository made from the #config
# template, which harness's agents then change declaratively. Run again, it
# updates harness there. Never changes the system silently: when Nix is missing
# it asks first on a terminal, and without a terminal (an agent running it) it
# stops and prints what a human has to approve (exit 2); a Nix configuration of
# the user's own it does not touch: it prints what to add (exit 3).
set -euo pipefail

FLAKE="github:thearchitect/harness"
NIX_INSTALLER="https://nixos.org/nix/install"

say() { printf '%s\n' "$*"; }
warn() { printf 'warning: %s\n' "$*" >&2; }
die() {
  printf 'error: %s\n' "$*" >&2
  exit 1
}
interactive() { [[ -t 1 ]] && { true </dev/tty; } 2>/dev/null; }
confirm() {
  local answer
  read -r -p "$1 [y/N] " answer </dev/tty
  [[ "$answer" == y || "$answer" == Y || "$answer" == yes ]]
}

# --- platform -----------------------------------------------------------------
case "$(uname -s)/$(uname -m)" in
  Linux/x86_64 | Linux/aarch64 | Darwin/arm64) ;;
  *) die "unsupported platform $(uname -s)/$(uname -m): harness supports x86_64/aarch64 Linux and Apple Silicon macOS" ;;
esac

# --- Nix ----------------------------------------------------------------------
load_nix_env() {
  local f
  for f in /nix/var/nix/profiles/default/etc/profile.d/nix-daemon.sh "$HOME/.nix-profile/etc/profile.d/nix.sh"; do
    # shellcheck disable=SC1090
    [[ -r "$f" ]] && . "$f"
  done
  return 0
}

if ! command -v nix >/dev/null 2>&1; then
  load_nix_env
fi
if ! command -v nix >/dev/null 2>&1; then
  if ! interactive; then
    say "Nix is not installed. harness needs Nix (it installs the pinned bundle)."
    say "Ask the user to approve installing Nix (uses sudo, creates /nix), then run:"
    say "  sh <(curl -fsSL $NIX_INSTALLER) --daemon"
    say "and rerun this installer in a new shell."
    exit 2
  fi
  say "harness needs Nix. The official installer will create /nix and ask for sudo."
  confirm "Install Nix now?" || die "Nix is required; aborted"
  sh <(curl -fsSL "$NIX_INSTALLER") --daemon </dev/tty
  load_nix_env
  command -v nix >/dev/null 2>&1 || die "Nix was installed but is not on PATH; open a new shell and rerun"
fi

NIX=(nix --extra-experimental-features "nix-command flakes")

# --- the user's configuration ---------------------------------------------------------
# harness lives in a configuration of the user's own, one git repository: ~/.config/home-manager,
# made from the template (#config) and recognised by its mark. A configuration of the user's that
# harness did not make (their home-manager, nix-darwin, NixOS) is theirs: nothing is changed,
# the lines to add are printed, exit 3 (install/SKILL.md: an agent adds them there).
CONFIG="${XDG_CONFIG_HOME:-$HOME/.config}/home-manager"
MARK="# harness: config template"
own_config() { [[ -f "$CONFIG/flake.nix" ]] && grep -qxF "$MARK" "$CONFIG/flake.nix"; }

if ! own_config && { [[ -e "$CONFIG/flake.nix" || -e "$CONFIG/home.nix" || -e /etc/nix-darwin/flake.nix || -e /etc/NIXOS ]]; }; then
  say "You already configure this machine with Nix; harness goes into that configuration:"
  say "  an input:    harness.url = \"$FLAKE\";   (no inputs.harness.inputs.nixpkgs.follows)"
  say "  a package:   harness.packages.\${system}.default   (home.packages, or environment.systemPackages)"
  say "then rebuild it. Details: https://github.com/thearchitect/harness/blob/master/docs/operations/install.md"
  exit 3
fi

# what an earlier installer left: harness in the Nix profile (home-manager's own profile entry would collide with it)
OLD_PROFILE=""
if "${NIX[@]}" profile list --json 2>/dev/null | grep -q '"harness"'; then
  OLD_PROFILE=1
fi

switch_config() {
  local activation
  activation="$("${NIX[@]}" build --no-link --print-out-paths "$CONFIG#homeConfigurations.\"$USER_NAME\".activationPackage")" || return 1
  if [[ -n "$OLD_PROFILE" ]]; then
    "${NIX[@]}" profile remove harness >/dev/null
  fi
  # files of the user's the configuration takes over are kept as *.backup
  if HOME_MANAGER_BACKUP_EXT=backup "$activation/activate"; then
    return 0
  else
    if [[ -n "$OLD_PROFILE" ]]; then
      "${NIX[@]}" profile add "$FLAKE" || true # the earlier install back
    fi
    return 1
  fi
}

USER_NAME="$(id -un)"
if own_config; then
  say "Updating harness in $CONFIG…"
  "${NIX[@]}" flake update harness --flake "$CONFIG"
  switch_config || die "the configuration did not apply; nothing changed (git -C $CONFIG diff shows the update)"
  if ! git -C "$CONFIG" diff --quiet -- flake.lock; then
    git -C "$CONFIG" commit -q -m "harness: update" -- flake.lock
  fi
else
  say "Making your configuration in $CONFIG (home-manager, one git repository) with harness in it…"
  mkdir -p "$CONFIG"
  (cd "$CONFIG" && "${NIX[@]}" flake init -t "$FLAKE#config" >/dev/null)
  case "$(uname -s)/$(uname -m)" in
    Linux/x86_64) SYSTEM=x86_64-linux ;;
    Linux/aarch64) SYSTEM=aarch64-linux ;;
    Darwin/arm64) SYSTEM=aarch64-darwin ;;
  esac
  printf '# This machine and its user (install.sh writes them).\n{\n  user = "%s";\n  home = "%s";\n  system = "%s";\n}\n' "$USER_NAME" "$HOME" "$SYSTEM" >"$CONFIG/machine.nix"
  git -C "$CONFIG" init -q
  # commits need a name: the user's, else this repository's own
  if ! git -C "$CONFIG" config user.email >/dev/null; then
    git -C "$CONFIG" config user.name harness
    git -C "$CONFIG" config user.email harness@localhost
  fi
  git -C "$CONFIG" add -A
  # the flake's lock in its first commit: a build reads it from git
  "${NIX[@]}" flake lock "$CONFIG"
  git -C "$CONFIG" add -A
  git -C "$CONFIG" commit -q -m "The machine's configuration, harness in it"
  switch_config || die "the configuration did not apply (your files are as they were); see the error above"
fi

if [[ -d "$HOME/.config/harness" ]]; then
  warn "$HOME/.config/harness (an earlier install's flake) is no longer used: carry what you set there (bundled, agentPackages) into $CONFIG/home.nix, then remove it"
fi

# --- post-install checks -------------------------------------------------------------
PROFILE_HARNESS="$HOME/.nix-profile/bin/harness"
[[ -x "$PROFILE_HARNESS" ]] || PROFILE_HARNESS="${XDG_STATE_HOME:-$HOME/.local/state}/nix/profile/bin/harness"

# The Harness app among the system's apps at once (the hub keeps it current from then on); macOS
# also the Finder Quick Action "Harness" (macos/)
if [[ "$(uname -s)" == Darwin ]]; then
  "$(dirname "$PROFILE_HARNESS")/harness-setup" ||
    warn "the macOS integration (the Harness app, Finder's Harness item) failed; rerun it: harness-setup"
else
  "$PROFILE_HARNESS" __apps ||
    warn "the Harness app's menu entry failed; rerun it: harness __apps"
fi

# Windows (WSL2, docs/operations/windows.md): a shortcut on the Windows desktop opening the Harness
# app through WSLg — the one thing harness does for Windows. Its target goes through the profile, so
# an update keeps it working; its icon needs a Windows path (a copy in %LOCALAPPDATA%\harness).
if [[ -n "${WSL_DISTRO_NAME-}" ]] && command -v powershell.exe >/dev/null 2>&1; then
  if command -v wslg.exe >/dev/null 2>&1 || [[ -e /mnt/c/Windows/System32/wslg.exe ]]; then
    PROFILE_BIN="$(dirname "$PROFILE_HARNESS")"
    ICON="$(readlink -f "$PROFILE_BIN/../share/harness/Harness.ico")"
    # values reach PowerShell as its arguments, never spliced into its script
    # shellcheck disable=SC2016 # the script is PowerShell's, its $ are its own
    if powershell.exe -NoProfile -NonInteractive -Command '
      param($Distro, $Open, $IconSource)
      $dir = Join-Path $env:LOCALAPPDATA "harness"
      New-Item -ItemType Directory -Force -Path $dir | Out-Null
      $icon = Join-Path $dir "Harness.ico"
      Copy-Item -Force -Path $IconSource -Destination $icon
      $link = (New-Object -ComObject WScript.Shell).CreateShortcut((Join-Path ([Environment]::GetFolderPath("Desktop")) "Harness.lnk"))
      $link.TargetPath = Join-Path $env:SystemRoot "System32\wslg.exe"
      $link.Arguments = "-d $Distro -- $Open"
      $link.IconLocation = $icon
      $link.Description = "harness in WSL"
      $link.Save()
    ' -Distro "$WSL_DISTRO_NAME" -Open "$PROFILE_BIN/harness-open" -IconSource "$(wslpath -w "$ICON")"; then
      say "Windows: Harness is on your desktop (it opens the Harness app through WSLg)."
    else
      warn "the Windows desktop shortcut failed; harness works in Windows Terminal: wsl -d $WSL_DISTRO_NAME -- harness"
    fi
  else
    warn "no WSLg here (Windows 11, or WSL from the Microsoft Store): no desktop shortcut; harness works in Windows Terminal: wsl -d $WSL_DISTRO_NAME -- harness"
  fi
else
  : # not WSL
fi

found_harness="$(command -v harness 2>/dev/null || true)"
if [[ -z "$found_harness" ]]; then
  warn "harness is not on PATH yet: open a new shell (Nix profile: $PROFILE_HARNESS)."
elif [[ "$(readlink -f "$found_harness")" != "$(readlink -f "$PROFILE_HARNESS" 2>/dev/null)" ]]; then
  warn "another harness comes first on PATH: $found_harness."
fi

# harness keeps its data in ~/.harness (pi's ~/.pi/agent is not read): carry provider logins over once.
HOME_DIR="${HARNESS_HOME:-$HOME/.harness}"
if [[ -f "$HOME/.pi/agent/auth.json" && ! -e "$HOME_DIR/auth.json" ]]; then
  warn "your provider logins are in ~/.pi/agent/auth.json; harness reads $HOME_DIR/auth.json: copy it (install -Dm600 ~/.pi/agent/auth.json $HOME_DIR/auth.json) or log in again (harness auth login)."
fi

say "Done. Start it with: harness   (Ctrl+T new session, Ctrl+O open one, Ctrl+\\ the harness panel)"
