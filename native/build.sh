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
for part in lib lib/native "$dir"; do
  if [ -L "$part" ]; then echo "Refusing to stage through a link at $part" >&2; exit 1; fi
  mkdir -p "$part"
  if [ -n "$(find "$part" -prune \( -perm -020 -o -perm -002 \) -print)" ]; then
    echo "$part must only be writable by its owner for Yink to use native helpers." >&2
    exit 1
  fi
done
for crate in rtc png; do
  (
    cd "native/$crate"
    CARGO_TARGET_DIR=target cargo build --locked --release
  )
  # A running peer can finish on the previous executable.
  install -m 755 "native/$crate/target/release/yink-$crate" "$dir/.yink-$crate-$$"
  mv "$dir/.yink-$crate-$$" "$dir/yink-$crate"
done
# What a GIF shows, in words. Only a Mac whose tools know its own model can build it, and Yink
# does without it elsewhere.
rm -f "$dir/yink-gif"
if [ "$(uname -s)" = Darwin ] && command -v swiftc >/dev/null 2>&1; then
  if swiftc -O -parse-as-library -target "$(uname -m)-apple-macos27.0" native/gif/main.swift \
    -o "$dir/.yink-gif-$$" 2>/dev/null; then
    chmod 755 "$dir/.yink-gif-$$"
    mv "$dir/.yink-gif-$$" "$dir/yink-gif"
  else
    rm -f "$dir/.yink-gif-$$"
    echo 'No helper for GIFs: it needs the tools of macOS 27.'
  fi
fi
test "$("$dir/yink-rtc" --check)" = yink-rtc-1
