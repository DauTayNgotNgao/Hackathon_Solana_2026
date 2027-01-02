#!/usr/bin/env bash
# Chạy local validator cho E2E diễn tập (trong WSL/Linux). Không gửi gì lên devnet/mainnet.
#   DRILL_FIXTURES=~/drill-fixtures bash e2e/start-validator.sh
# Tài khoản Vector demo KHÔNG được bơm sẵn: E2E tạo nó bằng giao dịch v1 qua nút của trang, như trên devnet.
# DRILL_FIXTURES chứa authority_guard.so (build --features devnet), vector.so, falcon512.so (xem README).
set -euo pipefail
fixtures="${DRILL_FIXTURES:?đặt DRILL_FIXTURES}"
ledger="${E2E_LEDGER:-$HOME/.cache/qe-e2e-ledger}"
guard=(--bpf-program AphJc8Kn29j1G2z3JihC2cNAnza7hbHiCnc4DUKfJJwf "$fixtures/authority_guard.so")
# GUARD_UPGRADE_AUTHORITY=<địa chỉ>: nạp Guard kèm upgrade authority, để thử chuyển quyền nâng cấp của chính Guard.
if [[ -n "${GUARD_UPGRADE_AUTHORITY:-}" ]]; then
  guard=(--upgradeable-program AphJc8Kn29j1G2z3JihC2cNAnza7hbHiCnc4DUKfJJwf "$fixtures/authority_guard.so" "$GUARD_UPGRADE_AUTHORITY")
fi
exec solana-test-validator --reset --quiet --ledger "$ledger" \
  "${guard[@]}" \
  --bpf-program vector6ET6FCE7SuVSX4sySruk7LmVKbgrHKfGZMeny "$fixtures/vector.so" \
  --bpf-program Fa1con512JSkR6QYzxz7Sm3GVs6ETLwoSyexMSrMcHMb "$fixtures/falcon512.so" "$@"
