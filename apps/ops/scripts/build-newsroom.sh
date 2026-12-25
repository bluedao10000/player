#!/bin/sh
set -eu
node_modules/.bin/esbuild scripts/newsroom.ts --bundle --platform=node --format=esm --external:pg --external:sharp --outfile=.local/newsroom.mjs
