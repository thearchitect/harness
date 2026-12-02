# Remote harness

Its users' [harness](https://github.com/thearchitect/harness) hubs on a Fly.io machine: each user's
sessions run there under their own uid, in their own home, with their own keys; their TUI
(`harness`) and the harness app connect at one address, `wss://<app>.fly.dev`, and reach their
own hub by their device's credential. Created with `nix flake init -t
github:thearchitect/harness#remote`.

- `remote.yaml` — the machine's address, its users (name, uid) and their initial settings
- `.cage/` — secrets ([cage](https://github.com/themakers/cage)): each user's API keys, the deploy
  token, the machine identity
- `fly.toml` — one machine with a volume
- `bootstrap.sh` — creates the Fly app, volume, machine secret, deploy token
- `deploy.sh` — builds the image and deploys it: its layers straight from the Nix store to Fly's
  registry, the ones it has already not sent again
- `logs.sh` — a user's hub log, the router's
- `.github/workflows/deploy.yml` — deploys every push to master

## Setup

Inside `nix develop` (flyctl, cage; on Linux skopeo for `deploy.sh`):

1. **Configuration.** Edit `remote.yaml` (`url`, the users) and `fly.toml` (`app`, region).
2. **Secrets.** Edit `.cage/cage.yaml` (keys, a `user-<name>` env for each user), then:
   ```bash
   cage keygen -comment fly-machine ops:fly-machine-identity   # → recipients.fly-machine
   cage keygen -comment actions-ci ops:ci-cage-identity        # → recipients.actions-ci
   cage set -stdin alice:llm.env DEEPSEEK_API_KEY < key.txt && rm key.txt
   ```
3. **Fly.** `flyctl auth login`, then `./bootstrap.sh`.
4. **Repository and CI.** Commit, push to a private repository, and give CI its identity without
   printing it:
   ```bash
   cage dump -o ci.key ops:ci-cage-identity && gh secret set CAGE_SSH_IDENTITY < ci.key; rm ci.key
   ```
5. **Deploy.** Push (CI builds and deploys), or on Linux `cage run @root - ./deploy.sh`.
6. **Devices.** Pair each user's first device on the machine, as that user (the code lasts ten
   minutes, once):
   ```bash
   flyctl ssh console -a <app> -C "s6-setuidgid alice env HOME=/data/home/alice harness hub device add --name laptop"
   ```
   It prints a link and its QR code: open it in a browser (it is the app, paired at once), scan it
   with the app, or on a terminal `harness connect <link>`. Later devices: `/hub`, add device, in any
   client already paired.
7. **Claude Code** (when a user's agents run on it): add `claude-code` to `extraPackages`, then once
   per user on the machine `s6-setuidgid alice env HOME=/data/home/alice claude auth login`.

Operations (build, test, deploy, secrets, users, devices): `AGENTS.md`.
