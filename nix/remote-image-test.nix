# The remote image in a VM under podman: it boots (the users' homes), s6 runs each user's hub as
# that user and the router as its own; the router serves the app on 8080, each user's device pairs
# there with its hub's code and reaches its own hub by its token, another route's token reaches
# nothing, and no user reads another's home.
{
  pkgs,
  image,
}:
let
  # the protocol's version as the sources say it: a device of this harness speaks it
  protocol = builtins.head (
    builtins.match ".*export const PROTOCOL_VERSION = ([0-9]+);.*" (builtins.readFile ../packages/protocol/src/version.ts)
  );
  # a device's hello over the router: the user of the hub that answers, or the refusal
  hello = pkgs.writeText "hello.mjs" ''
    const socket = new WebSocket("ws://127.0.0.1:8080/ws");
    socket.onopen = () => socket.send(JSON.stringify({ k: "hello", protocol: ${protocol}, client: "check", token: process.argv[2] }) + "\n");
    socket.onmessage = (event) => {
      const frame = JSON.parse(String(event.data));
      console.log(frame.k === "welcome" ? `welcome ''${frame.user}` : `''${frame.k} ''${frame.error?.code ?? ""}`);
      process.exit(0);
    };
    socket.onerror = () => {
      console.log("error");
      process.exit(1);
    };
  '';
in
pkgs.testers.runNixOSTest {
  name = "harness-remote-image";
  nodes.machine =
    { ... }:
    {
      virtualisation.memorySize = 4096;
      # the image's layers unpacked and the hubs started on more than one core: half the time
      virtualisation.cores = 4;
      # the image's layers (~6 GB, compressed as they are loaded) unpacked in podman's storage
      virtualisation.diskSize = 20480;
      virtualisation.podman.enable = true;
      environment.systemPackages = [
        pkgs.curl
        pkgs.jq
      ];
    };
  testScript = ''
    import json

    machine.wait_for_unit("multi-user.target")
    machine.succeed("${image.copyToPodman}/bin/copy-to-podman")
    machine.succeed("mkdir -p /srv/data")
    machine.succeed("podman run -d --name remote -p 8080:8080 -v /srv/data:/data harness-remote:check")
    machine.succeed("podman cp ${hello} remote:/tmp/hello.mjs")

    users = ["alice", "bob"]
    for user in users:
        machine.wait_until_succeeds(f"podman exec remote test -S /data/home/{user}/.harness/run/hub.sock", timeout=180)
        # the hub runs as its user, with its own configuration
        machine.succeed(f"podman exec remote ps -eo user:16,args | grep 'hub --config /etc/harness-remote/hub-{user}.json' | grep -v grep | grep -q '^{user} '")
    machine.succeed("podman exec remote ps -eo user:16,args | grep 'hub router --config' | grep -v grep | grep -q '^harness-router '")

    # the router serves the app's web build
    machine.wait_until_succeeds("curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:8080/ | grep -qx 200", timeout=60)
    machine.succeed("curl -s http://127.0.0.1:8080/fonts/jetbrains-mono-regular.woff2 -o /dev/null -w '%{content_type}' | grep -qx font/woff2")

    # each user's device pairs at the one address with its hub's code, and reaches that hub
    tokens = {}
    for user in users:
        added = machine.succeed(f"podman exec remote s6-setuidgid {user} env HOME=/data/home/{user} harness hub device add --name phone")
        code = added.splitlines()[1].strip()
        assert code.startswith(f"{user}."), f"the code names its hub: {code}"
        assert f"#pair={code}" in added, f"the link at the machine's address: {added}"
        paired = json.loads(machine.succeed(f"curl -sf -X POST -H 'content-type: application/json' -d '{{\"code\":\"{code}\"}}' http://127.0.0.1:8080/pair"))
        assert paired["device"] == "phone" and paired["token"].startswith(f"{user}."), paired
        tokens[user] = paired["token"]
        answer = machine.succeed(f"podman exec remote node /tmp/hello.mjs '{paired['token']}'").strip()
        assert answer == f"welcome {user}", answer

    # another route's token reaches nothing
    forged = "bob." + tokens["alice"].split(".", 1)[1]
    answer = machine.succeed(f"podman exec remote node /tmp/hello.mjs '{forged}'").strip()
    assert answer == "refused unauthorized", answer

    # no user, and not the router, reads a user's home
    machine.fail("podman exec remote setpriv --reuid=bob --regid=bob --clear-groups ls /data/home/alice")
    machine.fail("podman exec remote setpriv --reuid=harness-router --regid=harness-router --clear-groups ls /data/home/alice")
    # a hub's environment has no machine identity
    machine.fail("podman exec remote sh -c 'for p in $(pgrep -u alice -f \"hub --config\"); do cat /proc/$p/environ; done | tr \"\\0\" \"\\n\" | grep -q CAGE_SSH_IDENTITY'")
  '';
}
