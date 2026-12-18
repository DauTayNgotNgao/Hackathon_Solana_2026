# Authority Guard: danh sách việc (tasks)

Mỗi việc: viết code kèm test, chạy test, báo lại đã đổi gì, đã chạy lệnh gì, kết quả.
Không deploy và không push (theo `CLAUDE.md`).

## Đợt 0: kiểm chứng kỹ thuật (làm trước, vì có thể làm đổi thiết kế)

- [ ] T0.1 Clone `blueshift-gg/vector` và `blueshift-gg/vector-falcon512`, build `.so`
      (`cargo build-sbf --arch v3`), chạy test của họ. Ghi lại commit đã dùng.
- [ ] T0.2 Viết program thử nhỏ: Vector Falcon `Passthrough` gọi vào một lệnh đếm. Đo CU và kích thước giao dịch.
- [x] T0.3 Thử CPI `Upgrade` và `SetAuthorityChecked` của loader v3 với PDA làm authority, trên LiteSVM.
- [ ] T0.4 Thử chuỗi sâu nhất: Vector → Guard → loader `Upgrade`. Xác nhận không vượt độ sâu CPI.
- [x] T0.5 Kiểm tra `AuthorityType::PermanentDelegate` của Token-2022 (trả lời câu hỏi mở số 2).

## Đợt 1: khung program

- [x] T1.1 `Anchor.toml`, `programs/authority-guard`, account `Guard` và `Proposal`, lỗi.
- [x] T1.2 `init_guard` và kiểm tra tham số. Test cho các giới hạn ở spec mục 5.4.
- [x] T1.3 `propose`, `approve`, `cancel`, `execute` với một hành động giả (`Noop`). Test AC1, AC2, AC9, AC10.
- [x] T1.4 `lockdown`, `mode_epoch`. Test AC3, AC4.
- [x] T1.5 Đường nhanh trong `execute`, trường `fast_track` và `executed_at`. Test AC12, AC13.

Kết quả Đợt 1 (18/12/2026, nhánh `feat/guard-anchor-skeleton`): Anchor 0.32.3, Solana CLI 4.4.2, Rust 1.100 trong WSL Ubuntu.
`anchor build` tạo `target/deploy/authority_guard.so` (263 KB) và `target/idl/authority_guard.json`.
`cargo test --manifest-path tests/authority-guard/Cargo.toml`: 23/23 đạt trên LiteSVM (AC1–AC4, AC9–AC13, giới hạn tham số,
layout byte). Thử làm hỏng điều kiện đường nhanh (`guardian_count >= 1`) thì `ac13_fast_track_refused_with_single_guardian` báo lỗi.
T0.1, T0.2, T0.4 (Vector và Falcon) làm cùng Đợt 3.

## Đợt 2: hành động thật

- [x] T2.1 `adopt_program`. Test AC5, AC6.
- [x] T2.2 `UpgradeProgram`. Test AC7.
- [x] T2.3 `SetProgramAuthority`.
- [x] T2.4 `adopt_mint` và `SetTokenAuthority` cho SPL Token và Token-2022.
- [x] T2.5 `UpdateConfig` và `unlock`. Test AC11. (`unlock` là hành động `Unlock` qua proposal của guardian, không phải lệnh riêng.)

Kết quả Đợt 2 (18/12/2026): 34/34 test đạt (22 Đợt 1, 12 Đợt 2 trong `tests/actions.rs`).
- T0.3: loader v3 nhận `SetAuthorityChecked`, `SetAuthority` và `Upgrade` qua CPI với Authority PDA ký bằng seeds.
- AC7: program đích chạy ELF của SPL Memo, nâng cấp qua Guard sang ELF của SPL Token. Sau nâng cấp, cùng lệnh "hello"
  trả `Error: Invalid instruction` của SPL Token: code mới đang chạy. Buffer bị đóng, lamports về spill.
- T0.5: Token-2022 cho đổi `PermanentDelegate` (AuthorityType 8, extension TLV 12) bằng `SetAuthority`, cả lúc adopt
  lẫn qua đề xuất. Trả lời câu hỏi mở số 2 của spec: làm được về kỹ thuật.
- Bỏ kiểm tra "buffer đóng băng" trong `propose` thì `upgrade_buffer_must_be_frozen_when_proposed` báo lỗi.
- Chưa đo compute unit; chưa chạy trên local validator (chỉ LiteSVM).

## Đợt 3: guardian Falcon thật

- [ ] T3.1 `tools/falcon-keygen`: sinh khoá Falcon-512, lưu khoá riêng trong `local/secrets/` (không commit).
- [ ] T3.2 Script TypeScript tạo tài khoản Vector Falcon và gửi `lockdown` qua `Passthrough`. Test AC8 trên LiteSVM.
- [ ] T3.3 Kịch bản demo đầy đủ trên LiteSVM: operator bị "lộ khoá" → đề xuất chuyển quyền → guardian Falcon lockdown → đề xuất của kẻ tấn công thất bại.

## Đợt 4: hoàn thiện

- [ ] T4.1 IDL và client TypeScript dùng chung với Migration Console.
- [ ] T4.2 README cho program: cách build, test, giới hạn, cảnh báo chưa audit.
- [ ] T4.3 Đội deploy lên devnet (người làm, không phải AI) và ghi program ID.
