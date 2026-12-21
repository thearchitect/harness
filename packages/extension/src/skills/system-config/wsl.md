# Windows (WSL2)

## Inside WSL: home-manager standalone

The Linux distribution in WSL2 is configured as any Linux ([linux.md](linux.md)): home-manager in
`~/.config/home-manager`, without root.

- systemd in the distribution (`[boot] systemd=true` in `/etc/wsl.conf`, then `wsl --shutdown` from
  Windows) gives user services, the harness hub among them. Changing `/etc/wsl.conf` needs root and a
  restart of WSL: say so, and record it in the repository's `AGENTS.md`.
- GUI programs open in WSLg's windows; their desktop entries appear in Windows' Start menu.

## Outside WSL: Windows itself

Windows' own settings, its programs (winget, the Microsoft Store), drivers and `.wslconfig` (memory,
processors, networking of WSL) are not this repository's: it cannot own them. A change there is the
user's to make by hand; if they want it remembered, write it in the repository's `AGENTS.md` (what,
where, why).

## Network: a VPN of Windows

WSL2 in NAT mode does not see a Windows VPN client that works as a proxy on `127.0.0.1`, and often
not its tunnel either (harness's documentation: `docs/operations/windows.md`, "Network: VPN and
proxies"). Check `wslinfo --networking-mode`, the `*_proxy` variables and
`curl -s https://ipinfo.io/country`. Then, with the user:

- the VPN client's TUN mode, if it has one: nothing to change in WSL;
- else mirrored networking: `.wslconfig` is not the repository's. Read it through
  `$(wslpath "$(cmd.exe /c 'echo %UserProfile%' | tr -d '\r')")/.wslconfig`, explain the lines
  (`networkingMode=mirrored`, `autoProxy=true` under `[wsl2]`), and with the user's consent change
  it with a backup beside it; the user runs `wsl --shutdown` from Windows. Then set the proxy's
  variables for the hub's service in the repository (`systemd.user.sessionVariables`,
  [linux.md](linux.md)) and write the decision into `AGENTS.md`;
- else a proxy for the providers alone (`docs/operations/proxy.md`).

## Notes

- Files of Windows are under `/mnt/c/…`: work on projects inside the distribution's own filesystem
  (much faster), never configure Windows' files from home-manager.
- `localhostForwarding` (on by default) lets Windows' browser reach services of the distribution
  on `localhost`.
