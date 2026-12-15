#!/bin/sh
# On demand. All source edits happen under a private temporary directory.
set -eu
cd "$(dirname "$0")"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
cp Cargo.toml Cargo.lock "$work/"
cp -R src "$work/"
run() {
  cargo test --manifest-path "$work/Cargo.toml" --locked --offline "$1"
}
mutate() {
  file="src/$1.rs"
  sed "$2" "$file" > "$work/$file"
  if run "$3" >"$work/log" 2>&1 || ! grep -Fq "test tests::$3 ... FAILED" "$work/log"; then
    cat "$work/log"
    exit 1
  fi
  echo "Caught $1: $2"
  cp "$file" "$work/$file"
}
run ''
mutate axis 's/let emit = need <= self.target;/let emit = need < self.target;/' \
  all_small_rectangles_match_area_oracle
mutate scale 's/+ alpha \/ 2/+ 0/' all_small_rectangles_match_area_oracle
mutate filter 's/0 => (),/0 | 5 => (),/' every_invalid_filter_is_refused
mutate main 's/decoder.total_out() != len/decoder.total_out() > len/' \
  exact_framing_and_output_failure
mutate main 's/width \* height > PIXELS_MAX/width * height >= PIXELS_MAX/' \
  validate_before_allocation
