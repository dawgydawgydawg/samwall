#!/bin/sh
# Write js/version.js (shown under the logo and in the log): version from config.xml + short git commit.
cd "$(dirname "$0")/.."
V=$(sed -n 's/.*<widget[^>]* version="\([0-9][0-9.]*\)".*/\1/p; s/.* id="http[^"]*" version="\([0-9][0-9.]*\)".*/\1/p' config.xml | head -1)
C=$(git rev-parse --short HEAD 2>/dev/null || true)
git diff --quiet HEAD -- config.xml index.html css js 2>/dev/null || C="${C:+$C+}local"
printf "window.CW_BUILD = { version: '%s', commit: '%s' };\n" "$V" "$C" > js/version.js
