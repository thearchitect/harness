# Windows

harness on Windows is its Linux bundle in WSL2, best effort: there is no Windows build, and
nothing of harness but its installer knows Windows (AGENTS.md, "Windows: through WSL2 only").

## Installing

1. WSL2 with a Linux distribution ([Microsoft's guide](https://learn.microsoft.com/windows/wsl/install)),
   systemd on in it (`[boot] systemd=true` in `/etc/wsl.conf`,
   [systemd in WSL](https://learn.microsoft.com/windows/wsl/systemd)), so the hub can run as a
   user service; without it the hub lives inside the first harness window.
2. In the distribution, the installer of the [README](../../README.md#install): it installs Nix
   and harness as on any Linux.
3. With WSLg (Windows 11, or Windows 10 with WSL from the Microsoft Store) the installer puts
   **Harness** on the Windows desktop: it opens the Harness app — the bundle's kitty with harness's
   configuration — in a window of WSLg. WSLg also lists the app in the Start menu by its desktop
   entry. The shortcut goes through your Nix profile, so updates keep it working; it is placed
   again only by running the installer again.

## How it works there

- **Drawing**: the app's kitty draws with the bundle's Mesa: through WSL's d3d12 driver on the GPU
  where Windows offers it, in software (llvmpipe) otherwise. At a fractional display scale WSLg
  scales the window and it looks blurred (WSLg's own limit).
- **Links and the clipboard**: pi sends links to Windows' default browser and reads and writes
  Windows' clipboard, text and pictures, through PowerShell when it runs in WSL
  (`@earendil-works/pi-coding-agent`, `dist/utils/wsl.js`).
- **Signing in through a browser**: the browser of Windows comes back to `127.0.0.1:<port>` and WSL2
  forwards it to the distribution (`localhostForwarding`, on by default; mirrored networking too),
  where the hub is: nothing to pass on.
- **The shared browser** (`/browser`) is Linux Chrome in a window of WSLg; it does not become
  Windows' default browser.
- **Windows Terminal**: `wsl -d <distribution> -- harness` works, but Windows Terminal is not one
  of the terminals harness's keys are made for ([keys](keys.md)): ctrl+enter and ctrl+backspace do
  not arrive (alt+enter and alt+backspace do), and pictures in the transcript are not drawn. The
  Harness app has neither limit.

## What there is not

No native Windows build, no hub as a Windows service, no Windows shortcut kept current by updates,
no checks of WSLg, the shortcut or the clipboard. The WSL2 workflow (`.github/workflows/wsl.yml`)
builds the bundle and runs its smoke tests in WSL2 on GitHub's Windows runner; it runs only by hand,
when asked, and a red run blocks nothing.
