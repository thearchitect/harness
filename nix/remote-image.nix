# lib.mkRemoteImage: the OCI image of a machine of harness hubs, one for each of its users (Linux,
# Fly.io).
#
#   harness.lib.mkRemoteImage {
#     pkgs;                 # nixpkgs of the image's system
#     config;               # remote.yaml: the machine's address, its users, their initial settings
#     envs;                 # cage store envs: user-<name>.cage (that user's hub and agents get its variables)
#     extraPackages ? [ ];  # tools for the agents beyond the image's own
#     name ? "harness-remote";
#     tag ? "latest";
#   }
#
# s6-svscan supervises each user's hub — `harness hub` as that user's uid with their cage env, on
# loopback (127.0.0.1:8791, 8792, …), named by its route (the user's name) — and the router in
# front of them (`harness hub router`, its own uid): port 8080 behind Fly's TLS proxy, one address
# for every user, each connection passed to its user's hub by the credential it carries. Each hub
# keeps its idle marker (/run/harness/idle/<name>/idle) while nobody uses it and nothing works;
# when every hub has been idle ten minutes and nobody is connected, the router exits, its finish
# script ends s6, the machine stops, and Fly starts it again at the next request. At boot,
# harness-boot prepares the users' homes on the volume (/data/home/<name>) and starts s6.
# Plaintext secrets never enter the image; devices are paired on the machine (`fly ssh console`,
# `harness hub device add --name <device>` as the user).
#
# The image is nix2container's: layers made from the Nix store as they are sent, no tarball.
# `image.copyTo docker://<registry>/<app>:<tag>` deploys it (a layer the registry has, by skopeo's
# cache of what it sent, is not sent again), `image.copyToPodman` loads it.
{ self, nix2container }:
{
  pkgs,
  config,
  envs,
  extraPackages ? [ ],
  name ? "harness-remote",
  tag ? "latest",
}:
let
  system = pkgs.stdenv.hostPlatform.system;
  # a server's bundle: no Harness app (kitty, Mesa) — nobody sits at it
  # a server: no Harness app, and its users' machines are not configured from it (no system-config)
  bundle = self.packages.${system}.default.override {
    desktop = false;
    skills.system-config = false;
  };
  inherit (bundle.passthru) cage;
  harness = "${bundle}/bin/harness";

  remoteTools = import ./remote-tools.nix pkgs;
  agentTools = remoteTools.tools;
  inherit (remoteTools) nixLdLibraries;

  # remote.yaml → passwd, group, each user's hub and the router as s6 services. Built, not
  # evaluated: no IFD.
  etc = pkgs.runCommand "${name}-etc" { nativeBuildInputs = [ pkgs.yq-go pkgs.jq ]; } ''
    mkdir -p $out/etc/harness-remote/envs $out/etc/ssh $out/etc/s6
    yq -o=json '.' ${config} > remote.json
    cp remote.json $out/etc/harness-remote/remote.json
    url=$(jq -er '.url' remote.json)
    jq -e '(.users | length) > 0 and all(.users[]; (.name | test("^[a-z0-9-]{1,32}$")) and (.uid | type == "number"))' remote.json > /dev/null \
      || { echo "remote.yaml: users need a name (a-z, 0-9, -) and a uid" >&2; exit 1; }

    {
      echo "root:x:0:0:root:/root:/bin/bash"
      echo "harness-router:x:999:999:harness router:/var/empty:/bin/false"
      echo "nobody:x:65534:65534:nobody:/var/empty:/bin/false"
    } > $out/etc/passwd
    {
      echo "root:x:0:"
      echo "harness-router:x:999:"
      echo "nogroup:x:65534:"
    } > $out/etc/group
    echo "hosts: files dns" > $out/etc/nsswitch.conf
    # Agents run git over SSH unattended: trust a host key on first use.
    printf 'Host *\n  StrictHostKeyChecking accept-new\n' > $out/etc/ssh/ssh_config

    routes='{}'
    markers='{}'
    port=8791
    for user in $(jq -r '.users[].name' remote.json); do
      uid=$(jq -r --arg user "$user" '.users[] | select(.name == $user) | .uid' remote.json)
      echo "$user:x:$uid:$uid:$user:/data/home/$user:/bin/bash" >> $out/etc/passwd
      echo "$user:x:$uid:" >> $out/etc/group
      marker=/run/harness/idle/$user/idle
      routes=$(jq -c --arg user "$user" --arg at "127.0.0.1:$port" '. + { ($user): $at }' <<< "$routes")
      markers=$(jq -c --arg user "$user" --arg marker "$marker" '. + { ($user): $marker }' <<< "$markers")

      # The user's hub: their uid, on loopback behind the router (Fly terminates TLS), their route,
      # their idle marker, their cage env (decrypted by root's machine identity, then the identity
      # is out of reach of the hub).
      jq -n --arg listen "127.0.0.1:$port" --arg url "$url" --arg route "$user" --arg marker "$marker" \
        '{ server: true, network: { listen: $listen, proxy: true, url: $url }, route: $route, idleMarker: $marker }' \
        > $out/etc/harness-remote/hub-$user.json
      mkdir -p $out/etc/s6/hub-$user
      envfile=""
      if [ -f ${envs}/user-$user.cage ]; then
        cp ${envs}/user-$user.cage $out/etc/harness-remote/envs/
        envfile="/etc/harness-remote/envs/user-$user.cage"
      else
        : # the user has no secrets in the deployment
      fi
      {
        echo "#!/bin/sh"
        echo "export HOME=/data/home/$user USER=$user"
        echo "cd \"\$HOME\""
        if [ -n "$envfile" ]; then
          # cage reads the machine identity as root; the hub and its agents never see its path
          echo "exec env CAGE_SSH_IDENTITY=/run/harness/machine-identity ${cage}/bin/cage run -raw -no-mask $envfile - env -u CAGE_SSH_IDENTITY s6-setuidgid $user ${harness} hub --config /etc/harness-remote/hub-$user.json"
        else
          echo "exec s6-setuidgid $user ${harness} hub --config /etc/harness-remote/hub-$user.json"
        fi
      } > $out/etc/s6/hub-$user/run
      chmod +x $out/etc/s6/hub-$user/run
      port=$((port + 1))
    done

    # The router: its own uid, the one public port; it reads only the hubs' idle markers.
    jq -n --argjson routes "$routes" --argjson markers "$markers" \
      '{ listen: "0.0.0.0:8080", proxy: true, routes: $routes, sleep: { minutes: 10, markers: $markers } }' \
      > $out/etc/harness-remote/router.json
    mkdir -p $out/etc/s6/router
    cat > $out/etc/s6/router/run <<EOF
    #!/bin/sh
    export HOME=/var/empty
    exec s6-setuidgid harness-router ${harness} hub router --config /etc/harness-remote/router.json
    EOF
    # the router's exit when every hub sleeps (0) ends the container; a failure is restarted
    cat > $out/etc/s6/router/finish <<EOF
    #!/bin/sh
    if [ "\$1" = 0 ]; then exec ${pkgs.s6}/bin/s6-svscanctl -t /etc/s6; else exit 0; fi
    EOF
    chmod +x $out/etc/s6/router/run $out/etc/s6/router/finish
  '';

  # Boot: the users' homes on the volume and their initial settings, their idle markers' places,
  # then s6.
  boot = pkgs.writeShellScriptBin "harness-boot" ''
    set -euo pipefail
    remote=/etc/harness-remote/remote.json
    if [ -e /run/harness/machine-identity ]; then chmod 600 /run/harness/machine-identity; else :; fi
    mkdir -p /data/home /run/harness/idle && chmod 755 /data/home /run/harness/idle

    for user in $(${pkgs.jq}/bin/jq -r '.users[].name' $remote); do
      home=/data/home/$user
      mkdir -p $home && chown $user:$user $home && chmod 700 $home
      # the user's initial agent settings (an existing file is never touched)
      if [ ! -e $home/.harness/agent/settings.json ]; then
        ${pkgs.util-linux}/bin/setpriv --reuid=$user --regid=$user --clear-groups sh -c "umask 077; mkdir -p $home/.harness/agent && cat > $home/.harness/agent/settings.json" \
          < <(${pkgs.jq}/bin/jq '.defaultSettings // {}' $remote)
      else
        : # the user's own settings
      fi
      # the hub writes its marker here; the router may only look whether it is there
      rm -rf /run/harness/idle/$user
      mkdir /run/harness/idle/$user && chown $user:harness-router /run/harness/idle/$user && chmod 750 /run/harness/idle/$user
    done
    exec ${pkgs.s6}/bin/s6-svscan /etc/s6
  '';

  # The root: the contents as links into the store (as dockerTools' contents), and the image's own
  # directories; /tmp writable by all (perms below).
  root = pkgs.symlinkJoin {
    name = "${name}-root";
    paths = contents;
  };
  dirs = pkgs.runCommand "${name}-dirs" { } ''
    mkdir -p $out/root $out/data $out/run/harness $out/usr/bin $out/lib64 $out/var/empty
    ln -s ${pkgs.coreutils}/bin/env $out/usr/bin/env
    ln -s ${pkgs.nix-ld}/libexec/nix-ld $out/lib64/ld-linux-x86-64.so.2
  '';
  tmp = pkgs.runCommand "${name}-tmp" { } "mkdir -p $out/tmp";

  contents = [
    etc
    boot
    bundle
    cage
  ]
  ++ (with pkgs; [
    s6
    execline
    bashInteractive
    coreutils
    findutils
    gnugrep
    gnused
    gawk
    diffutils
    gnutar
    gzip
    which
    procps
    util-linux
    less
    git
    openssh
    curl
    jq
    cacert
    tzdata
  ])
  ++ agentTools
  ++ extraPackages;
