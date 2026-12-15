#!/bin/sh
# On demand. One entry point for the cross-language checks that do not belong on every push.
set -eu
cd "$(dirname "$0")/.."
: "${TLA_JAR:?Set TLA_JAR to an absolute path to tla2tools.jar}"
NATIVE_ONLY=1 sh formal/verify.sh
sh native/check.sh
sh native/build.sh
bun test tests/fixtures/rtc_trial.test.ts tests/latency.test.ts \
  src/server/png_scale.test.ts src/server/pictures.test.ts
bun tests/rtc_frames.ts
bun tests/fixtures/rtc_exchange.ts
bun native/png/check.ts
sh native/png/mutate.sh
sh native/png/probe.sh
