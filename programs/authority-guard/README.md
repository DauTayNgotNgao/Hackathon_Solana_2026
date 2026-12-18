# Authority Guard (Phần 3a)

Program on-chain giữ upgrade/mint authority thay dự án. Lệnh của operator (khoá Ed25519) phải chờ time lock;
guardian dùng Falcon-512 qua Blueshift Vector có thể huỷ lệnh hoặc bật lockdown; đủ toàn bộ guardian thì đi đường nhanh.

- **Chưa audit. Không dùng trên mainnet.**
- Spec: `specs/authority-guard/spec.md`, `plan.md`, `tasks.md`. Layout byte cho Watcher và Console: `docs/data-contract.md` mục 3.
- Quy tắc cho AI: `programs/authority-guard/CLAUDE.md`.

## Trạng thái

Đợt 1 và Đợt 2 xong: `init_guard`, `adopt_program`, `adopt_mint`, `propose`, `approve`, `cancel`, `lockdown`,
`execute` (kể cả đường nhanh), và mọi hành động: `Noop`, `UpgradeProgram`, `SetProgramAuthority`,
`SetTokenAuthority` (SPL Token, Token-2022, gồm permanent delegate), `UpdateConfig`, `Unlock`.
Còn Đợt 3 (guardian Falcon qua Vector) và Đợt 4 (client TypeScript dùng chung với Console).

Account cho CPI truyền qua `remaining_accounts` của `execute`, ví dụ `UpgradeProgram` cần program, programdata,
buffer, spill, sysvar rent, sysvar clock và loader v3. `propose` một `UpgradeProgram` cần truyền buffer, và buffer
phải có authority là Authority PDA (xem `specs/authority-guard/plan.md` mục 3).

## Build và test (WSL Ubuntu)

Cần `build-essential`, Rust (rustup), Solana CLI (Agave) và Anchor 0.32.3.

```bash
cd <repo>
anchor build                                                   # target/deploy/authority_guard.so, target/idl/authority_guard.json
cargo test --manifest-path tests/authority-guard/Cargo.toml    # LiteSVM, không cần mạng, 0 credit
```

- `anchor build` lần đầu tự tạo `target/deploy/authority_guard-keypair.json` nếu chưa có. Keypair không commit.
  Program ID trong `declare_id!` và `Anchor.toml` phải khớp keypair dùng khi deploy (`anchor keys sync`).
- Bộ build SBF dùng Cargo 1.84, nên `Cargo.lock` ở gốc repo được tạo với `rust-version = "1.84"` để chọn bản
  thư viện tương thích. Nếu `anchor build` báo `feature edition2024 is required`, tạo lại lockfile:
  tạm đặt `resolver = "3"` ở `Cargo.toml` gốc, chạy `cargo generate-lockfile`, rồi đổi lại `resolver = "2"`.
- Feature `devnet` cho phép `operator_delay` tối thiểu 60 giây để demo (chưa thử build với feature này).
