#!/bin/zsh
# Builds the phone app and puts it on a real iPhone.
#
#   APPLE_DEVELOPMENT_TEAM=<team id> mobile/scripts/install-on-iphone.sh [phone name or id]
#
# Without a name it takes the only paired iPhone in reach. A free Apple team's app stops
# opening after 7 days: run this again. Needs xcodegen.
#
# Not `tauri ios build`: that refuses to start without Apple's iPhone
# simulator, several GB that a real phone has no use for.
set -eu -o pipefail

: ${APPLE_DEVELOPMENT_TEAM:?Set it to your Apple team id.}
mobile=${0:A:h:h}
rust=$mobile/src-tauri
project=$rust/gen/apple
icons=$project/Assets.xcassets/AppIcon.appiconset
app="$project/build/device/Build/Products/release-iphoneos/Mota Remote.app"
export PATH="$HOME/.cargo/bin:$PATH" IPHONEOS_DEPLOYMENT_TARGET=15.0

reachable_iphone() {
  local list=$(mktemp)
  xcrun devicectl list devices --json-output "$list" >/dev/null
  python3 -I - "$list" <<'EOF'
import json, sys
devices = json.load(open(sys.argv[1]))["result"]["devices"]
phones = [d["hardwareProperties"]["udid"] for d in devices
          if d["hardwareProperties"].get("deviceType") == "iPhone"
          and d["connectionProperties"].get("pairingState") == "paired"
          and d["connectionProperties"].get("tunnelState") != "unavailable"]
if not phones:
    sys.exit("No iPhone in reach. Unlock it and join this Mac's Wi-Fi, or use a cable.")
if len(phones) > 1:
    sys.exit(f"Found {len(phones)} iPhones. Name the one to use.")
print(phones[0])
EOF
}

create_project() {
  (cd $mobile && npm run tauri -- ios init --ci --skip-targets-install)
  local made=$(mktemp -d)
  (cd $mobile && npm run tauri -- icon $mobile/app-icon.png -o $made) >/dev/null
  cp $made/ios/*.png $icons/
}

# The Swift side is built unoptimised, which line tables bring about: Swift 6.4
# hides the functions Rust calls when it optimises. Rust stays optimised.
build_library() {
  (cd $mobile && npm run build)
  (cd $rust && CARGO_PROFILE_RELEASE_DEBUG=line-tables-only cargo rustc --lib --release \
    --crate-type staticlib --target aarch64-apple-ios --features tauri/custom-protocol)
  mkdir -p $project/Externals/arm64/release $project/assets
  cp $rust/target/aarch64-apple-ios/release/libmota_remote_lib.a \
    $project/Externals/arm64/release/libapp.a
}

# Tauri's project, minus the step that needs `tauri ios build` running, plus
# the Apple libraries iroh uses.
describe_project() {
  python3 -I - $project/project.yml $project/device.yml <<'EOF'
import sys

text = open(sys.argv[1]).read()

def swap(old, new):
    global text
    if text.count(old) != 1:
        sys.exit(f"Tauri's project changed shape: expected one {old!r}")
    text = text.replace(old, new)

swap("name: mota-remote\n", "name: mota-remote-device\n")
swap("iOS: 14.0", "iOS: 15.0")
# Linked in already. As a plain source it would also be copied into the app.
swap("      - path: Externals\n", "      - path: Externals\n        buildPhase: none\n")
text, found, _ = text.partition("    preBuildScripts:\n")
if not found:
    sys.exit("Tauri's project changed shape: no build script to take out")
for library in ("libresolv.tbd", "Network.framework", "SystemConfiguration.framework"):
    text += f"      - sdk: {library}\n"
open(sys.argv[2], "w").write(text)
EOF
  (cd $project && xcodegen generate --quiet --spec device.yml)
  # xcodegen writes this file afresh, so ours goes in after it.
  /usr/libexec/PlistBuddy -c "Merge $rust/Info.ios.plist" $project/mota-remote_iOS/Info.plist
}

sign_app() {
  (cd $project && xcodebuild -quiet -project mota-remote-device.xcodeproj -scheme mota-remote_iOS \
    -configuration release -destination "id=$1" -derivedDataPath build/device \
    -allowProvisioningUpdates -allowProvisioningDeviceRegistration \
    DEVELOPMENT_TEAM=$APPLE_DEVELOPMENT_TEAM CODE_SIGN_STYLE=Automatic build)
}

phone=${1:-$(reachable_iphone)}
[[ -f $project/project.yml ]] || create_project
build_library
describe_project
sign_app $phone
xcrun devicectl device install app --device $phone "$app"
