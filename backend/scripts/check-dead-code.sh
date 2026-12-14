#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."
unused=$(go run golang.org/x/tools/cmd/deadcode@v0.49.0 -test ./...)
if [[ -n "$unused" ]]; then
  printf '%s\n' "$unused"
  exit 1
fi
