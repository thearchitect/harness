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

## Notes

- Files of Windows are under `/mnt/c/…`: work on projects inside the distribution's own filesystem
  (much faster), never configure Windows' files from home-manager.
- `localhostForwarding` (on by default) lets Windows' browser reach services of the distribution
  on `localhost`.
