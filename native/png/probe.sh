#!/bin/bash
set -eu
cd "$(dirname "$0")/../.."
bun run build:cli
bun build native/png/probe.ts --target=node --format=esm --outfile lib/probe.mjs
trap 'rm -f lib/probe.mjs' EXIT
for runtime in bun node; do
  "$runtime" lib/probe.mjs
  "$runtime" lib/probe.mjs "$PWD/native/png/target/release/yink-png"
  "$runtime" lib/probe.mjs "$PWD/lib/no-such-binary"
done
