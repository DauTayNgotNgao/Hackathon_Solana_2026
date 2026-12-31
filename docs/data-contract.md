# Hợp đồng dữ liệu giữa các phần

File này mô tả dữ liệu mà một phần tạo ra và phần khác đọc. Đổi định dạng thì sửa file này trong cùng PR.
Những dòng ghi "cần xác nhận" là mình đoán từ tên cột; người làm Scanner sửa lại cho đúng.

## 1. `local/data/risk_scores.csv` (Scanner tạo)

Từ 31/12/2026 (`specs/scanner/`): mỗi quyền có hai kết quả riêng, không còn một điểm Risk nhân gộp.

| Cột | Ý nghĩa |
| --- | --- |
| `authority_type` | `upgrade`, `mint`, `freeze`, `permanent_delegate`, `stake_pool_manager`, `stake_pool_staker`, `custody` |
| `target`, `project`, `confidence`, `source` | Đối tượng, slug dự án, mức tin cậy nhãn, nguồn (`case_study` cho program case) |
| `key`, `structure`, `chain` | Authority trên chain, cấu trúc khoá bằng lời, chuỗi PDA → program → authority |
| `m`, `n`, `time_lock_seconds` | Ngưỡng, số thành viên có quyền Vote, time lock của multisig gần nhất |
| `q_keys`, `keys` | Số chữ ký Ed25519 phải giả và các khoá đó |
| `delay_s`, `config_authority`, `pq_signer`, `key_path_partial` | Thời gian chờ; config authority (nếu có); có người ký Falcon; q là cận trên |
| `control_status` | `resolved`, `no_key`, `pq_blocked`, `unknown` |
| `impact_type` | `steal_vaults`, `mint_dilution`, `freeze_only`, `move_holder_tokens`, `pool_config`, `stake_delegation` |
| `v_direct` | USD trong vault do PDA của chính program ký (đo bằng RPC). Trống: chưa đo |
| `v_upper` | TVL của dự án (cận trên, chỉ để bối cảnh) |
| `v_status` | `measured` (độ phủ 80–110%), `partial` ("ít nhất"), `upper_bound` (chưa đo), `needs_review` (trên 110%), `not_monetary` |
| `coverage` | Tổng `v_direct` của dự án / TVL DefiLlama |
| `v_context` | Vốn hoá (mint, freeze, permanent delegate) hoặc giá trị pool (manager, staker): bối cảnh, không phải thiệt hại |
| `n_vaults`, `vault_slot` | Số vault đã đo và slot đọc |
| `tier` | Đỏ, Vàng, Thấp, Chưa xác định (quy tắc ở `specs/scanner/spec.md` mục 3) |
| `has_missing`, `missing_reasons` | Mã lý do, phân cách dấu chấm phẩy |

`key_scores.csv`: `key`, `alone_v_direct` (một mình khoá lấy được bao nhiêu tiền đã đo), `alone_projects`, `n_powers`,
`n_powers_alone`, `projects`, `tier`.

### Tra cứu upgrade authority: `program_risk.json` phiên bản 2

**Thay đổi phá vỡ.** MCP (`mcp/src/risk-snapshot.ts`) và Console (`web/console/lib/scanner.ts`) đang chỉ nhận `version: 1`
và phải lên phiên bản 2 cùng đợt (người phụ trách MCP/Console). CLI `python -m demo.query_risk` đã đọc v2.

```
{ "version": 2,
  "snapshot": { snapshot_id, source, slot, captured_at, tvl_captured_at, vault_captured_at, generated_at, git_commit },
  "programs": { "<program_id>": {
      "authority_type": "upgrade", "assessment_status": "assessed" | "insufficient_data" | "revoked",
      "missing_reasons": [...], "key": "<authority | null>", "tier": "Đỏ" | "Vàng" | "Thấp" | "Chưa xác định" | null,
      "control": { status, structure, q_keys, ed25519_keys[≤20], m, n, time_lock_seconds, delay_s, config_authority,
                   pq_signer, controller_chain, key_path_partial } | null,
      "impact":  { type, v_direct, v_upper, v_status, coverage, vault_slot, n_vaults,
                   top_vaults: [{ vault, mint, value_usd }], controls_programs: [...], not_included: [...] } | null,
      "evidence": { source, programdata, programdata_observed, last_upgrade_slot, programdata_fetched_at,
                    project, confidence, label_source } } } }
```

Quy tắc trạng thái: `assessed` khi cả control và impact có bằng chứng (không có lý do thiếu); `revoked` khi ProgramData khớp
có authority null (`control.status = no_key`, `tier = Thấp`, `impact = null`); còn lại `insufficient_data`.
Console nên hiển thị `v_direct` theo `v_status`: measured "X USD", partial "ít nhất X USD", upper_bound "chưa đo".

## 2. Các file khác của Scanner

