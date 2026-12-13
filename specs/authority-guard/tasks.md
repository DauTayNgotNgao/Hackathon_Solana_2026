# Authority Guard: danh sách việc (tasks)

Mỗi việc: viết code kèm test, chạy test, báo lại đã đổi gì, đã chạy lệnh gì, kết quả.
Không deploy và không push (theo `CLAUDE.md`).

## Đợt 0: kiểm chứng kỹ thuật (làm trước, vì có thể làm đổi thiết kế)

- [ ] T0.1 Clone `blueshift-gg/vector` và `blueshift-gg/vector-falcon512`, build `.so`
      (`cargo build-sbf --arch v3`), chạy test của họ. Ghi lại commit đã dùng.
- [ ] T0.2 Viết program thử nhỏ: Vector Falcon `Passthrough` gọi vào một lệnh đếm. Đo CU và kích thước giao dịch.
- [ ] T0.3 Thử CPI `Upgrade` và `SetAuthorityChecked` của loader v3 với PDA làm authority, trên LiteSVM.
- [ ] T0.4 Thử chuỗi sâu nhất: Vector → Guard → loader `Upgrade`. Xác nhận không vượt độ sâu CPI.
- [ ] T0.5 Kiểm tra `AuthorityType::PermanentDelegate` của Token-2022 (trả lời câu hỏi mở số 2).

## Đợt 1: khung program

- [ ] T1.1 `Anchor.toml`, `programs/authority-guard`, account `Guard` và `Proposal`, lỗi.
- [ ] T1.2 `init_guard` và kiểm tra tham số. Test cho các giới hạn ở spec mục 5.4.
- [ ] T1.3 `propose`, `approve`, `cancel`, `execute` với một hành động giả (`Noop`). Test AC1, AC2, AC9, AC10.
- [ ] T1.4 `lockdown`, `mode_epoch`. Test AC3, AC4.
- [ ] T1.5 Đường nhanh trong `execute`, trường `fast_track` và `executed_at`. Test AC12, AC13.

## Đợt 2: hành động thật

- [ ] T2.1 `adopt_program`. Test AC5, AC6.
- [ ] T2.2 `UpgradeProgram`. Test AC7.
- [ ] T2.3 `SetProgramAuthority`.
- [ ] T2.4 `adopt_mint` và `SetTokenAuthority` cho SPL Token và Token-2022.
- [ ] T2.5 `UpdateConfig` và `unlock`. Test AC11.

## Đợt 3: guardian Falcon thật

- [ ] T3.1 `tools/falcon-keygen`: sinh khoá Falcon-512, lưu khoá riêng trong `local/secrets/` (không commit).
- [ ] T3.2 Script TypeScript tạo tài khoản Vector Falcon và gửi `lockdown` qua `Passthrough`. Test AC8 trên LiteSVM.
- [ ] T3.3 Kịch bản demo đầy đủ trên LiteSVM: operator bị "lộ khoá" → đề xuất chuyển quyền → guardian Falcon lockdown → đề xuất của kẻ tấn công thất bại.

## Đợt 4: hoàn thiện

- [ ] T4.1 IDL và client TypeScript dùng chung với Migration Console.
- [ ] T4.2 README cho program: cách build, test, giới hạn, cảnh báo chưa audit.
- [ ] T4.3 Đội deploy lên devnet (người làm, không phải AI) và ghi program ID.
