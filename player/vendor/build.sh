#!/usr/bin/env bash
#
# build.sh
#
# Writes c2pa-web.js: the C2PA SDK the signature check runs, bundled with its
# dependencies into one file, so that code doesn't come from a CDN (#203).
# npm checks every package against the hash in package-lock.json, and the same
# lock gives the same file: run it and `git diff` shows if the copy was edited.
#
# To update c2pa-web: player/README.md, "Our copy of c2pa-web".
#
# Needs Node and npm. Installs in a temporary folder: infra/upload.sh uploads
# every *.js under player/, so there must be no node_modules here.

set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

cp "$here/package.json" "$here/package-lock.json" "$here/entry.mjs" "$work"
cd "$work"
npm ci --ignore-scripts --no-audit --no-fund

# The licences ask for their notice in every copy, so it goes in the file.
{
  echo "/*! Written by player/vendor/build.sh. Don't edit it by hand."
  for name in @contentauth/c2pa-web @contentauth/c2pa-utilities highgain ts-deepmerge; do
    echo
    node -p 'const p = require(process.argv[1]); `${p.name} ${p.version} (${p.license})`' "./node_modules/$name/package.json"
    find "node_modules/$name" -maxdepth 1 -iname "licen[sc]e*" -exec cat {} +
  done
  echo "*/"
} > licences.txt

# Not through npx: on Windows it goes through cmd.exe, which cuts the command
# at the banner's first line break and loses --outfile. Written here and then
# copied, so a build that writes no file fails instead of keeping the old copy.
./node_modules/.bin/esbuild entry.mjs --bundle --format=esm --charset=utf8 \
  --banner:js="$(cat licences.txt)" --outfile=c2pa-web.js
cp c2pa-web.js "$here/c2pa-web.js"
