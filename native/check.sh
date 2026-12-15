#!/bin/sh
# A single independent Linux job. No cargo invocation in any browser or Bun shard.
set -eu
cd "$(dirname "$0")/.."
rustfmt --edition 2021 --check formal/rtc.rs formal/frames.rs formal/png.rs
for crate in rtc png; do
  (
    cd "native/$crate"
    cargo fmt --check
    cargo clippy --locked --all-targets -- -D warnings
    cargo test --locked
  )
done
