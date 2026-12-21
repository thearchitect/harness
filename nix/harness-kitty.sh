#!@runtimeShell@
# harness-kitty (Linux): the bundle's kitty with the Harness app's configuration (nix/kitty/), its
# fonts, and OpenGL wherever it runs. On NixOS the host's drivers (/run/opengl-driver) as they
# are; elsewhere the bundle's Mesa — the GPU's driver where Mesa has one (Intel, AMD, virtio, d3d12
# under WSL), llvmpipe in software otherwise (NVIDIA's own driver outside NixOS among them). The
# variables it sets for that are kitty's alone: its configuration gives its windows' programs the
# ones they had (harness.conf, `env`).
set -euo pipefail

export HARNESS_HOST_LD_LIBRARY_PATH="${LD_LIBRARY_PATH-}"
if [[ -d /run/opengl-driver/lib ]]; then
  : # NixOS: the host's drivers, found by kitty's libraries themselves
else
  export __EGL_VENDOR_LIBRARY_FILENAMES=@mesa@/share/glvnd/egl_vendor.d/50_mesa.json
  export __GLX_VENDOR_LIBRARY_NAME=mesa
  export LIBGL_DRIVERS_PATH=@mesa@/lib/dri
  export GBM_BACKENDS_PATH=@mesa@/lib/gbm
  library_path=@mesa@/lib:@libglvnd@/lib
  if [[ -d /usr/lib/wsl/lib ]]; then
    library_path="$library_path:/usr/lib/wsl/lib" # WSL's d3d12: libd3d12, libdxcore
  else
    : # no WSL
  fi
  export LD_LIBRARY_PATH="$library_path${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
fi
# the bundle's fonts (Terminus) and the system's
export FONTCONFIG_FILE=@fontsConf@
export KITTY_CONFIG_DIRECTORY=@config@
exec @kitty@/bin/kitty "$@"
