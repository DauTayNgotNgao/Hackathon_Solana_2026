# Hợp đồng dữ liệu giữa các phần

File này mô tả dữ liệu mà một phần tạo ra và phần khác đọc. Đổi định dạng thì sửa file này trong cùng PR.
Những dòng ghi "cần xác nhận" là mình đoán từ tên cột; người làm Scanner sửa lại cho đúng.

## 1. `local/data/risk_scores.csv` (Scanner tạo; MCP và Console đọc)

Mỗi dòng là một quyền trên một đối tượng (program hoặc mint).

| Cột | Ý nghĩa |
| --- | --- |
| `authority_type` | Loại quyền: `upgrade`, `mint`, `freeze`, `permanent_delegate`, quyền của stake pool… |
| `target` | Địa chỉ program, mint hoặc pool chịu quyền đó |
| `project` | Slug dự án (theo DefiLlama) |
| `confidence` | Mức tin cậy của nhãn dự án: `cao`, `cao_mo_hinh`, `vua`… |
| `key` | Khoá thực sự nắm quyền sau khi lần qua multisig, PDA (cần xác nhận) |
| `v` | Giá trị bị đe doạ (USD), là giới hạn trên |
| `pubkey` | Địa chỉ được ghi làm authority on-chain (cần xác nhận) |
| `key_type` | `wallet`, `squads_v3`, `squads_v4`, `spl_governance`, `pda_unknown`… |
| `owner_program` | Program sở hữu account của `pubkey` |
| `multisig` | Địa chỉ multisig, nếu có |
| `threshold`, `n_members` | Ngưỡng ký và số thành viên multisig |
| `time_lock_s` | Time lock tính bằng giây |
| `structure` | Mô tả cấu trúc khoá bằng lời |
| `k_pq`, `k_active`, `k_power` | Các hệ số trong công thức rủi ro |
| `risk` | Điểm rủi ro |
| `tier` | Hạng: `Đỏ`, `Vàng`, `Thấp` |

## 2. JSON cho Console và MCP (chưa có; Scanner sẽ tạo)

Theo `specs/migration-console/plan.md` mục 3:

- `snapshot.json`: slot, thời điểm, giá SOL, commit của lần chạy.
- `projects.json`: mỗi dự án gồm slug, tên, V, hạng và danh sách quyền.
- `authorities/<key>.json`: quyền theo từng khoá.

Cần chốt giữa người làm Scanner và người làm Console trước khi viết code.

## 3. Account của Authority Guard (Guard program tạo; Console và Watcher đọc)

Định nghĩa trong `specs/authority-guard/plan.md` mục 2. IDL do Anchor sinh ra là nguồn chuẩn; bản commit nằm ở `programs/authority-guard/idl/authority_guard.json`.
Client TypeScript (`@solana/kit`) sinh từ IDL: `programs/authority-guard/client/` (decoder Guard/Proposal, `GUARD_OFFSETS`, `PROPOSAL_OFFSETS`).
Đổi thứ tự hoặc kiểu trường là thay đổi phá vỡ: báo người làm Watcher và Console.
Test `tests/authority-guard` (Rust) và `programs/authority-guard/client` (TypeScript) kiểm các offset dưới đây, nên đổi layout mà quên sửa bảng thì test hỏng.

Program ID local: `AphJc8Kn29j1G2z3JihC2cNAnza7hbHiCnc4DUKfJJwf` (cũng là địa chỉ trên devnet).
Bản đang chạy trên devnet (deploy 28/12/2026) còn dùng layout cũ: Guard 273 byte, Proposal 332 byte, chưa có `fast_track_threshold`. Bảng dưới là layout của bản kế tiếp; hai bản không đọc được account của nhau.
Mọi số nguyên là little-endian. 8 byte đầu là discriminator Anchor: `sha256("account:Guard")[..8]` và `sha256("account:Proposal")[..8]`.

### Guard: 274 byte, seeds `["guard", creator, guard_id u64 LE]`

