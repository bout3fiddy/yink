#!/bin/bash
set -eu
cd "$(dirname "$0")/../.."
binary=${1:-$PWD/native/png/target/release/yink-png}
test -x "$binary"
bun run build:cli
bun build native/png/probe.ts --target=node --format=esm --outfile lib/probe.mjs
trap 'rm -f lib/probe.mjs' EXIT
for runtime in bun node; do
  "$runtime" lib/probe.mjs
  "$runtime" lib/probe.mjs "$binary"
  "$runtime" lib/probe.mjs "$PWD/lib/no-such-binary"
done
