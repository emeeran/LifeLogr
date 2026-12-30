#!/usr/bin/env bash
# Align, sign and verify a release APK.
#
# Usage: ANDROID_KEYSTORE=<file> ANDROID_KEYSTORE_PASSWORD=<password> \
#          scripts/sign-apk.sh <unsigned.apk> <x.y.z> <output.apk>
#
# Android only updates an app in place when the new APK has the same signing
# certificate, so an APK signed with any other key is refused here rather than
# shipped. The build-tools come from $BUILD_TOOLS, or the newest in $ANDROID_HOME.
set -euo pipefail

in="${1:?usage: sign-apk.sh <unsigned.apk> <x.y.z> <output.apk>}"
version="${2:?missing version}"
out="${3:?missing output path}"
: "${ANDROID_KEYSTORE:?}" "${ANDROID_KEYSTORE_PASSWORD:?}"
export ANDROID_KEYSTORE_PASSWORD

# SHA-256 of the public certificate every release since 0.21.2 carries.
expected_cert="${EXPECTED_CERT:-d5193704a84a257ed9b995c6bfa989e026844965023c6d87431a2dd4fa2eab86}"
tools="${BUILD_TOOLS:-$(find "${ANDROID_HOME:?}/build-tools" -mindepth 1 -maxdepth 1 | sort -V | tail -n1)}"
aligned="$(mktemp)"
trap 'rm -f "$aligned"' EXIT

"$tools/zipalign" -f -P 16 4 "$in" "$aligned"
"$tools/apksigner" sign --ks "$ANDROID_KEYSTORE" --ks-key-alias lifelogr \
  --ks-pass env:ANDROID_KEYSTORE_PASSWORD --out "$out" "$aligned"
rm -f "$out.idsig"

# Build-tools versions label this line differently; a second signer would add a line and fail.
cert="$("$tools/apksigner" verify --print-certs "$out" | sed -n 's/.*certificate SHA-256 digest: //p' | sort -u)"
if [ "$cert" != "$expected_cert" ]; then
  rm -f "$out"
  echo "sign-apk: signed with certificate '$cert', but installed apps need '$expected_cert'" >&2
  exit 1
fi

IFS=. read -r major minor patch <<< "$version"
code=$((major * 1000000 + minor * 1000 + patch))
badging="$("$tools/aapt2" dump badging "$out")"
if ! grep -q "^package: name='com.lifelogr.mobile' versionCode='$code' versionName='$version'" <<< "$badging"; then
  rm -f "$out"
  echo "sign-apk: APK does not identify as com.lifelogr.mobile $version ($code):" >&2
  head -n1 <<< "$badging" >&2
  exit 1
fi
echo "sign-apk: $out is $version ($code), signed with the release key"
