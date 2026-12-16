#!/usr/bin/env bash
# Bun can emit 'close' before its worker closes the descriptor. Close the read
# end of a real pipe before showing the test the first line. Keep the CLI's exit code.
"$@" | {
  IFS= read -r line || exit 1
  exec <&-
  printf '%s\n' "$line"
}
exit "${PIPESTATUS[0]}"
