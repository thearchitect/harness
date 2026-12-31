# The Info.plist of the Harness app (macOS): kitty's own as an app of its own — harness's name,
# identifier and icon, its executable `Harness Launcher` (macos-app/harness.m, which runs kitty; a name
# no command of the bundle has in any letter case: kitty puts its directory first on its windows'
# PATH), Terminus from
# its own Resources/fonts, none of kitty's claims on URLs and files, and harness's own words for
# what macOS asks the operator on behalf of the programs harness's agents run. No kitty
# configuration here: this plist is every user's, and `harness __apps` writes the user's
# (LSEnvironment.KITTY_CONFIG_DIRECTORY, ~/.harness/macos/kitty-config) into the copy it signs.
# Nor the real identifier: macOS keeps the operator's grants by it and the signature they were
# granted to, so only the copy `harness __apps` places and signs carries it (it writes it there);
# this bundle's copy, which runs from the store unsigned by harness, carries `….unplaced`.
#
#   python3 harness-app.py <kitty's Info.plist> <out Info.plist>
import plistlib
import sys

source, target = sys.argv[1:3]
with open(source, "rb") as file:
    info = plistlib.load(file)

info["CFBundleName"] = "Harness"
info["CFBundleDisplayName"] = "Harness"
info["CFBundleIdentifier"] = "io.github.thearchitect.harness.app.unplaced"
info["CFBundleExecutable"] = "Harness Launcher"
info["CFBundleIconFile"] = "Harness"
info.pop("CFBundleIconName", None)  # kitty's icon in its Assets.car would win over Harness.icns
for claim in ("CFBundleURLTypes", "CFBundleDocumentTypes", "UTExportedTypeDeclarations", "UTImportedTypeDeclarations", "NSServices"):
    info.pop(claim, None)
info["LSEnvironment"] = {name: value for name, value in info.get("LSEnvironment", {}).items() if name != "KITTY_CONFIG_DIRECTORY"}
info["ATSApplicationFontsPath"] = "fonts"
# the hubs of other machines over SSH, found on the local network
info["NSBonjourServices"] = ["_ssh._tcp"]

# What macOS shows the operator when a program asks: harness's, never kitty's
for key in [key for key in info if key.startswith("NS") and "UsageDescription" in key]:
    info.pop(key)
PREFIX = "harness's agents run under Harness: "
usage = {
    "NSCameraUsageDescription": "a program they run takes a picture or video you asked for",
    "NSMicrophoneUsageDescription": "a program they run records sound you asked for",
    "NSContactsUsageDescription": "a program they run reads or changes your contacts for a task you gave",
    "NSCalendarsFullAccessUsageDescription": "a program they run reads or changes your calendars' events for a task you gave",
    "NSCalendarsUsageDescription": "a program they run reads or changes your calendars' events for a task you gave",
    "NSRemindersFullAccessUsageDescription": "a program they run reads or changes your reminders for a task you gave",
    "NSRemindersUsageDescription": "a program they run reads or changes your reminders for a task you gave",
    "NSPhotoLibraryUsageDescription": "a program they run reads your photo library for a task you gave",
    "NSAppleEventsUsageDescription": "a program they run controls another app for a task you gave",
    "NSBluetoothAlwaysUsageDescription": "a program they run talks to a Bluetooth device for a task you gave",
    "NSLocalNetworkUsageDescription": "they reach machines on your local network (other hubs over SSH, servers you develop)",
    "NSSpeechRecognitionUsageDescription": "a program they run recognizes speech for a task you gave",
    "NSMotionUsageDescription": "a program they run reads the motion sensors for a task you gave",
    "NSLocationUsageDescription": "a program they run reads your location for a task you gave",
    "NSSystemAdministrationUsageDescription": "a program they run changes the system's settings for a task you gave",
}
for key, why in usage.items():
    info[key] = PREFIX + why
info["NSLocationTemporaryUsageDescriptionDictionary"] = PREFIX + usage["NSLocationUsageDescription"]

with open(target, "wb") as file:
    plistlib.dump(info, file)
