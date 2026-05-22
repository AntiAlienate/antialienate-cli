#!/usr/bin/env bash
# Build aa binaries for all supported platforms.
# Run from the cli/ directory.
set -euo pipefail
mkdir -p dist
TARGETS=(
  "x86_64-apple-darwin:aa-macos-x64"
  "aarch64-apple-darwin:aa-macos-arm64"
  "x86_64-unknown-linux-gnu:aa-linux-x64"
  "aarch64-unknown-linux-gnu:aa-linux-arm64"
  "x86_64-pc-windows-msvc:aa-windows-x64.exe"
)
for spec in "${TARGETS[@]}"; do
  target="${spec%%:*}"
  name="${spec##*:}"
  echo "→ $name"
  deno compile --target="$target" \
    --allow-net --allow-read --allow-write --allow-env \
    --output "dist/$name" src/main.ts
done
echo "Done. Binaries in dist/"