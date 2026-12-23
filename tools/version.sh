#!/bin/sh
# Neue App-Version setzen: alle Dateiverweise bekommen ?v=<neu>, damit Handys
# den neuen Code laden statt der zwischengespeicherten Fassung.
set -e
cd "$(dirname "$0")/.."
V=$(date +%Y%m%d%H%M)
sed -i -E "s/(app\.js|tausch-seite\.js|style\.css)(\?v=[0-9]+)?\"/\1?v=$V\"/g" index.html tausch.html
sed -i -E "s#\"\./(store|ocr|tausch|camera)\.js(\?v=[0-9]+)?\"#\"./\1.js?v=$V\"#g" app.js
sed -i -E "s#\"\./config\.js(\?v=[0-9]+)?\"#\"./config.js?v=$V\"#g" store.js tausch-seite.js
sed -i -E "s/^export const APP_VERSION = \"[0-9]*\";/export const APP_VERSION = \"$V\";/" app.js
printf '{"v":"%s"}\n' "$V" > version.json
echo "$V"
