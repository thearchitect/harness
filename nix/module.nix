# NixOS module: a harness hub for each user who wants one running without a window — a systemd
# service as that user (agents run as that user; sessions and settings live in that user's
# ~/.harness). A user has one hub on a machine: the service, or else the first harness window.
#
#   services.harness.hubs.alice = { };
#   services.harness.hubs.bob = { listen = "127.0.0.1:8790"; url = "https://bob.example.ts.net"; };
#
# The network access and the providers' proxy set here win over the user's own (the /hub dialog
# shows them read-only):
#
#   services.harness.hubs.alice.providerProxy = {
#     url = "themakers-proxy+https://proxy.example.workers.dev";
#     tokenFile = "/run/credentials/harness-alice.service/provider-proxy";   # HARNESS_PROVIDER_PROXY_TOKEN=…
#   };
# The hub and its agents get what a login of the user gets from the system: its PATH (the
# wrappers, the user's and the system's profiles) and environment.sessionVariables; what a
# shell's own configuration adds is not the system's and stays out.
{ self }:
{
  config,
  lib,
  pkgs,
  ...
}:
let
  cfg = config.services.harness;
  # a login's PATH, as NixOS sets it (the default tools of services follow)
  loginPath = user: [
    "/run/wrappers"
    "${config.users.users.${user}.home}/.nix-profile"
    "/etc/profiles/per-user/${user}"
    "/nix/var/nix/profiles/default"
    "/run/current-system/sw"
  ];
  # a login's variables (pam_env): a list is joined as a path; PATH is loginPath's
  loginVariables = lib.mapAttrs (_: value: if builtins.isList value then lib.concatStringsSep ":" value else toString value) (
    removeAttrs config.environment.sessionVariables [ "PATH" ]
  );
  hubOptions =
    { name, ... }:
    {
      options = {
        listen = lib.mkOption {
          type = lib.types.nullOr lib.types.str;
          default = null;
          example = "127.0.0.1:8790";
          description = "Network access for the user's devices, behind a TLS proxy (tailscale serve, Caddy); the unix socket only when null.";
        };
        url = lib.mkOption {
          type = lib.types.nullOr lib.types.str;
          default = null;
          example = "https://alice.example.ts.net";
          description = "The address devices reach the hub at (pairing links).";
        };
        proxy = lib.mkOption {
          type = lib.types.bool;
          default = false;
          description = "Only a TLS proxy reaches `listen` (required for an address off loopback: the hub has no TLS of its own).";
        };
        providerProxy = lib.mkOption {
          type = lib.types.nullOr (
            lib.types.submodule {
              options = {
                url = lib.mkOption {
                  type = lib.types.str;
                  example = "socks5://127.0.0.1:1080";
                  description = "The proxy: socks5://[user:pass@]host:port, http://[user:pass@]host:port or themakers-proxy+https://<deployment>.";
                };
                tokenFile = lib.mkOption {
                  type = lib.types.nullOr lib.types.str;
                  default = null;
                  description = "A dotenv file with HARNESS_PROVIDER_PROXY_TOKEN=… (a themakers proxy's token), read by the hub alone: a systemd credential.";
                };
              };
            }
          );
          default = null;
          description = "The proxy the hub's agents reach their model providers through (docs/operations/proxy.md).";
        };
      };
    };
  configFile =
    user: hub:
    pkgs.writeText "harness-hub-${user}.json" (
      builtins.toJSON (
        lib.optionalAttrs (hub.listen != null) {
          network = {
            inherit (hub) listen proxy;
          }
          // lib.optionalAttrs (hub.url != null) { inherit (hub) url; };
        }
        // lib.optionalAttrs (hub.providerProxy != null) {
          providerProxy = {
            inherit (hub.providerProxy) url;
          }
          // lib.optionalAttrs (hub.providerProxy.tokenFile != null) { inherit (hub.providerProxy) tokenFile; };
        }
      )
    );
in
{
  options.services.harness = {
    package = lib.mkOption {
      type = lib.types.package;
      default = self.packages.${pkgs.stdenv.hostPlatform.system}.default;
      defaultText = lib.literalExpression "harness.packages.\${system}.default";
      description = "The harness bundle.";
    };
    hubs = lib.mkOption {
      type = lib.types.attrsOf (lib.types.submodule hubOptions);
      default = { };
      description = "A harness hub service by user name.";
    };
  };

  config = lib.mkIf (cfg.hubs != { }) {
    # the command for clients and administration (harness hub device …)
    environment.systemPackages = [ cfg.package ];

    systemd.services = lib.mapAttrs' (
      user: hub:
      lib.nameValuePair "harness-${user}" {
        description = "harness hub of ${user}";
        wantedBy = [ "multi-user.target" ];
        after = [ "network-online.target" ];
        wants = [ "network-online.target" ];
        path = loginPath user;
        environment = loginVariables;
        serviceConfig = {
          User = user;
          ExecStart = "${lib.getExe' cfg.package "harness"} hub --config ${configFile user hub}";
          Restart = "on-failure";
          RestartSec = 5;
          # agents and background tasks are the hub's children: stopping the hub stops them
          KillMode = "control-group";
          TimeoutStopSec = 30;
        };
      }
    ) cfg.hubs;
  };
}