in
nix2container.packages.${system}.nix2container.buildImage {
  inherit name tag;
  copyToRoot = [
    root
    dirs
    tmp
  ];
  perms = [
    {
      path = tmp;
      regex = ".*";
      mode = "1777";
    }
  ];
  # by popularity: what changes between deploys (harness, the configuration) apart from the rest
  maxLayers = 100;
  config = {
    Cmd = [ "/bin/harness-boot" ];
    Env = [
      "PATH=/bin"
      "SSL_CERT_FILE=${pkgs.cacert}/etc/ssl/certs/ca-bundle.crt"
      "LANG=C.UTF-8"
      "TZDIR=${pkgs.tzdata}/share/zoneinfo"
      "NIX_LD=${pkgs.stdenv.cc.bintools.dynamicLinker}"
      "NIX_LD_LIBRARY_PATH=${pkgs.lib.makeLibraryPath nixLdLibraries}"
      # mise installs prebuilt runtimes, never builds them from source
      "MISE_NODE_COMPILE=0"
      "MISE_PYTHON_COMPILE=0"
      # tools from the image (Claude Code among the extra packages) are updated by the next image, never in place
      "DISABLE_AUTOUPDATER=1"
      "HARNESS_REVISION=${self.shortRev or self.dirtyShortRev or "unknown"}"
    ];
    ExposedPorts."8080/tcp" = { };
  };
}
