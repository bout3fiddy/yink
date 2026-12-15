#!/bin/sh
# Stage just this machine's programs alongside the CLI. Never run Cargo on an installed board.
set -eu
cd "$(dirname "$0")/.."
case "$(uname -s)/$(uname -m)" in
  Darwin/arm64) target=darwin-arm64 ;;
  Darwin/x86_64) target=darwin-x64 ;;
  Linux/x86_64) target=linux-x64 ;;
  Linux/aarch64) target=linux-arm64 ;;
  *) echo 'This platform uses the built-in TypeScript implementations.'; exit 0 ;;
esac
umask 022
dir="lib/native/$target"
mkdir -p "$dir"
for crate in rtc png; do
  (
    cd "native/$crate"
    CARGO_TARGET_DIR=target cargo build --locked --release
  )
  # A running peer can finish on the previous executable.
  install -m 755 "native/$crate/target/release/yink-$crate" "$dir/.yink-$crate-$$"
  mv "$dir/.yink-$crate-$$" "$dir/yink-$crate"
done
test "$("$dir/yink-rtc" --check)" = yink-rtc-1
