# harness's icon in every format, from its one source (nix/icon/harness.svg): the macOS app's
# Harness.icns, the iOS icon (no transparency: iOS masks it itself), Android's adaptive foreground
# (the window in the safe zone, its background the app's color), the web's favicon, the Linux
# desktop entry's PNG and the Windows shortcut's Harness.ico. Made by their sources alone, never
# by the commit.
{
  lib,
  runCommand,
  librsvg,
  libicns,
  imagemagick,
}:
runCommand "harness-icons"
  {
    nativeBuildInputs = [
      librsvg
      libicns
      imagemagick
    ];
    src = ./icon/harness.svg;
  }
  ''
    mkdir -p $out
    png() { rsvg-convert --width "$1" --height "$1" "$src" --output "$2"; }

    # macOS: every size up to 1024 (ic10)
    for size in 16 32 128 256 512 1024; do
      png $size icon-$size.png
    done
    png2icns $out/Harness.icns icon-16.png icon-32.png icon-128.png icon-256.png icon-512.png icon-1024.png

    # iOS: 1024, the window on the app's background, no alpha channel
    magick icon-1024.png -background '#1e1e24' -alpha remove -alpha off $out/icon.png

    # Android: the window within the 66% safe zone of a 1024 foreground (its background: the app's color)
    rsvg-convert --width 676 --height 676 "$src" --output inner.png
    magick -size 1024x1024 xc:none inner.png -gravity center -composite $out/adaptive-foreground.png

    # the web
    png 196 $out/favicon.png
    png 48 $out/favicon-48.png
    png 180 $out/apple-touch-icon.png

    # Linux: the desktop entry's icon
    install -Dm644 icon-256.png $out/share/icons/hicolor/256x256/apps/harness.png

    # Windows (a WSL shortcut): 16, 32, 48, 256
    png 48 icon-48.png
    magick icon-16.png icon-32.png icon-48.png icon-256.png $out/Harness.ico

    # what each platform takes: sizes, iOS's without alpha, every size in the icns
    test "$(magick identify -format '%wx%h %A' $out/icon.png)" = "1024x1024 Undefined"
    test "$(magick identify -format '%wx%h' $out/adaptive-foreground.png)" = 1024x1024
    test "$(magick identify -format '%wx%h' $out/favicon.png)" = 196x196
    test "$(magick identify -format '%w ' $out/Harness.ico)" = "16 32 48 256 "
    icns2png -l $out/Harness.icns > icns.txt
    for kind in ic10 ic09 ic08 ic07 il32 is32; do
      grep -q "$kind" icns.txt || { cat icns.txt; echo "Harness.icns: no $kind" >&2; exit 1; }
    done
  ''
