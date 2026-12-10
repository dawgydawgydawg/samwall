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
cp -r config.xml index.html icon.png css js "$STAGE"/
# Store edition: Samsung allows <tizen:service> only to partners, so the helper service, the privilege used to start it
# and the service files are left out, and the app is told it runs without them.
python3 - "$STAGE" <<'PY'
import re, sys
d = sys.argv[1]
p = d + '/config.xml'; s = open(p).read()
s, n = re.subn(r'\s*<!--[^>]*Helper service[^>]*-->\s*<tizen:service .*?</tizen:service>', '', s, flags=re.S)
assert n == 1, 'service block not found'
s, n = re.subn(r'\s*<tizen:privilege name="http://tizen.org/privilege/application.launch"/>', '', s)
assert n == 1, 'application.launch privilege not found'
s = s.replace('<feature name="http://tizen.org/feature/web.service"/>', '')
assert 'tizen:service' not in s and 'web.service' not in s
open(p, 'w').write(s)
p = d + '/js/edition.js'; s = open(p).read()
assert "CW_EDITION = 'full'" in s
open(p, 'w').write(s.replace("CW_EDITION = 'full'", "CW_EDITION = 'store'"))
PY
"$TIZEN" package -t wgt -s "$PROFILE" -- "$STAGE" >/dev/null
mv "$STAGE"/*.wgt Samwall-store.wgt
unzip -l Samwall-store.wgt | grep -q signature1.xml
unzip -l Samwall-store.wgt | grep -q author-signature.xml
if unzip -l Samwall-store.wgt | grep -q " service/"; then echo "service files in the store package" >&2; exit 1; fi
unzip -p Samwall-store.wgt js/edition.js | grep -q "'store'"
ls -la Samwall-store.wgt
