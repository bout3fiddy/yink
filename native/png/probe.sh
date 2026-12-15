#!/bin/sh
# Test the locally staged release or the lib directory unpacked from a release archive.
set -eu
cd "$(dirname "$0")/../.."
if [ "$#" = 0 ]; then bun run build:cli; fi
dir=${1:-$PWD/lib}
test -f "$dir/picture_copy_thread.mjs"
probe="$dir/probe-$$.mjs"
trap 'rm -f "$probe"' EXIT
bun build native/png/probe.ts --target=node --format=esm --outfile "$probe"
for runtime in bun node; do
  "$runtime" "$probe"
done
