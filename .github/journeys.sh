#!/usr/bin/env bash
# GitHub publishes steps as they finish, and a job's logs only after it ends.
# On the first failure turn this step red. Its successor waits for the SAME
# Playwright process, including teardown and traces. Never rerun or filter.
set -euo pipefail
dir="${RUNNER_TEMP:?}/yink-journeys"

if [[ $# -gt 0 ]]; then
  mkdir "$dir"
  export YINK_FIRST_FAILURE="$dir/first"
  : > "$dir/log"
  # Wake immediately on a failure or exit. The timeout only streams the log
  # while healthy and covers a child killed before it can send a final line.
  mkfifo "$YINK_FIRST_FAILURE"
  exec 4<> "$YINK_FIRST_FAILURE"
  (
    status=0
    "$@" || status=$?
    echo "$status" > "$dir/done"
    echo done >&4
    exit "$status"
  ) </dev/null >> "$dir/log" 2>&1 &
  pid=$!
  echo "$pid" > "$dir/pid"
  exec 3< "$dir/log"
  while kill -0 "$pid" 2>/dev/null; do
    if read -r -t 1 where <&4; then
      [[ "$where" != done ]] || break
      cat <&3 | tee -a "$dir/shown"
      [[ "$where" =~ ^tests/[a-zA-Z0-9_./-]+\.e2e\.ts:[0-9]+$ ]] || where=browser
      echo "First failure in $where"
      echo "first=$where" >> "$GITHUB_OUTPUT"
      exit 1
    fi
    cat <&3 | tee -a "$dir/shown"
  done
  cat <&3
  wait "$pid"
else
  # A failure is already visible. Keep the rest of the log, including a
  # final diagnostic from a process that died without writing a status.
  read -r pid < "$dir/pid"
  exec 4<> "$dir/first"
  while [[ ! -s "$dir/done" ]] && kill -0 "$pid" 2>/dev/null; do
    if read -r -t 1 <&4; then break; fi
  done
  tail -c "+$(( $(wc -c < "$dir/shown") + 1 ))" "$dir/log"
  read -r status < "$dir/done"
  exit "$status"
fi
