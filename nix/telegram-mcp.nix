# telegram-mcp (github.com/chigwell/telegram-mcp: Python, Telethon), the agents' Telegram MCP
# server: the project at its release tag (the flake's input `telegram-mcp`) with the dependencies of
# its own uv.lock, built by uv2nix into a virtual environment of their own (it pins mcp < 2, nixpkgs
# has 2.x). Its bin/ holds `telegram-mcp` and the environment's `python` (Telethon for the login):
# the bundle names both in its manifest and puts neither on a PATH.
{
  lib,
  callPackage,
  python3,
  uv2nix,
  pyproject-nix,
  pyproject-build-systems,
  src,
}:
let
  workspace = uv2nix.lib.workspace.loadWorkspace { workspaceRoot = src; };
  set = (callPackage pyproject-nix.build.packages { python = python3; }).overrideScope (
    lib.composeManyExtensions [
      pyproject-build-systems.overlays.wheel
      (workspace.mkPyprojectOverlay { sourcePreference = "wheel"; })
      (final: prev: {
        # pyaes (Telethon's AES of last resort) is published as an sdist alone, whose setup.py
        # declares no build system: setuptools given here. Goes when a pyaes release in its uv.lock
        # has a wheel or a pyproject.toml (its build fails without this, as the check shows).
        pyaes = prev.pyaes.overrideAttrs (old: {
          nativeBuildInputs = old.nativeBuildInputs ++ final.resolveBuildSystem { setuptools = [ ]; };
        });
        # Its install guard (telegram_mcp/install_guard.py) starts only a distribution installed
        # from a source it can name, since another project owns its name on PyPI: the provenance
        # pip records for a git install (PEP 610 direct_url.json), this tag and commit. Goes when
        # the guard does or the name on PyPI is its own (checks.telegram-mcp-starts fails
        # without it: "Refusing to start").
        telegram-mcp = prev.telegram-mcp.overrideAttrs (old: {
          postInstall = (old.postInstall or "") + ''
            for d in $out/${final.python.sitePackages}/telegram_mcp-*.dist-info; do
              echo '{"url": "https://github.com/chigwell/telegram-mcp", "vcs_info": {"vcs": "git", "requested_revision": "v${old.version}", "commit_id": "${src.rev}"}}' > "$d/direct_url.json"
            done
          '';
        });
      })
    ]
  );
  version = set.telegram-mcp.version;
in
(set.mkVirtualEnv "telegram-mcp-${version}" workspace.deps.default).overrideAttrs (old: {
  passthru = (old.passthru or { }) // {
    inherit version;
  };
})
