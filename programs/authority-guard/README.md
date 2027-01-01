# Authority Guard (Phần 3a)

Program on-chain giữ upgrade/mint authority thay dự án. Lệnh của operator (khoá Ed25519) phải chờ time lock;
guardian dùng Falcon-512 qua Blueshift Vector có thể huỷ lệnh hoặc bật lockdown; đủ toàn bộ guardian thì đi đường nhanh,
riêng nâng cấp program đặt được ngưỡng thấp hơn (`fast_track_threshold`).

- **Chưa audit. Không dùng trên mainnet.**
- Spec: `specs/authority-guard/spec.md`, `plan.md`, `tasks.md`. Layout byte cho Watcher và Console: `docs/data-contract.md` mục 3.
- Quy tắc cho AI: `programs/authority-guard/CLAUDE.md`.

## Trạng thái

Đợt 1 và Đợt 2 xong: `init_guard`, `adopt_program`, `adopt_mint`, `propose`, `approve`, `cancel`, `lockdown`,
`execute` (kể cả đường nhanh), và mọi hành động: `Noop`, `UpgradeProgram`, `SetProgramAuthority`,
`SetTokenAuthority` (SPL Token, Token-2022, gồm permanent delegate và từ 28/12/2026 mọi quyền extension có
`SetAuthority`: đóng mint, phí, transfer hook, pause…), `UpdateConfig`, `Unlock` (bắt buộc kèm operator mới).
Luật huỷ (28/12/2026, AC14): guardian huỷ được mọi đề xuất của operator, nhưng chỉ huỷ được đề xuất guardian do chính
mình tạo, để một khoá guardian bị lộ không chặn được việc bỏ nó ra. Xem `specs/authority-guard/security-review.md`.

Đợt 3 xong: guardian là tài khoản Vector Falcon-512 thật, `lockdown`, `cancel`, `approve`, `propose` qua
`Passthrough` (test `tests/authority-guard-falcon/`). Program không phải sửa gì: guardian chỉ là một Pubkey.
Đợt 4: IDL và client TypeScript xong (`idl/`, `client/`), khoá Falcon cho demo (T3.1) xong, đã deploy devnet (T4.3).

## Devnet

Bản hiện tại nâng cấp ngày 01/01/2027, có `fast_track_threshold`. Bản đầu deploy ngày 28/12/2026 (slot 538092216, SHA-256 `d8340040…`).

| | |
|---|---|
| Program ID | `AphJc8Kn29j1G2z3JihC2cNAnza7hbHiCnc4DUKfJJwf` |
| ProgramData | `9Ys64LamQXKgNGUAViqRx8yD1qzG72e1EEjCkepQGyJQ` |
| Upgrade authority | `3dXBR9b1Xdaq7SDMf9fEk9JX7BJUbLeJDmjUxAYCuAY2` (ví deployer devnet của nhóm) |
| Slot | 539382473 |
| Giao dịch | `51jdESBjKrFNA5M7hoPWBuceci4nArp5HoV6fpjY2J75ehRezecjhnD8JC6kkaBr43DHPmkC3Jc7RQEEw3wzgb6q` |
| Bản build | `--features devnet` (operator_delay tối thiểu 60 giây), code program của commit `c8921ef`, SHA-256 `9b41fbd8d85e6b059179e16b2cf35e817b193bf6b01ab4873960f2fdadcd8c27` |

- Đã tải program từ chain về so SHA-256: khớp bản đã chạy test LiteSVM, Falcon và diễn tập.
- Upgrade authority là một ví đơn. Theo spec (G3), nên chuyển sang multisig của nhóm; lâu dài khoá bất biến sau audit.
- Nâng cấp: `cargo build-sbf --features devnet`, rồi `solana program deploy <so> --program-id target/deploy/authority_guard-keypair.json -k <ví upgrade authority> -u devnet`.
- Kiểm tra: `solana program show AphJc8Kn29j1G2z3JihC2cNAnza7hbHiCnc4DUKfJJwf -u devnet`.
- **Guard tạo trước 01/01/2027 không dùng được nữa:** account cũ dài 273 byte, bản này cần 274. Tạo Guard mới để thử.
- Đã diễn tập trọn vòng lộ khoá, lockdown và phục hồi trên devnet, có link giao dịch: `specs/authority-guard/recovery.md`.

