#!/bin/sh
# Builds the ZIP to upload to extensions.gnome.org.
set -e
cd "$(dirname "$0")"
gnome-extensions pack --force --podir=po \
    --extra-source=history.js --extra-source=paste.js --extra-source=panel.js \
    --extra-source=gifs.js --extra-source=images.js \
    --extra-source=data --extra-source=LICENSE .
