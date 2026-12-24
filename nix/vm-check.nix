# A test of the sources that wants what a build's sandbox has not, run in a virtual machine: a
# network (an address besides the loopback). The sources and the inputs are the test run's
# (nix/check.nix); the file runs through nix/check.sh as a user of the machine.
#
#   file   the test file, out of the run's own (tests/vm/<name>.vm.ts)
{
  pkgs,
  tests,
  name,
  file,
}:
let
  testEnv = pkgs.lib.concatStringsSep " " (pkgs.lib.mapAttrsToList (key: value: "${key}=${value}") tests.passthru.testEnv);
in
pkgs.testers.runNixOSTest {
  name = "harness-${name}";
  nodes.machine =
    { ... }:
    {
      virtualisation.memorySize = 4096;
      virtualisation.cores = 4;
      environment.systemPackages = [
        pkgs.nodejs
        pkgs.procps
      ];
      users.users.alice = {
        isNormalUser = true;
      };
    };
  testScript = ''
    machine.wait_for_unit("multi-user.target")
    machine.succeed("su - alice -c 'cp -r --no-preserve=mode ${tests.src} src && cd src && env HARNESS_CHECK_INSIDE=1 ${testEnv} bash nix/check.sh ${file}' >&2")
  '';
}