Account cho CPI truyền qua `remaining_accounts` của `execute`, ví dụ `UpgradeProgram` cần program, programdata,
buffer, spill, sysvar rent, sysvar clock và loader v3. `propose` một `UpgradeProgram` cần truyền buffer, và buffer
phải có authority là Authority PDA (xem `specs/authority-guard/plan.md` mục 3).

## Client TypeScript (`client/`)

Dùng chung cho Migration Console và Guard Watcher. Code trong `client/src/generated/` do Codama sinh từ
`idl/authority_guard.json`, đừng sửa tay. `client/src/index.ts` thêm:

- `findProposalPda`, `findProgramDataAddress` (PDA Guard và Authority có sẵn trong code sinh ra).
- `proposeRemainingAccounts(action)`, `executeRemainingAccounts(action, extras)`, `withRemainingAccounts(ix, metas)`.
- `GUARD_OFFSETS`, `PROPOSAL_OFFSETS`, `GUARD_SIZE`, `PROPOSAL_SIZE` cho `getProgramAccountsV2` + `dataSlice`.
- `isGuardian`, `isStale`, `approvalCount`, `proposalState` để hiển thị trạng thái đề xuất.

Không hàm nào nhận hay lưu khoá riêng; signer do ví hoặc Vector cung cấp.

```bash
# sau khi anchor build đổi IDL:
cp target/idl/authority_guard.json programs/authority-guard/idl/
cd programs/authority-guard/client && npm install && npm run generate
npm run typecheck && npm test        # LiteSVM npm chỉ có bản Linux/macOS: chạy trong WSL
```

## Build và test (WSL Ubuntu)

Cần `build-essential`, Rust (rustup), Solana CLI (Agave) và Anchor 0.32.3.

```bash
cd <repo>
anchor build                                                   # target/deploy/authority_guard.so, target/idl/authority_guard.json
cargo test --manifest-path tests/authority-guard/Cargo.toml    # LiteSVM, không cần mạng, 0 credit

# Guardian Falcon-512 thật qua Vector (Mollusk). Lần đầu tải và build verifier vào target/vendor:
tests/authority-guard-falcon/build-fixtures.sh
cargo test --release --manifest-path tests/authority-guard-falcon/Cargo.toml -- --nocapture   # in CU và cỡ giao dịch
```

- Dùng Vector 2.0 (`vector6ET6FCE7SuVSX4sySruk7LmVKbgrHKfGZMeny`, có trên devnet và mainnet từ 28/12/2026) và
  verifier Falcon-512 0.1.0-rc.2 (`Fa1con512…`, chưa audit). Mỗi chữ ký Vector 2.0 có hạn (`valid_until`).
- Lệnh của guardian qua Vector tốn khoảng 170K–190K CU và 1.069–1.202 byte (giao dịch legacy). `propose` của
  guardian chỉ dư 30 byte: thêm lệnh priority fee thì phải dùng address lookup table.
  Bảng đầy đủ, so với guardian Ed25519: `specs/authority-guard/cost-report.md` (test `--test cost`).

- `anchor build` lần đầu tự tạo `target/deploy/authority_guard-keypair.json` nếu chưa có. Keypair không commit.
  Program ID trong `declare_id!` và `Anchor.toml` phải khớp keypair dùng khi deploy (`anchor keys sync`).
- Bộ build SBF dùng Cargo 1.84, nên `Cargo.lock` ở gốc repo được tạo với `rust-version = "1.84"` để chọn bản
  thư viện tương thích. Nếu `anchor build` báo `feature edition2024 is required`, tạo lại lockfile:
  tạm đặt `resolver = "3"` ở `Cargo.toml` gốc, chạy `cargo generate-lockfile`, rồi đổi lại `resolver = "2"`.
- Feature `devnet` cho phép `operator_delay` tối thiểu 60 giây để demo (bản đang chạy trên devnet).

## Sinh khoá guardian Falcon (T3.1)

Chạy trên máy của guardian (Linux/WSL, cần Rust):

```bash
cd programs/authority-guard/tools/falcon-keygen
cargo run --release -- new guardian-1    # khoá riêng: local/secrets/falcon/guardian-1.key (không commit)
cargo run --release -- show guardian-1   # in lại phần công khai và địa chỉ Vector
```

Dùng **địa chỉ Vector** in ra làm guardian khi tạo Guard. Tài khoản Vector phải được tạo (`Initialize`, giao dịch V1)
trước khi guardian ký được. Ký lockdown, Unlock, approve, cancel bằng `tools/falcon-guardian` (xem README ở đó). Mất file khoá riêng là mất quyền guardian đó: hãy sao lưu an toàn.
