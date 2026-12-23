#!/usr/bin/env bash
# Rebuild, deploy, re-sign, and re-register the locally patched Safari extension
# into /Applications/Mister Download Manager.app using the app's own version and nmhost.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
APP="${MDM_APP:-/Applications/Mister Download Manager.app}"
STAGE="$ROOT/target/extension/safari"
TMPAPP="/tmp/mdm-stage-$$.app"

if [ ! -d "$APP" ]; then
  echo "Error: app bundle not found at $APP" >&2
  exit 1
fi

VERSION="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$APP/Contents/Info.plist")"
NMHOST="$APP/Contents/PlugIns/Mister Download Manager.appex/Contents/MacOS/misterdownloadmanager-nmhost"
if [ ! -x "$NMHOST" ]; then
  NMHOST="$APP/Contents/MacOS/misterdownloadmanager-nmhost"
fi
if [ ! -x "$NMHOST" ]; then
  echo "Error: misterdownloadmanager-nmhost not found inside $APP" >&2
  exit 1
fi

echo "==> Staging Safari extension (version $VERSION)"
rm -rf "$STAGE"
mkdir -p "$STAGE"
for f in background.js capture-m3u8.js video.js page.js popup.html popup.css popup.js popup-ui.js popup-downloads.js; do
  cp "$ROOT/extension/$f" "$STAGE/$f"
done
cp -R "$ROOT/extension/icons" "$STAGE/icons"
cp -R "$ROOT/extension/_locales" "$STAGE/_locales"
rm -rf "$STAGE/_locales/si"

python3 - "$ROOT/extension/manifest.safari.json" "$STAGE/manifest.json" "$VERSION" <<'EOF'
import re, sys
src_path, dst_path, version = sys.argv[1], sys.argv[2], sys.argv[3]
src = open(src_path, "r", encoding="utf-8").read()
out = re.sub(r'("version"\s*:\s*)"[^"]*"', rf'\1"{version}"', src, count=1)
open(dst_path, "w", encoding="utf-8").write(out)
EOF

echo "==> Checking JS syntax (UTF-8)"
for f in "$STAGE"/*.js; do
  node --check "$f"
done

echo "==> Checking background.js syntax under simulated GB18030 decoding"
TMP_GB="/tmp/mdm_bg_gb_$$.js"
python3 - "$STAGE/background.js" "$TMP_GB" <<'EOF'
import sys
data = open(sys.argv[1], "rb").read().decode("gb18030", "replace")
open(sys.argv[2], "w", encoding="utf-8").write(data)
EOF
node --check "$TMP_GB"
rm -f "$TMP_GB"

echo "==> Building .appex"
rm -rf "$TMPAPP"
mkdir -p "$TMPAPP/Contents/PlugIns"
bash "$ROOT/tools/safari/build-appex.sh" "$TMPAPP" arm64-apple-macos14.0 "$STAGE" "$NMHOST" "$VERSION" "-"

echo "==> Installing .appex and re-signing outer app"
rm -rf "$APP/Contents/PlugIns/Mister Download Manager.appex"
cp -R "$TMPAPP/Contents/PlugIns/Mister Download Manager.appex" "$APP/Contents/PlugIns/"
rm -rf "$TMPAPP"

codesign --force --sign - "$APP"
codesign --verify --deep --strict "$APP"
pluginkit -a "$APP/Contents/PlugIns/Mister Download Manager.appex"
echo "==> Done! Restart Safari (Cmd+Q), re-enable unsigned extensions, and verify MDM is checked."
