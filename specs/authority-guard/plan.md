# Authority Guard: thiết kế kỹ thuật (plan)

Đi kèm `spec.md`. Mọi tên trong file này là đề xuất; nếu đổi thì cập nhật lại cả hai file.

## 1. Vị trí trong repo

```
programs/authority-guard/      # Anchor program
  src/lib.rs                   # khai báo lệnh
  src/state.rs                 # Guard, Proposal
  src/actions.rs               # enum Action và các CPI
  src/errors.rs
tests/authority-guard/         # test TypeScript chạy LiteSVM
  fixtures/                    # .so của vector, vector-falcon512, program mẫu (không commit .so lớn; tải bằng script)
specs/authority-guard/         # spec.md, plan.md, tasks.md
```

`Anchor.toml` đặt ở gốc repo, chỉ trỏ tới `programs/authority-guard`. Phần Python của Scanner giữ nguyên.

## 2. Account

### Guard
Seeds: `["guard", creator, guard_id: u64 LE]`.

| Trường | Kiểu | Ghi chú |
| --- | --- | --- |
| `creator` | Pubkey | |
| `guard_id` | u64 | |
| `operator` | Pubkey | Ví hoặc vault Squads |
| `guardians` | [Pubkey; 5] | Ô trống = `Pubkey::default()` |
| `guardian_count` | u8 | |
| `guardian_threshold` | u8 | |
| `operator_delay` | i64 | giây |
| `guardian_delay` | i64 | giây |
| `mode` | u8 | 0 = Normal, 1 = Lockdown |
| `mode_epoch` | u32 | Tăng mỗi lần đổi chế độ; proposal tạo ở epoch cũ không thực thi được |
| `proposal_count` | u64 | |
| `authority_bump` | u8 | |
| `bump` | u8 | |

### Authority PDA
Seeds: `["authority", guard]`. Không có dữ liệu, không tạo account. Đây là địa chỉ được ghi làm
upgrade authority hoặc mint authority. Guard ký thay bằng `invoke_signed`.

### Proposal
Seeds: `["proposal", guard, index: u64 LE]`.

| Trường | Kiểu | Ghi chú |
| --- | --- | --- |
| `guard` | Pubkey | |
| `index` | u64 | |
| `proposer` | Pubkey | |
| `by_guardian` | bool | |
| `mode_epoch` | u32 | Chụp lại lúc tạo |
| `action` | Action | Borsh enum |
| `created_at`, `eta` | i64 | |
| `approvals` | u8 | Bitmap theo vị trí guardian |
| `status` | u8 | 0 Pending, 1 Executed, 2 Cancelled |
| `fast_track` | bool | true nếu đã thực thi theo đường nhanh |
| `executed_at` | i64 | 0 nếu chưa thực thi |

Quy tắc ở `execute`: `status == Pending`, `proposal.mode_epoch == guard.mode_epoch`, và một trong hai:
- **Đường thường:** `now ≥ eta`; nếu `by_guardian` thì số bit trong `approvals` phải ≥ threshold;
  nếu không phải guardian thì `guard.mode == Normal`.
- **Đường nhanh:** `!by_guardian`, `guard.mode == Normal`, `guardian_count ≥ 2`,
  `popcount(approvals) == guardian_count`. Khi đó ghi `fast_track = true`.

Khi `UpdateConfig` thay danh sách guardian, Guard cũng tăng `mode_epoch`. Mọi đề xuất đang chờ mất hiệu lực
và phải tạo lại, để phiếu cũ của một guardian đã bị gỡ không còn được tính. Nhờ `mode_epoch`, lockdown vô hiệu hoá mọi đề xuất cũ mà không phải duyệt từng cái.

## 3. CPI cho từng hành động

| Hành động | Program đích | Lệnh | Account chính |
| --- | --- | --- | --- |
| `adopt_program` | BPF Upgradeable Loader | `SetAuthorityChecked` | programdata, authority hiện tại (signer), authority PDA (signer qua seeds) |
| `UpgradeProgram` | BPF Upgradeable Loader | `Upgrade` | programdata, program, buffer, spill, rent, clock, authority PDA |
| `SetProgramAuthority` | BPF Upgradeable Loader | `SetAuthorityChecked` nếu người nhận cùng ký; nếu không thì `SetAuthority` | |
| `adopt_mint` / `SetTokenAuthority` | SPL Token hoặc Token-2022 | `SetAuthority` | mint, authority hiện tại |

Cần kiểm chứng bằng test trước khi viết tiếp:
- Loader v3 cho gọi `Upgrade` và `SetAuthorityChecked` qua CPI với PDA làm authority.
- Token-2022 có `AuthorityType::PermanentDelegate` và cho đổi qua `SetAuthority`.

## 4. Guardian bằng Vector

Guard không tự kiểm chữ ký Falcon. Guardian chỉ là một Pubkey: địa chỉ tài khoản Vector có seeds
`["vector", identity_seed]` thuộc program Vector. Luồng giao dịch của guardian:

1. `ComputeBudget::SetComputeUnitLimit` (khoảng 400K CU, đo lại thực tế).
2. Vector `Advance`: kiểm chữ ký Falcon-512 qua verifier `Fa1con512…` và đổi nonce.
3. Vector `Passthrough`: chạy lại lệnh Guard bên trong với PDA Vector làm signer (`invoke_signed`).
4. Lệnh hết hạn (ví dụ `sbpf-asm-timeout`), vì Vector không tự có thời hạn.

Ở phía Guard, chỉ cần kiểm tra: account guardian là `Signer` và nằm trong `guard.guardians`.
Nhờ vậy Guard dùng được với mọi loại chữ ký Vector hỗ trợ (Falcon-512, sau này ML-DSA-44).

Phí giao dịch vẫn do một ví Ed25519 trả. Nếu ví này bị lượng tử phá, kẻ tấn công chỉ lấy được ít SOL phí.

## 5. Kiểm thử

- **Đơn vị và tích hợp:** LiteSVM (TypeScript), nạp `.so` của Guard, Vector, verifier Falcon-512
  và một program mẫu `hello`. Không cần mạng, không tốn credit Helius.
- **Khoá Falcon trong test:** sinh bằng `pqcrypto-falcon` (Rust) qua một binary nhỏ `tools/falcon-keygen`,
  hoặc dùng fixture có sẵn trong repo của Vector.
- **Devnet:** chỉ thành viên trong đội chạy deploy, theo `CLAUDE.md`. AI không chạy lệnh deploy.
- Mỗi tiêu chí trong `spec.md` mục 6 ứng với ít nhất một test có tên `ac<N>_...`.

## 6. Ghi chú bảo mật

- `adopt_*` phải đọc lại trạng thái sau CPI và báo lỗi nếu authority chưa đổi.
- Kiểm tra owner của programdata và mint trước khi CPI.
- Không cho `UpdateConfig` hạ `operator_delay` xuống dưới mức tối thiểu.
- Không có lệnh nào chuyển SOL hay token khỏi một account khác ngoài các CPI trong danh sách.
