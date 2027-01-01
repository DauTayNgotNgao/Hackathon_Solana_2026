# Authority Guard: danh sách việc (tasks)

Mỗi việc: viết code kèm test, chạy test, báo lại đã đổi gì, đã chạy lệnh gì, kết quả.
Không deploy và không push (theo `CLAUDE.md`).

## Đợt 0: kiểm chứng kỹ thuật (làm trước, vì có thể làm đổi thiết kế)

- [x] T0.1 Clone `blueshift-gg/vector` và `blueshift-gg/vector-falcon512`, build `.so`
      (`cargo build-sbf --arch v3`), chạy test của họ. Ghi lại commit đã dùng.
- [x] T0.2 Viết program thử nhỏ: Vector Falcon `Passthrough` gọi vào một lệnh đếm. Đo CU và kích thước giao dịch.
- [x] T0.3 Thử CPI `Upgrade` và `SetAuthorityChecked` của loader v3 với PDA làm authority, trên LiteSVM.
- [x] T0.4 Thử chuỗi sâu nhất: Vector → Guard → loader `Upgrade`. Xác nhận không vượt độ sâu CPI.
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

- [x] T3.1 (dời sang Đợt 4, làm cùng demo) `tools/falcon-keygen`: sinh khoá Falcon-512, lưu khoá riêng trong `local/secrets/` (không commit).
  Kết quả 19/12/2026: `programs/authority-guard/tools/falcon-keygen` (Rust, pqcrypto như test Falcon). Khoá riêng vào
  `LOCAL_DIR/secrets/falcon/<tên>.key` (quyền 600), phần công khai và địa chỉ Vector vào `LOCAL_DIR/keys/<tên>.pub.json`;
  không in khoá riêng, không ghi đè. 5/5 test (thư mục tạm). Người dùng tự chạy; AI không đọc `local/secrets/`.
- [x] T3.2 Script TypeScript tạo tài khoản Vector Falcon và gửi `lockdown` qua `Passthrough`. Test AC8 trên LiteSVM.
- [x] T3.4 `tools/falcon-guardian`: CLI ký cho guardian Falcon thật (lockdown, Unlock, approve, cancel, status).
  Kết quả 29/12/2026: 9/9 test (so mã lệnh và bố cục với IDL; đảo 4 luật kiểm thì test đỏ cả 4); E2E 1/1 trên local
  validator với 2 khoá Falcon thật; đọc đúng Guard diễn tập trên devnet; từ chối mainnet.
  Cùng ngày: diễn tập trọn vòng trên devnet với 2 guardian Falcon, threshold 2 (Guard `3keTZ7Bh…`, link ở `recovery.md`).
- [x] T3.5 Case study trên Surfpool fork mainnet với bản production: `web/console/test/case-study.fork.test.ts` nhận một program
  bất kỳ (ví đơn hoặc vault Squads v4 thật), chạy adopt → nâng cấp sau 24 giờ → vá khẩn cấp bằng đường nhanh → khoá lộ → lockdown → Unlock → trả quyền.
- [x] T3.3 Kịch bản demo đầy đủ trên LiteSVM: operator bị "lộ khoá" → đề xuất chuyển quyền → guardian Falcon lockdown → đề xuất của kẻ tấn công thất bại.

Kết quả Đợt 0 còn lại và Đợt 3 (18/12/2026): 7/7 test trong `tests/authority-guard-falcon/` đạt, chạy trên Mollusk
với Vector (commit `72b1f6e`) và verifier Falcon-512 (commit `e1fed62`, build bằng `build-fixtures.sh`). Chữ ký Falcon
được verifier kiểm thật; khoá sinh trong test bằng `pqcrypto-falcon`, không ghi ra đĩa.
- T0.1: verifier Falcon-512 build được với `cargo build-sbf --arch v3`, test của họ đạt 19/19. `vector.so` build lại
  từ commit `72b1f6e` trùng từng byte với bản trong crate `vector-testing`.
- T0.2: đo trực tiếp với Guard thay vì program đếm. Giao dịch legacy, không lookup table:

  | Lệnh của guardian qua Vector | CU | Cỡ giao dịch |
  |---|---|---|
  | `lockdown` | ~169K | 1.069 byte |
  | `approve`, `cancel` | ~170K–180K | 1.102 byte |
  | `propose` (Vector → Guard → System) | ~179K–189K | 1.202 byte |

  Giao dịch có 3 lệnh không phải builtin nên hạn mức CU mặc định là 600K, không cần lệnh compute budget.
  **Rủi ro:** `propose` chỉ còn dư 30 byte so với 1.232. Thêm lệnh priority fee (khoảng 44 byte) là vượt; khi đó
  phải dùng giao dịch v0 với address lookup table. Vector SDK đã hỗ trợ giao dịch V1 (4.096 byte) nhưng mainnet chưa bật.
- T0.4: `execute` không cần chữ ký, nên không bao giờ phải đi qua Vector. Chuỗi sâu nhất qua Vector là
  Vector → Guard → System (`propose`), đã chạy được. `execute` → loader đã thử ở Đợt 2 và ở T3.3.