| Offset | Trường | Kiểu |
| ---: | --- | --- |
| 8 | `creator` | Pubkey |
| 40 | `guard_id` | u64 |
| 48 | `operator` | Pubkey |
| 80 | `guardians` | [Pubkey; 5], ô trống toàn số 0 |
| 240 | `guardian_count` | u8 |
| 241 | `guardian_threshold` | u8 |
| 242 | `operator_delay` | i64, giây |
| 250 | `guardian_delay` | i64, giây |
| 258 | `mode` | u8: 0 Normal, 1 Lockdown |
| 259 | `mode_epoch` | u32 |
| 263 | `proposal_count` | u64, cũng là index của đề xuất kế tiếp |
| 271 | `authority_bump` | u8 |
| 272 | `bump` | u8 |
| 273 | `fast_track_threshold` | u8: số phiếu để `UpgradeProgram` chạy ngay; 0 = mọi guardian |

`mode_epoch` tăng khi: bật lockdown, unlock, hoặc `UpdateConfig` đổi operator, guardian, threshold hay `fast_track_threshold`.
Đổi riêng delay thì không tăng. Đề xuất có `mode_epoch` khác Guard thì không bao giờ thực thi được nữa.

Authority PDA: seeds `["authority", guard]`, không có account. Đây là địa chỉ được ghi làm upgrade/mint authority.

### Proposal: 334 byte, seeds `["proposal", guard, index u64 LE]`

| Offset | Trường | Kiểu |
| ---: | --- | --- |
| 8 | `guard` | Pubkey |
| 40 | `index` | u64 |
| 48 | `proposer` | Pubkey |
| 80 | `by_guardian` | bool |
| 81 | `mode_epoch` | u32 |
| 85 | `created_at` | i64, Unix giây |
| 93 | `eta` | i64, Unix giây |
| 101 | `approvals` | u8, bitmap theo vị trí trong `Guard.guardians` |
| 102 | `status` | u8: 0 Pending, 1 Executed, 2 Cancelled |
| 103 | `fast_track` | bool, true khi thực thi trước `eta` nhờ đủ phiếu đường nhanh (không nhất thiết mọi guardian) |
| 104 | `executed_at` | i64, 0 nếu chưa thực thi |
| 112 | `bump` | u8 |
| 113 | `action` | Borsh enum, phần còn lại là số 0 |

Tag của `action` (byte 113): 0 `Noop`, 1 `UpgradeProgram`, 2 `SetProgramAuthority`, 3 `SetTokenAuthority`,
4 `UpdateConfig`, 5 `Unlock`. Chi tiết trường của từng biến thể xem IDL.
`UpdateConfig` có trường cuối `fast_track_threshold: Option<u8>` (thêm 30/12/2026).

`authority_type` của `SetTokenAuthority` (u8, từ 28/12/2026 thêm từ 3 trở đi): 0 `MintTokens`, 1 `FreezeAccount`,
2 `PermanentDelegate`, 3 `CloseMint`, 4 `TransferFeeConfig`, 5 `WithheldWithdraw`, 6 `InterestRate`,
7 `TransferHookProgramId`, 8 `MetadataPointer`, 9 `GroupPointer`, 10 `GroupMemberPointer`, 11 `ScaledUiAmount`,
12 `Pause`, 13 `ConfidentialTransferMint`, 14 `ConfidentialTransferFeeConfig`,
15 `PermissionedBurn`, 16 `TokenMetadata`, 17 `TokenGroup` (ba kiểu cuối thêm 30/12/2026). Đây là thứ tự của Guard, không phải
mã `AuthorityType` của Token-2022. Chỉ thêm vào cuối. Mã lỗi mới: 6023 `UnlockNeedsNewOperator`,
6024 `InvalidFastTrackThreshold`.

Lọc gợi ý cho Watcher: `memcmp` offset 8 = Guard để lấy mọi Proposal của một Guard; `dataSlice` offset 81 dài 32
đủ đọc epoch, thời gian, phiếu, trạng thái, đường nhanh và giờ thực thi.

Mã lỗi: 6000 + vị trí trong `GuardError` (`programs/authority-guard/src/errors.rs`). Chỉ thêm lỗi mới vào cuối.

## 4. Scanner nhận diện Guard

Khi một authority là Authority PDA của Authority Guard, Scanner xếp `key_type = pda_program`,
`owner_program = <program ID của Authority Guard>`. Cần thêm vào Scanner sau khi Guard có program ID trên devnet.
