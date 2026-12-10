#!/bin/sh
# Build the signed Samsung TV store package Samwall-store.wgt (author-signature.xml + signature1.xml).
# Needs Tizen Studio's CLI and a security profile holding the Samsung author + distributor certificates.
# Every store update MUST be signed with the same author certificate as the first upload.
#   SAMWALL_PROFILE=samwall-store sh tools/build-store.sh
set -e
cd "$(dirname "$0")/.."
TIZEN=${TIZEN:-$HOME/tizen-studio/tools/ide/bin/tizen}
PROFILE=${SAMWALL_PROFILE:-samwall-store}
if [ -e provision.json ]; then echo "provision.json present: refusing to build a store package next to it" >&2; exit 1; fi
STAGE=$(mktemp -d "${TMPDIR:-/tmp}/samwall-store.XXXXXX")
trap 'rm -rf "$STAGE"' EXIT
sh tools/version.sh
cp -r config.xml index.html icon.png css js service "$STAGE"/
"$TIZEN" package -t wgt -s "$PROFILE" -- "$STAGE" >/dev/null
mv "$STAGE"/*.wgt Samwall-store.wgt
unzip -l Samwall-store.wgt | grep -q signature1.xml
unzip -l Samwall-store.wgt | grep -q author-signature.xml
ls -la Samwall-store.wgt
