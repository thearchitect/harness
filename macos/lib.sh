# Shared by harness-open and harness-setup (sourced).

# own_kitty: the path of the user's own kitty.app, or nothing. A kitty of the
# user's own wins over the bundled one: both read the same configuration
# (~/.config/kitty), so the user keeps one kitty, and their own updates itself.
own_kitty() {
  local candidate
  for candidate in /Applications/kitty.app "$HOME/Applications/kitty.app"; do
    if [[ -d "$candidate" ]]; then
      printf '%s\n' "$candidate"
      return 0
    else
      : # not installed there
    fi
  done
  return 0
}