- T3.2: viết bằng Rust thay vì TypeScript (xem plan.md mục 5); client TypeScript làm ở Đợt 4.
- T3.3: `t3_3_falcon_guardians_rescue_program_from_compromised_operator`.
- Cập nhật 28/12/2026: chuyển sang Vector 2.0 (`vector6ET…`; crate `vector-signer`/`vector-testing` 0.2.0-rc.2,
  `vector-falcon512` 0.1.0-rc.2 từ crates.io). `vector.so` trong `vector-testing` và verifier build từ tag
  `v0.1.0-rc.2` trùng từng byte với bản dump từ devnet và mainnet. Đổi trong test: thêm `valid_until` (slot + 300) và
  fee payer phải nằm trên curve (SDK 2.0 từ chối payer ngoài curve). 7/7 đạt, chạy 3 lần; CU và cỡ giao dịch như cũ.

## Đợt 4: hoàn thiện

- [x] T4.1 IDL và client TypeScript dùng chung với Migration Console.
- [x] T4.2 README cho program: cách build, test, giới hạn, cảnh báo chưa audit.
Kết quả T4.1 (18/12/2026): IDL commit ở `programs/authority-guard/idl/`. Client `programs/authority-guard/client/`
sinh bằng Codama (`npm run generate`), thêm PDA của Proposal, account phụ cho `propose`/`execute`, offset cho Watcher,
`proposalState`. 5/5 test Vitest đạt trên LiteSVM npm (chạy trong WSL vì LiteSVM npm không có bản Windows).
Đổi offset `mode` thành 257 thì test layout báo lỗi.

- [x] T4.3 Deploy lên devnet ngày 28/12/2026 (Hưng yêu cầu AI chạy): program ID `AphJc8Kn29j1G2z3JihC2cNAnza7hbHiCnc4DUKfJJwf`, slot 538092216, upgrade authority là ví deployer `3dXBR9b1…`. Chi tiết trong README mục Devnet.

## Đợt 5: bảo mật

- [x] T5.1 Tự soát theo Security Checklist của skill `solana-dev`. Kết quả 28/12/2026: `security-review.md`.
- [x] T5.2 Sửa G1 (một guardian phủ quyết được threshold). Kết quả 28/12/2026: guardian chỉ huỷ được đề xuất của
  operator và đề xuất guardian do chính mình tạo (spec mục 4, 7, AC14). LiteSVM 37/37 (thêm 3 test `ac14_*`; trả
  luật cũ thì 2 test báo lỗi); Falcon 7/7; diễn tập Console với bản build devnet 4/4.
- [x] T5.3 G4: Console cảnh báo cấu hình yếu, phải xác nhận mới tạo (28/12/2026). G2: Console chưa có trang Unlock;
  khi làm trang đó phải bắt nhập operator mới. Bắt G2 ở program: chờ chốt.
- [x] T5.4 Gia cố G5 (28/12/2026). LiteSVM 38/38 (thêm `g5_*`; trả code cũ thì test báo lỗi); Falcon 7/7; client TS 5/5;
  diễn tập Console với bản build devnet 4/4.
- [x] T5.6 G7: Console cảnh báo quyền Token-2022 nằm ngoài Guard; G8: kiểm tên trường khoá riêng chặt hơn (28/12/2026).
  Console 72/72, typecheck sạch.
- [x] T5.7 G7: Guard giữ thêm 12 quyền extension Token-2022 (28/12/2026, AC16). `docs/data-contract.md` cập nhật;
  bộ giải mã Watcher cập nhật trên nhánh `feat/watcher-guard-live`.
- [x] T5.8 G2 ở program: Unlock bắt buộc operator mới (28/12/2026, AC15, lỗi 6023).
  Test: LiteSVM 42/42; Falcon 7/7; client TS 5/5 (IDL và client sinh lại); Console 73/73; diễn tập devnet 4/4.
- [ ] T5.5 Review của người có kinh nghiệm, rồi audit trước mainnet.

## Đợt 6: ngưỡng riêng cho đường nhanh (`fast-track-threshold.md`)

- [x] T6.1 Program, test LiteSVM và Falcon, IDL, client TypeScript (AC17–22). Kết quả 30/12/2026: mục 9 của spec đó.
- [x] T6.2 CLI `falcon-guardian` báo khi phiếu sắp ký đủ để đề xuất chạy ngay; Console chọn ngưỡng và cảnh báo.
- [x] T6.3 Watcher (AC23, W4.6) và `docs/data-contract.md`, 30/12/2026.
- [x] T6.5 Guard giữ thêm PermissionedBurn, TokenMetadata, TokenGroup (AC16, 30/12/2026); bỏ `.unwrap()` ở phần đọc extension.
- [x] T6.6 `falcon-keygen` mã hoá file khoá bằng mật khẩu; `falcon-guardian` có `move-program`, `move-mint`, `execute` (30/12/2026).
- [ ] T6.4 Deploy lại devnet, tạo Guard mới, diễn tập lại (hỏi Hưng trước).
