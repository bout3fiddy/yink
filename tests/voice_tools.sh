#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

for tool in $(grep -lE '^#!.*uv run --script' tools/*.py); do
  uv run --no-project --with-requirements "$tool" python tests/voice_tools.py "$tool"
done