- `protocol_exposure.json` (phiên bản 2): mỗi dự án `slug`, `name`, `case`, `tvl_defillama`, `v_direct_total`, `coverage`,
  `v_status`, `unmeasured`, `n_programs_holding`, `programs` {program: USD}, `keys_total`, `s_curve` [S(0)…S(10)] (tiền lấy
  được khi phá k khoá), `s1`, `k50`, `greedy_key_order`; thêm `not_included`.
- `validation.csv` / `validation.json`: `case`, `program_id`, `program`, `check` (`authority`, `thuoc_du_an`, `so_tien`,
  `doi_chieu_solscan`, `khong_do_do_khi_chi_co_tvl`, `guard_fork`), `result`, `detail`.
- `vault_crosscheck.csv`: `program_id`, `owner`, `mint`, `rpc_usd`, `solscan_usd`, `diff_pct`, `status`.
- `cases/<case>.html`: báo cáo một trang cho developer của protocol.

## 3. Account của Authority Guard (Guard program tạo; Console và Watcher đọc)

Định nghĩa trong `specs/authority-guard/plan.md` mục 2. IDL do Anchor sinh ra là nguồn chuẩn; bản commit nằm ở `programs/authority-guard/idl/authority_guard.json`.
Client TypeScript (`@solana/kit`) sinh từ IDL: `programs/authority-guard/client/` (decoder Guard/Proposal, `GUARD_OFFSETS`, `PROPOSAL_OFFSETS`).
Đổi thứ tự hoặc kiểu trường là thay đổi phá vỡ: báo người làm Watcher và Console.
Test `tests/authority-guard` (Rust) và `programs/authority-guard/client` (TypeScript) kiểm các offset dưới đây, nên đổi layout mà quên sửa bảng thì test hỏng.

Program ID local: `AphJc8Kn29j1G2z3JihC2cNAnza7hbHiCnc4DUKfJJwf` (chưa deploy; đội thay khi deploy devnet).
Mọi số nguyên là little-endian. 8 byte đầu là discriminator Anchor: `sha256("account:Guard")[..8]` và `sha256("account:Proposal")[..8]`.

### Guard: 273 byte, seeds `["guard", creator, guard_id u64 LE]`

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

`mode_epoch` tăng khi: bật lockdown, unlock, hoặc `UpdateConfig` đổi operator, guardian hay threshold.
Đổi riêng delay thì không tăng. Đề xuất có `mode_epoch` khác Guard thì không bao giờ thực thi được nữa.

Authority PDA: seeds `["authority", guard]`, không có account. Đây là địa chỉ được ghi làm upgrade/mint authority.

### Proposal: 332 byte, seeds `["proposal", guard, index u64 LE]`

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
| 103 | `fast_track` | bool, true khi thực thi trước `eta` nhờ đủ phiếu mọi guardian |
| 104 | `executed_at` | i64, 0 nếu chưa thực thi |
| 112 | `bump` | u8 |
| 113 | `action` | Borsh enum, phần còn lại là số 0 |

Tag của `action` (byte 113): 0 `Noop`, 1 `UpgradeProgram`, 2 `SetProgramAuthority`, 3 `SetTokenAuthority`,
4 `UpdateConfig`, 5 `Unlock`. Chi tiết trường của từng biến thể xem IDL.

`authority_type` của `SetTokenAuthority` (u8, từ 28/12/2026 thêm từ 3 trở đi): 0 `MintTokens`, 1 `FreezeAccount`,
2 `PermanentDelegate`, 3 `CloseMint`, 4 `TransferFeeConfig`, 5 `WithheldWithdraw`, 6 `InterestRate`,
7 `TransferHookProgramId`, 8 `MetadataPointer`, 9 `GroupPointer`, 10 `GroupMemberPointer`, 11 `ScaledUiAmount`,
12 `Pause`, 13 `ConfidentialTransferMint`, 14 `ConfidentialTransferFeeConfig`. Đây là thứ tự của Guard, không phải
mã `AuthorityType` của Token-2022. Chỉ thêm vào cuối. Mã lỗi mới: 6023 `UnlockNeedsNewOperator`.

Lọc gợi ý cho Watcher: `memcmp` offset 8 = Guard để lấy mọi Proposal của một Guard; `dataSlice` offset 81 dài 32
đủ đọc epoch, thời gian, phiếu, trạng thái, đường nhanh và giờ thực thi.

Mã lỗi: 6000 + vị trí trong `GuardError` (`programs/authority-guard/src/errors.rs`). Chỉ thêm lỗi mới vào cuối.

## 4. Scanner nhận diện Guard

Khi một authority là Authority PDA của Authority Guard, Scanner xếp `key_type = pda_program`,
`owner_program = <program ID của Authority Guard>` (đã làm, `GUARD_PROGRAM_IDS`, mặc định ID devnet). Scanner đọc account
Guard theo bảng offset ở mục 3; guardian do Vector sở hữu được coi là khoá Falcon. Guard có guardian Falcon thì đường
operator bị chặn; quyền chỉ còn rủi ro qua các guardian Ed25519 (nếu có), sau `guardian_delay`.
