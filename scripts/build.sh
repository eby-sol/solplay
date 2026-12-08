#!/usr/bin/env bash
# Build SolPlay for devnet.
#
# Devnet only accepts sBPF v3 programs for new deploys (SIMD-0500). Anchor 0.32
# still builds the old v0 format by default and its IDL step rejects --arch, so
# the program and the IDL are built separately, then the output is checked.
#
# Needs: Solana/Agave CLI 4.3+ (platform-tools 1.57) and Anchor CLI 0.32.3.
set -euo pipefail
cd "$(dirname "$0")/.."

echo "==> Building program (sBPF v3)"
anchor build --no-idl -- --arch v3

echo "==> Building IDL"
mkdir -p target/idl target/types
anchor idl build -o target/idl/solplay.json -t target/types/solplay.ts

# ELF64 e_flags sits at byte 48: 3 = sBPF v3, 0 = legacy v0.
flags=$(od -An -t u4 -j 48 -N 4 target/deploy/solplay.so | tr -d ' ')
if [ "$flags" != "3" ]; then
  echo "ERROR: target/deploy/solplay.so is sBPF v$flags, but devnet needs v3."
  echo "Update the Solana tools:  sh -c \"\$(curl -sSfL https://release.anza.xyz/v4.3.0/install)\""
  echo "then check:               cargo build-sbf --version   (platform-tools v1.57 or newer)"
  exit 1
fi
echo "==> OK: program is sBPF v3"

./scripts/copy-idl.sh
