#!/usr/bin/env bash
# Prepares packages/app for a native build (iOS, Android): its node_modules (the Nix build of its
# lockfile), the fonts (the Nix build, as ttf), the icons (nix/icons.nix) and the native projects
# (`expo prebuild`).
#
#   nix/app-native.sh android|ios
#
# Then: Android — `cd packages/app/android && ./gradlew assembleDebug` (needs the Android SDK:
# ANDROID_HOME); iOS — `xcodebuild` in packages/app/ios on macOS. CI: native-android.yml,
# native-apple.yml.
set -euo pipefail

ROOT="$(cd "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")/.." && pwd)"
PLATFORM="${1:?usage: nix/app-native.sh android|ios}"
APP="$ROOT/packages/app"

modules="$(nix build --no-link --print-out-paths "$ROOT#appModules")"
fonts="$(nix build --no-link --print-out-paths "$ROOT#appFonts")"
icons="$(nix build --no-link --print-out-paths "$ROOT#icons")"

# Gradle builds the native libraries inside node_modules (<package>/android/build): a writable copy
rm -rf "$APP/node_modules"
# (the store's modes kept: hermesc and the other tools stay executable)
cp -R "$modules/node_modules" "$APP/node_modules"
chmod -R u+w "$APP/node_modules"
mkdir -p "$APP/assets/fonts"
cp -f "$fonts"/*.ttf "$APP/assets/fonts/"
chmod u+w "$APP/assets/fonts"/*.ttf
cp -f "$icons/icon.png" "$icons/adaptive-foreground.png" "$icons/favicon.png" "$APP/assets/"
chmod u+w "$APP/assets"/*.png

cd "$APP"
CI=1 EXPO_NO_TELEMETRY=1 node node_modules/expo/bin/cli prebuild --platform "$PLATFORM" --no-install --clean
