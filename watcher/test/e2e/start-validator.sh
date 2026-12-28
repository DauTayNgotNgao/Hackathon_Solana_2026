#!/usr/bin/env bash
# Local validator for test/guard-live.e2e.test.ts. Runs in WSL/Linux; no devnet, no credit.
# $1: authority_guard.so built with `anchor build -- --features devnet` (60 s minimum operator delay).
set -euo pipefail
so="${1:?path to authority_guard.so (devnet build)}"
ledger="$(mktemp -d)"
export PATH="$HOME/.local/share/solana/install/active_release/bin:$PATH"
exec solana-test-validator --reset --quiet --ledger "$ledger" \
  --bpf-program AphJc8Kn29j1G2z3JihC2cNAnza7hbHiCnc4DUKfJJwf "$so" \
  `# E11/E12 (AC22): một program có upgrade authority là Authority PDA của Guard thử SysvarRent…, một program ở khoá lạ.` \
  --upgradeable-program 52Mx1QZL7qy8gDxRLbkwvJYv9LhKu8XGWJYqBw9iq47i "$so" 4euYu9EUKzZ7JdZ6okeG75S5DesveLiCBkYJWAtmeZ1r \
  --upgradeable-program Go9mLhRw1mjq3fyp7mvT1amTBaH1bNbZWfVeF3CcX9a1 "$so" 4aEaZKNvV9w89T2TnjqH4n4mcwiuDySQuRUf8axJBX8P
