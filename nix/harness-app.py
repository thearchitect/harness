# The Info.plist of the Harness app (macOS): kitty's own — its executable, its privacy texts for
# what programs in it ask (camera, microphone, …) — as an app of its own: harness's name,
# identifier and icon, the bundle's kitty configuration (LSEnvironment: also when the Dock or
# Spotlight starts it), Terminus from its own Resources/fonts, and none of kitty's claims on
# URLs and files.
#
#   python3 harness-app.py <kitty's Info.plist> <out Info.plist> <kitty config directory>
import plistlib
import sys

source, target, config = sys.argv[1:4]
with open(source, "rb") as file:
    info = plistlib.load(file)

info["CFBundleName"] = "Harness"
info["CFBundleDisplayName"] = "Harness"
info["CFBundleIdentifier"] = "io.github.thearchitect.harness.app"
info["CFBundleIconFile"] = "Harness"
info.pop("CFBundleIconName", None)  # kitty's icon in its Assets.car would win over Harness.icns
for claim in ("CFBundleURLTypes", "CFBundleDocumentTypes", "UTExportedTypeDeclarations", "UTImportedTypeDeclarations", "NSServices"):
    info.pop(claim, None)
info["LSEnvironment"] = {**info.get("LSEnvironment", {}), "KITTY_CONFIG_DIRECTORY": config}
info["ATSApplicationFontsPath"] = "fonts"

with open(target, "wb") as file:
    plistlib.dump(info, file)
