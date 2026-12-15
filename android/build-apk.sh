#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
ANDROID_SDK="${ANDROID_SDK_ROOT:-${ANDROID_HOME:-/usr/lib/android-sdk}}"
AAPT="$ANDROID_SDK/build-tools/debian/aapt"
APKSIGNER="$ANDROID_SDK/build-tools/debian/apksigner"
ZIPALIGN="$ANDROID_SDK/build-tools/debian/zipalign"
ANDROID_JAR="$ANDROID_SDK/platforms/android-23/android.jar"
WORK_DIR="/tmp/my-aura-apk"
OUTPUT="$ROOT_DIR/My-Aura-Assistant.apk"

for tool in "$AAPT" "$APKSIGNER" "$ZIPALIGN" "$ANDROID_JAR"; do
  if [ ! -e "$tool" ]; then
    echo "Missing Android SDK component: $tool" >&2
    exit 1
  fi
done

DX_JAR="$WORK_DIR/dx.jar"
mkdir -p "$WORK_DIR/classes"
rm -rf "$WORK_DIR/classes"/*

if [ ! -f "$DX_JAR" ]; then
  curl -L --fail -o "$DX_JAR" \
    https://repo1.maven.org/maven2/com/rover12421/android/dx/1.16/dx-1.16.jar
fi

javac -source 8 -target 8 -bootclasspath "$ANDROID_JAR" \
  -d "$WORK_DIR/classes" \
  "$ROOT_DIR/android/app/src/main/java/com/gprivacy506/myauraassistant/MainActivity.java"

java -cp "$DX_JAR" com.android.dx.command.Main --dex \
  --output="$WORK_DIR/classes.dex" "$WORK_DIR/classes"

"$AAPT" package -f \
  -M "$ROOT_DIR/android/app/src/main/AndroidManifest.xml" \
  -I "$ANDROID_JAR" \
  -S "$ROOT_DIR/android/app/src/main/res" \
  -F "$WORK_DIR/unsigned.apk"

cd "$WORK_DIR"
zip -q unsigned.apk classes.dex
"$ZIPALIGN" -f 4 unsigned.apk aligned.apk

KEYSTORE="$WORK_DIR/debug.keystore"
if [ ! -f "$KEYSTORE" ]; then
  keytool -genkeypair -noprompt -keystore "$KEYSTORE" \
    -storepass android -keypass android -alias androiddebugkey \
    -keyalg RSA -keysize 2048 -validity 10000 \
    -dname "CN=Android Debug,O=Android,C=US"
fi

"$APKSIGNER" sign --ks "$KEYSTORE" --ks-key-alias androiddebugkey \
  --ks-pass pass:android --key-pass pass:android \
  --out "$OUTPUT" aligned.apk

echo "$OUTPUT"
