# The NixOS module in a VM: a hub service for each of two users, one with network access; each
# hub's socket is its user's, and a device pairs with the networked one; a hub's agents get a
# login's PATH and variables (the system's tools, environment.sessionVariables); a proxy for the
# providers set by the system, its address with its token from a credential file, is the hub's,
# read-only to the user and never in the hub's environment; the store of secrets at the root the
# configuration names.
{
  pkgs,
  self,
}:
pkgs.testers.runNixOSTest {
  name = "harness-module";
  nodes.machine =
    { ... }:
    {
      imports = [ self.nixosModules.default ];
      virtualisation.memorySize = 2048;
      environment.systemPackages = [
        pkgs.curl
        pkgs.ripgrep
      ];
      environment.sessionVariables.HARNESS_MODULE_PROBE = "from the login";
      users.users.alice = {
        isNormalUser = true;
      };
      users.users.bob = {
        isNormalUser = true;
      };
      # the address with its token as a systemd credential (as cage's module gives it)
      systemd.services.harness-alice.serviceConfig.LoadCredential = [ "provider-proxy:/etc/harness-proxy.env" ];
      environment.etc."harness-proxy.env" = {
        text = "HARNESS_PROVIDER_PROXY=themakers-proxy+https://the-token@proxy.example.workers.dev\n";
        mode = "0600";
      };
      services.harness.hubs = {
        alice = {
          providerProxy = {
            file = "/run/credentials/harness-alice.service/provider-proxy";
            direct = [ "*.infra.test" ];
          };
          # the user's store of secrets in a place of the user's own (his git)
          secrets.root = "~/secrets";
        };
        bob = {
          listen = "127.0.0.1:8790";
          url = "http://127.0.0.1:8790";
        };
      };
    };
  testScript = ''
    machine.wait_for_unit("harness-alice.service")
    machine.wait_for_unit("harness-bob.service")
    machine.wait_until_succeeds("test -S /home/alice/.harness/run/hub.sock")
    machine.wait_until_succeeds("test -S /home/bob/.harness/run/hub.sock")
    machine.succeed("stat -c %U /home/alice/.harness/run/hub.sock | grep -qx alice")
    # what the hub (and so its agents) runs with: the system's tools on its PATH, a login's variables
    env = machine.succeed("tr '\\0' '\\n' < /proc/$(systemctl show -p MainPID --value harness-alice)/environ")
    assert "/run/current-system/sw/bin" in env, env
    assert "HARNESS_MODULE_PROBE=from the login" in env, env
    path = next(line[len("PATH="):] for line in env.splitlines() if line.startswith("PATH="))
    machine.succeed(f"env -i PATH={path} sh -c 'command -v rg'")
    # the system's proxy: declared and off; the hub tells its address set by the system, its
    # credentials held, never their value; the user switches it on, never changes its address
    proxy = machine.succeed("su alice -c 'harness hub proxy'")
    assert proxy.startswith("providers through a proxy: off"), proxy
    assert "credentials set — themakers-proxy+https://proxy.example.workers.dev (set by the system)" in proxy, proxy
    proxy = machine.succeed("su alice -c 'harness hub proxy on'")
    assert "providers through a proxy: on · credentials set — themakers-proxy+https://proxy.example.workers.dev (set by the system)" in proxy, proxy
    assert "the-token" not in proxy, proxy
    machine.fail("su alice -c 'harness hub proxy on --url http://other.example:3128'")
    assert "the-token" not in env, "the address is no variable of the hub's"
    # the store of secrets made at the configuration's root (alice has no key: it waits for one), bob's in ~/.harness
    machine.succeed("test -f /home/alice/secrets/.cage/cage.yaml")
    machine.succeed("test -f /home/bob/.harness/.cage/cage.yaml")
    secrets = machine.succeed("su alice -c 'harness secret list'")
    assert "no secrets in /home/alice/secrets" in secrets, secrets
    machine.wait_until_succeeds("curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:8790/pair | grep -qx 405")
    code = machine.succeed("su bob -c 'harness hub device add --name phone' | sed -n 2p").strip()
    machine.succeed(f"curl -sf -X POST -H 'content-type: application/json' -d '{{\"code\":\"{code}\"}}' http://127.0.0.1:8790/pair | grep -q '\"device\":\"phone\"'")
  '';
}
