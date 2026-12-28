#!/usr/bin/env bash
# Chạy local validator cho E2E diễn tập (trong WSL/Linux). Không gửi gì lên devnet/mainnet.
#   DRILL_FIXTURES=~/drill-fixtures bash e2e/start-validator.sh
# DRILL_FIXTURES chứa authority_guard.so (build --features devnet), vector.so, falcon512.so (xem README).
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
fixtures="${DRILL_FIXTURES:?đặt DRILL_FIXTURES}"
ledger="${E2E_LEDGER:-$HOME/.cache/qe-e2e-ledger}"
node "$here/demo-vector-account.mjs" "$fixtures/demo-vector.json"
exec solana-test-validator --reset --quiet --ledger "$ledger" \
  --bpf-program AphJc8Kn29j1G2z3JihC2cNAnza7hbHiCnc4DUKfJJwf "$fixtures/authority_guard.so" \
  --bpf-program vector6ET6FCE7SuVSX4sySruk7LmVKbgrHKfGZMeny "$fixtures/vector.so" \
  --bpf-program Fa1con512JSkR6QYzxz7Sm3GVs6ETLwoSyexMSrMcHMb "$fixtures/falcon512.so" \
  --account 4x98yVJe7uKg91LMKEM7DYmjcD5XzhGWg1V5YXpGuEbk "$fixtures/demo-vector.json"
