#!/bin/sh
# Builds build/lifelogr-blood.apk for arm64. Needs the Android SDK (build-tools, a platform, an NDK) and JDK 17+.
# Signs with $LIFELOGR_KEYSTORE (password in $LIFELOGR_KEYSTORE_PASS), or a local debug key made on first use.
set -eu
root=$(cd -- "$(dirname -- "$0")/.." && pwd); cd "$root"
sdk="${ANDROID_HOME:-$HOME/Android/Sdk}"
ANDROID_NDK_HOME="${ANDROID_NDK_HOME:-$(ls -d "$sdk"/ndk/* | sort -V | tail -1)}"; export ANDROID_NDK_HOME
tools=$(ls -d "$sdk"/build-tools/* | sort -V | tail -1)
jar="$sdk/platforms/android-36/android.jar"
[ -f "$jar" ] || { echo "install platforms;android-36" >&2; exit 1; }
scripts/gen-schema.sh --check
blood pkg fetch >/dev/null

# The C host and Java view must match the locked ui package exactly.
cache="${BLOOD_PKG_CACHE:-$HOME/.cache/blood/v1/pkgs}"
header=$(find "$cache" -name AndroidApp.h | head -1); hostdir=$(dirname "$header")
abi=$(dirname "$(find "$cache" -name ui_host_abi.h | head -1)")
[ -f "$header" ] && [ -f "$abi/ui_host_abi.h" ] || { echo "ui host sources not found in $cache" >&2; exit 1; }
mkdir -p android/host/android/host android/host/mac
install -m 644 "$header" android/host/android/
for f in "$hostdir"/host/*.c "$hostdir"/host/*.h "$hostdir"/host/*.inc; do install -m 644 "$f" android/host/android/host/; done
for f in ui_host_abi ui_host_abi_gen ui_clips ui_icons ui_ime; do install -m 644 "$abi/$f.h" android/host/; done
install -m 644 "$abi/mac/ui_types.h" android/host/mac/

work=build/apk; rm -rf "$work"; mkdir -p "$work/classes" "$work/dex" "$work/lib/arm64-v8a"
blood build ${DEV:+--dev} lifelogr.android --emit cdylib --target android-arm64 -o "$work/lib/arm64-v8a/liblifelogr.so" & native=$!
javac -nowarn -source 17 -target 17 -classpath "$jar" -d "$work/classes" "$hostdir"/java/org/bloodlang/ui/*.java android/java/com/lifelogr/blood/*.java
"$tools/d8" --release --min-api 28 --lib "$jar" --output "$work/dex" $(find "$work/classes" -name '*.class')
"$tools/aapt2" compile --dir android/res -o "$work/res.zip"
mkdir -p "$work/assets"
install -m 644 ../frontend/src/assets/tariq-memorial-tribute.jpg "$work/assets/tribute.jpg"
"$tools/aapt2" link -I "$jar" -A "$work/assets" --manifest android/AndroidManifest.xml -o "$work/base.apk" "$work/res.zip"
wait "$native"
(cd "$work" && zip -q -0 base.apk lib/arm64-v8a/liblifelogr.so && zip -q -j base.apk dex/classes.dex)
"$tools/zipalign" -f -P 16 4 "$work/base.apk" "$work/aligned.apk"
key="${LIFELOGR_KEYSTORE:-build/debug.keystore}"; pass="${LIFELOGR_KEYSTORE_PASS:-android}"
if [ -z "${LIFELOGR_KEYSTORE:-}" ] && [ ! -f "$key" ]; then
    keytool -genkeypair -keystore "$key" -storepass "$pass" -alias debug -keyalg RSA -keysize 2048 -validity 10000 -dname "CN=Debug" >/dev/null 2>&1
fi
KS_PASS="$pass" "$tools/apksigner" sign --ks "$key" --ks-pass env:KS_PASS --out build/lifelogr-blood.apk "$work/aligned.apk"
"$tools/apksigner" verify build/lifelogr-blood.apk
echo "built build/lifelogr-blood.apk"
