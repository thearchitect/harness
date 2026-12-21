# Setting up the terminal

What harness needs from the stack it runs in — the OS, the terminal, a multiplexer — how to find
where a key is lost, and how to set each part up. For the operator, and for an agent that sets up
the operator's stack on their word: find the stack first, fix the part that loses the key, check
with `harness keys --check`.

## What harness needs

- **Keys** ([keys.md](keys.md)): every global key with ctrl and with alt (Option on a Mac); the
  chat's ctrl+enter, ctrl+home/end, shift+tab; ctrl+shift+↑/↓; editing with ctrl/alt+←/→ and
  ctrl/alt+backspace. A key is the character it types, or its place where that character names no
  key: in a Russian layout ctrl+n is ctrl with the key of N on a US keyboard
  ([keys.md](keys.md#in-any-layout)).
- **The kitty keyboard protocol**: harness asks for it; it tells ctrl+enter from enter,
  ctrl+backspace from ctrl+h, ctrl+shift+arrows, and reports keys whatever the layout. Without it those
  keys are lost (keys.md says which way is left).
- **Bracketed paste**, **the mouse** (SGR), **true color**, the kitty graphics protocol for
  pictures (else a picture is a line of text), and the glyphs `◉ ★ ☆ ● ◆ ⊘ ≈ ›` in the font.
- **A picture from the clipboard**: ctrl+v reads the clipboard itself (a terminal's own paste
  passes text only). A paste over 10 lines or 1000 characters, by either way, goes to the session
  as a file, its path into the message.

## The chain, and where a key is lost

A key goes OS → terminal → multiplexer (if any) → harness. Each may take it or change it:

1. **The OS** keeps some keys for itself: macOS's ctrl+↑/↓/←/→ (Mission Control, Spaces), ⌘H,
   the shortcut that switches the layout; a Linux desktop its own (GNOME's super, ctrl+alt+arrows).
2. **The terminal** decides what a modifier sends: Option on a Mac is a character composer unless
   it is set to be alt; its own bindings take keys first (Ghostty's option+←/→ send alt+b/f by
   default); in a layout other than US it sends the layout's character with alt (alt and the
   Cyrillic letter for alt+n).
3. **The multiplexer** takes its own bindings, and passes the rest as it understands them: zellij
   passes the kitty protocol's first level only, so a key's place does not get through it (harness
   guesses it: [keys.md](keys.md#in-any-layout)); tmux passes extended keys only when told to.
4. **harness** names what arrives (`harness keys`) and acts by its policy (keys.md).

The rule: fix a key where it is lost; never by documenting an exception. A key that arrives as
another layout's character is not lost: harness reads it by its place, told or guessed.

## Finding it

1. The stack: `echo $TERM_PROGRAM $TERM`, `echo $ZELLIJ $TMUX`, the OS, the layouts in use
   (macOS: `defaults read com.apple.HIToolbox AppleEnabledInputSources`; Linux:
   `setxkbmap -query` or `gsettings get org.gnome.desktop.input-sources sources`).
2. `harness keys`: press the key; what came — its bytes, its name, what the chat does with it.
   Nothing at all: the OS or the terminal took it. Another name (`alt+b` for option+←, alt and a
   Cyrillic letter for alt+n): the terminal or the layout changed it. Fine outside the multiplexer, wrong inside:
   the multiplexer.
3. `harness keys --list`: what harness expects; `harness keys --check`: each asked for in turn,
   in each layout used.

## Setting each part up

### The Harness app

The bundle's kitty with harness's configuration ([install.md](install.md#the-harness-app)): set
up for harness already, nothing to do. Its own keys are cmd+c/v and ctrl+shift+c/v (copy, paste),
⌘↑/⌘↓ (the transcript's beginning and end), cmd+n and ctrl+shift+n (a new window: harness),
cmd+w and ctrl+shift+q (close the window), and for the shell's tabs and splits ctrl+shift+t, w,
←/→, o, e; every other key reaches harness. On Linux it draws with the host's OpenGL on NixOS and
the bundle's Mesa elsewhere: software (llvmpipe) where Mesa has no driver for the GPU — NVIDIA's
own driver outside NixOS — which is slower to draw but works the same.

### Ghostty

```
# Option is alt (macOS)
macos-option-as-alt = true
# option+←/→ are alt+←/→ (a word left/right), not alt+b/f
keybind = alt+arrow_left=unbind
keybind = alt+arrow_right=unbind
# ⌘↑/⌘↓: the transcript's beginning and end (ctrl+home/end)
keybind = super+arrow_up=csi:1;5H
keybind = super+arrow_down=csi:1;5F
```

No binding per key or layout: Ghostty reports a key's place (the kitty protocol's base layout
key), and where a multiplexer drops it harness guesses it. A multiplexer's own ctrl+shift keys in
another layout are the multiplexer's to read: `keybind = ctrl+shift+KeyT=csi:116;6u` (the key's
code, 6 = ctrl+shift) makes zellij see `t`. Ghostty on Linux keeps its tab keys — ctrl+pgup/pgdn,
ctrl+shift+pgup/pgdn, ctrl+shift+↑/↓ — so harness's tasks, hubs and moving a session go by alt
there.

### Other terminals

- **kitty**: `macos_option_as_alt yes`; the protocol is its own.
- **WezTerm**: `config.enable_kitty_keyboard = true`, `config.send_composed_key_when_left_alt_is_pressed = false`
  (and `_right_`).
- **iTerm2**: Profiles → Keys: Left/Right Option key `Esc+`; "Report keys using CSI u" on.
- **Terminal.app**: Profiles → Keyboard: "Use Option as Meta key"; no kitty protocol: ctrl+enter
  is lost (alt+enter sends).
- **Alacritty**: `[window] option_as_alt = "Both"` (macOS); the kitty protocol since 0.13.
- **Windows Terminal**: no kitty protocol: ctrl+enter and ctrl+backspace are lost (alt+enter,
  alt+backspace).

A terminal that sends alt with another layout's character (no kitty protocol) is read by the place
harness guesses for it.

### Multiplexers

- **zellij**: `support_kitty_keyboard_protocol true` (its default); its own bindings on keys harness
  does not use (ctrl+shift+letters are free: harness uses shift with arrows only). It passes no
  key's place: harness guesses it ([keys.md](keys.md#in-any-layout)).
- **tmux**: `set -s extended-keys on`, `set -as terminal-features 'xterm*:extkeys'`,
  `set -g allow-passthrough on` (pictures), `set -g mouse on`.

### Shells

option+←/→ by words once the terminal sends alt+←/→:

- **fish**: `bind alt-left backward-word`, `bind alt-right forward-word`.
- **zsh**: `bindkey '^[[1;3D' backward-word`, `bindkey '^[[1;3C' forward-word`.
- **bash** (`~/.inputrc`): `"\e[1;3D": backward-word`, `"\e[1;3C": forward-word`.

### Browsers

A browser keeps some keys (ctrl+n, ctrl+t, ctrl+w, alt+home…): their alt or ctrl twin works
([keys.md](keys.md)). The web app reads keys as every client does, the browser telling each key's place (`KeyN`), so every layout works there.
On a Mac ⌘ counts as ctrl, ⌘↑/⌘↓ are the transcript's ends, ⌘V pastes a picture too.

## Checking a stack by itself

`harness keys --check --json --wait <seconds> --out <file>` takes the keys in the order of
`harness keys --list --json`: a script presses them there, for each layout, and reads the results.

- **macOS**: System Events presses keys by their code (`osascript -e 'tell application "System
  Events" to key code 45 using control down'`, the codes of `kVK_*` in Carbon's `Events.h`); the
  layout switches with `TISSelectInputSource` (a few lines of Swift). The process pressing keys
  needs Accessibility (System Settings → Privacy & Security).
- **Linux**: `xdotool key ctrl+n` (X11), `ydotool` or `wtype` (Wayland); the layout with
  `setxkbmap us` / `setxkbmap ru` or `gsettings`.

Run it in a window of its own (a new terminal window, a multiplexer session of its own) so its keys
reach nothing else, and put the layout back after.
