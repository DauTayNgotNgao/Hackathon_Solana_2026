#!/usr/bin/env bash
# Local validator for test/guard-live.e2e.test.ts. Runs in WSL/Linux; no devnet, no credit.
# $1: authority_guard.so built with `anchor build -- --features devnet` (60 s minimum operator delay).
set -euo pipefail
so="${1:?path to authority_guard.so (devnet build)}"
ledger="$(mktemp -d)"
export PATH="$HOME/.local/share/solana/install/active_release/bin:$PATH"
exec solana-test-validator --reset --quiet --ledger "$ledger" \
  --bpf-program AphJc8Kn29j1G2z3JihC2cNAnza7hbHiCnc4DUKfJJwf "$so"
