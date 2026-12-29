#!/usr/bin/env bash
# E2E của CLI trên local validator (WSL/Linux). Không gửi gì lên devnet/mainnet.
#   DRILL_FIXTURES=<thư mục .so> CONSOLE_DIR=<web/console đã npm ci trên Linux> bash e2e.sh
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
console="${CONSOLE_DIR:-$here/../../../../web/console}"
export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-$here/target}"
cargo build -q --release --manifest-path "$here/Cargo.toml"
cargo build -q --release --manifest-path "$here/../falcon-keygen/Cargo.toml"
if curl -s -m 2 http://127.0.0.1:8899/health >/dev/null; then echo "cổng 8899 đang có validator khác" >&2; exit 1; fi
E2E_LEDGER="$(mktemp -d)" bash "$here/../../../../web/console/e2e/start-validator.sh" >/dev/null 2>&1 &
validator=$!
trap 'kill $validator 2>/dev/null || true' EXIT
for _ in $(seq 60); do curl -s -m 2 http://127.0.0.1:8899/health | grep -q ok && break; sleep 0.5; done
cd "$console"
FALCON_BIN="$CARGO_TARGET_DIR/release" npx vitest run test/falcon-guardian.e2e.test.ts
