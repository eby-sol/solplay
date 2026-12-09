#!/usr/bin/env bash
# Build SolPlay for devnet.
#
# Devnet only accepts sBPF v3 programs for new deploys (SIMD-0500).
# Anchor 0.32.3 passes --arch v3 itself but defaults to platform-tools v1.51.1,
# which predates full v3 support (v1.53+), so we pick the tools version here.
# The program and IDL are built separately, then the ELF format is checked.
#
# Needs: Solana/Agave CLI 4.3+ and Anchor CLI 0.32.3.
# Override the tools version with: TOOLS_VERSION=v1.58 ./scripts/build.sh
set -euo pipefail
cd "$(dirname "$0")/.."

TOOLS_VERSION="${TOOLS_VERSION:-v1.57}"
echo "==> Building program (sBPF v3, platform-tools $TOOLS_VERSION)"
anchor build --no-idl --arch v3 --tools-version "$TOOLS_VERSION"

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
