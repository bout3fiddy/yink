#!/bin/sh
# Manual only. No downloads, repository writes, global settings or background workers.
set -eu
: "${TLA_JAR:?Set TLA_JAR to an absolute path to tla2tools.jar}"
cd "$(dirname "$0")"
source_dir=$PWD
work=$(mktemp -d "${TMPDIR:-/tmp}/yink-tlc.XXXXXXXX")
trap 'rm -rf "$work"' EXIT
cp ./*.tla ./*.cfg "$work/"
cd "$work"
check() {
  model=$1
  config=$2
  expected=$3
  echo "$model: $config"
  status=0
  set --
  if [ "$config" = Requests ]; then set -- -dump dot,actionlabels graph; fi
  "${JAVA:-java}" -XX:+UseParallelGC -Xmx512m -cp "$TLA_JAR" tlc2.TLC -workers 1 \
    -noGenerateSpecTE "$@" -config "$config.cfg" "$model.tla" > "$config.log" 2>&1 || status=$?
  if [ "$expected" = pass ]; then
    if [ "$status" -eq 0 ] && grep -q 'No error has been found' "$config.log"; then
      grep 'distinct states found, 0 states left' "$config.log" | tail -1
      return
    fi
  elif [ "$status" -ne 0 ] && grep -Eq "(Invariant|Action property) $expected is violated" "$config.log"; then
    echo "  Caught $expected as expected"
    if [ "${TRACES:-0}" = 1 ]; then sed -n '/^Error:/,$p' "$config.log"; fi
    return
  fi
  cat "$config.log"
  exit 1
}
mutate() {
  sed "s/^  $2 = FALSE$/  $2 = TRUE/" "$1.cfg" > "$2.cfg"
  check "$1" "$2" "$3"
}

check Requests Requests pass
bun "$source_dir/compare.ts" graph.dot
mutate Requests KeepDraft DraftSafe
mutate Requests KeepQuestion QuestionSafe

check Drafts Drafts pass
mutate Drafts EvictFirst Retained
mutate Drafts ForgetRollback Retained
mutate Drafts ClipText CompleteText

check Claims Claims pass
sed 's/Managed = FALSE/Managed = TRUE/' Claims.cfg > Members.cfg
check Claims Members pass
mutate Claims DropReplay Ownership
mutate Claims CutAll OnlyTarget
mutate Claims AllowStale Confirmed

check Revisions Revisions pass
mutate Revisions AckEarly Durable
mutate Revisions RetryExpired NoReturn
mutate Revisions IgnoreRoom Settled

if [ "${DEEP:-0}" = 1 ]; then
  for config in Claims Members; do
    sed 's/Ids = {1, 2}/Ids = {1, 2, 3}/' "$config.cfg" > "$config-more.cfg"
    check Claims "$config-more" pass
  done
  sed 's/Limit = 2/Limit = 3/;s/Count = 6/Count = 8/' Drafts.cfg > MoreDrafts.cfg
  check Drafts MoreDrafts pass
  for window in 1 3; do
    sed "s/Window = 2/Window = $window/" Revisions.cfg > "Window$window.cfg"
    check Revisions "Window$window" pass
  done
fi
