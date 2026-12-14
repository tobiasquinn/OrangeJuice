#!/usr/bin/env bash
set -euo pipefail

cd -- "$(dirname -- "${BASH_SOURCE[0]}")"

case "${1:-}" in
  build)
    mkdir -p target
    bun build --compile --no-compile-autoload-dotenv \
      --target="${HN_SYNC_BUN_TARGET:-bun-linux-x64-baseline}" \
      --outfile=target/hn-sync src/main.ts
    ;;
  *)
    printf 'Usage: %s build\n' "$0" >&2
    exit 2
    ;;
esac
