#!/usr/bin/env bash
# After `anchor build`, copy the generated IDL + types into the house service and the app.
set -euo pipefail
cd "$(dirname "$0")/.."
for dest in house/src/idl app/src/idl; do
  mkdir -p "$dest"
  cp target/idl/solplay.json "$dest/solplay.json"
  cp target/types/solplay.ts "$dest/solplay.ts"
done
echo "IDL copied to house/ and app/"
