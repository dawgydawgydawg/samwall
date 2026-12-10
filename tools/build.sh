#!/bin/sh
# Build Samwall.wgt (public, no provisioning) and, if provision.json exists, Samwall-private.wgt with it.
set -e
cd "$(dirname "$0")/.."
rm -f Samwall.wgt Samwall-private.wgt
sh tools/version.sh
zip -q -r -X Samwall.wgt config.xml index.html icon.png css js service
if [ -f provision.json ]; then cp Samwall.wgt Samwall-private.wgt; zip -q -X Samwall-private.wgt provision.json; fi
ls -la *.wgt
