# Authority Guard (Phần 3a)

Program on-chain giữ upgrade/mint authority thay dự án. Lệnh của operator (khoá Ed25519) phải chờ time lock;
guardian dùng Falcon-512 qua Blueshift Vector có thể huỷ lệnh hoặc bật lockdown; đủ toàn bộ guardian thì đi đường nhanh.

- **Chưa audit. Không dùng trên mainnet.**
- Spec: `specs/authority-guard/spec.md`, `plan.md`, `tasks.md`. Layout byte cho Watcher và Console: `docs/data-contract.md` mục 3.
- Quy tắc cho AI: `programs/authority-guard/CLAUDE.md`.

## Trạng thái

Đợt 1 xong: `init_guard`, `propose`, `approve`, `cancel`, `lockdown`, `execute`, đường nhanh, và hai hành động
`Noop`, `UpdateConfig`, `Unlock`. Các hành động `UpgradeProgram`, `SetProgramAuthority`, `SetTokenAuthority`
(cần CPI) thuộc Đợt 2: hiện `propose` từ chối chúng bằng `ActionNotSupported`.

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
