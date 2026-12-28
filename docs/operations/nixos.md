# NixOS

The flake's `nixosModules.default` runs a harness hub as a systemd service for each user who
wants one without a window open:

```nix
{
  imports = [ harness.nixosModules.default ];
  services.harness.hubs = {
    alice = { };
    bob = { listen = "127.0.0.1:8790"; url = "https://bob.example.ts.net"; };
  };
}
```

Each hub becomes `harness-<user>.service` (`harness hub`) running as that user, with its
configuration in the Nix store. `listen` gives the user's devices network access behind a TLS
proxy (`tailscale serve`, Caddy; `proxy = true` for an address off loopback); `url` is the address
pairing links carry. Set here, the network access is read-only in the user's panel (`/hub`). Agents and their
background tasks are the service's children and stop with it; they get what a login of the user
gets from the system — its PATH (the wrappers, the user's and the system's profiles) and
`environment.sessionVariables` — but not what a shell's own configuration adds. A user has one hub on a machine:
with the service running, that user's harness windows connect to it instead of holding one. The
`harness` command is installed for `harness hub device …`. `services.harness.package` is the
harness the hubs run: a configured one (`.override { bundled = …; agentPackages = …; }`,
[install.md](install.md)) gives its tools and packages to the services' agents. `secrets.root` puts
the user's store of secrets in a place of the user's own (`"~/dotfiles/harness-secrets"`: his git;
[install.md](install.md#secrets)), else it is `~/.harness/.cage`. The module's VM test
(`nix/module-test.nix`) runs two users' hubs and pairs a device with one.
