# Operations

A remote harness deployment: its users' [harness](https://github.com/thearchitect/harness) hubs on
one Fly.io machine, behind one router. This repository holds only what is private: the
configuration, the encrypted secrets, the Fly app. Code changes go to harness.

## What is where

- `flake.nix` — `packages.x86_64-linux.image`: `harness.lib.mkRemoteImage` over `remote.yaml` and
  `.cage/store/envs`; the dev shell (harness bundle with `cage`, `flyctl`, `jq`, `yq`; on Linux
  `skopeo`).
- `remote.yaml` — the machine's address (`url`), the users (name, uid) and their initial
  `~/.harness/agent/settings.json` (pi's).
- `.cage/` — secrets. `cage.yaml` is the layout; `.cage/store/` (committed) is ciphertext;
  `.cage/secrets/` is plaintext and never committed. The image carries `envs/user-<name>.cage`
  only: each user's hub and agents get their own env's variables, decrypted at start by the
  machine identity.
- `fly.toml` — app, region, volume `/data`, the machine identity file, `[http_service]` for the
  router.
- `bootstrap.sh` — one-time Fly setup. `deploy.sh` — build and deploy the committed tree.
  `logs.sh` — a user's hub log, the router's.
- On the machine: s6 supervises each user's `harness hub` as their uid on loopback
  (127.0.0.1:8791, 8792, … in the order of `remote.yaml`) and `harness hub router` as
  `harness-router` on port 8080: it passes each connection to the hub its credential names
  (tokens and pairing codes start with the user's name). Homes: `/data/home/<name>` (0700;
  sessions in `~/.harness/hub/sessions`, paired devices in `~/.harness/hub/` as hashes only, the
  log in `~/.harness/log/`). Idle markers: `/run/harness/idle/<name>/idle`.
- In the image for the agents: gh, glab, go, gcc, python3 with pydicom/numpy/pillow, uv, node,
  ffmpeg, ImageMagick, exiftool, dcmtk, zip, mise; prebuilt binaries run through nix-ld. Rust and
  Zig come through mise into a home (`mise use -g rust`). More: `extraPackages` in `flake.nix`
  (Fly unpacks the image into an 8 GB root filesystem: keep it under 7 GB).

## Build

Everything inside `nix develop`:

```bash
nix flake check            # evaluates the flake
nix build .#image          # the image: its layers' description, made from the Nix store when sent (Linux)
nix flake update harness   # take the latest harness
```

## Test

1. `nix build .#image` — configuration and secrets layout are valid.
2. After a deploy:
   - `./logs.sh router` shows `router_start` with every user's route, and no failures;
   - `./logs.sh <user> --since 1h` shows `hub_start` for each user;
   - `flyctl ssh console -a <app>`: `ps -eo user,args` shows each `harness hub` under its user and
     `harness hub router` under `harness-router`; `/proc/<pid>/environ` of a hub has no
     `CAGE_SSH_IDENTITY`;
   - from a paired device: `harness` lists the hub, starts a session there, a message gets its
     answer.

## Publish

- Push to master: CI (`.github/workflows/deploy.yml`) runs `cage run @ci-deploy - ./deploy.sh`:
  `nix run .#image.copyTo` sends the layers to `registry.fly.io/<app>:<short commit>` from the Nix
  store (no tarball); skopeo's cache, which CI keeps, skips the layers the registry has.
- By hand, on Linux: `nix develop -c cage run @root - ./deploy.sh` (needs a clean tree; the image
  tag is the short commit).
- Roll back: `flyctl deploy -a <app> --image registry.fly.io/<app>:<older tag>`.
- A deploy restarts the hubs: running agents stop, sessions stay on disk and open again from any
  client.

## Secrets

Never print a value: no `cat` of `.cage/secrets`, no values in command lines; `cage set -stdin`,
`cage set -gen`, `cage run`, `cage dump -o <file>` into a temporary file that is removed right
after use.

- Change a value: `cage set -stdin <file> <NAME> < value-file`, then commit `.cage/store`.
- Add a recipient (a key): edit `cage.yaml`, `cage encrypt`, commit.
- The machine identity (`ops:fly-machine-identity`) is the only Fly secret; it decrypts each
  user's env for their hub. After rotating it, rerun `bootstrap.sh` and deploy.

## Users

- Add: a new, never reused uid in `remote.yaml`; in `cage.yaml` their dir, key and
  `user-<name>` env with `fly-machine` among its recipients; their keys with `cage set -stdin`;
  commit, deploy; pair their first device (README, step 6).
- Remove: drop them from `remote.yaml` and `cage.yaml`, deploy; their home stays on the volume
  until deleted by hand.

## Devices

Pair a device on the machine as its user (README, step 6); list or revoke them with
`harness hub device list|revoke --name <device>` run the same way, or in `/hub` of any client.

## Telemetry

Each hub logs as JSON lines under its user's `~/.harness/log/` (connections, refusals, agents,
requests, runs); `./logs.sh <user> [--since 1h] [--source hub,agent] [--json]` prints them through
`harness logs`. The router logs a JSON line per connection routed or refused (never a token or a
code) and its sleep to stderr: `./logs.sh router` (`flyctl logs`).
