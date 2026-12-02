# Fly.io

`nix flake init -t github:thearchitect/harness#remote` creates a deployment repository: the
machine's address and its users (`remote.yaml`), their encrypted API keys (cage), `fly.toml`,
scripts for bootstrap, deploy and logs, and a CI workflow. Its README and AGENTS.md describe the
whole procedure.

The image (`lib.mkRemoteImage`, `nix/remote-image.nix`) runs under s6 a hub for each user —
`harness hub` as that user's uid with their own cage env, on loopback, its `route` the user's name
— and the router in front of them, `harness hub router` as its own uid on `0.0.0.0:8080` with
`proxy` on: only Fly's proxy reaches the port, and it terminates TLS for `https://<app>.fly.dev`.
Every user's devices use that one address; the router passes each connection to the hub its
credential names and serves the app ([hub.md](hub.md#several-users-on-one-machine)). Devices pair
with a link from `/hub` (the first one on the machine's console, as the user: `harness hub device
add`).

The image is [nix2container](https://github.com/nlewo/nix2container)'s: its layers are made from
the Nix store as they are sent, so a deploy writes no tarball, and a layer the registry already
has (by skopeo's cache, which the template's CI keeps) is not sent again — a deploy sends what
changed, mostly harness itself.

The machine sleeps: when nobody is connected and every hub has been idle (`idleMarker`) for ten
minutes, the router exits, its s6 finish script ends the container, and Fly
(`auto_start_machines`, restart `on-failure`) starts it again at the next request — a device
connecting, the app opened — in seconds. An agent at work keeps its hub, and the machine, awake
even with every client gone. At boot the image prepares the users' homes on the volume. A VM test
(`nix/remote-image-test.nix`) loads the image into podman (`copyToPodman`), boots it, pairs a device of each user at the
one address and checks that each reaches its own hub.
