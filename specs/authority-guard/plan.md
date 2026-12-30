# Authority Guard: thiết kế kỹ thuật (plan)

Đi kèm `spec.md`. Mọi tên trong file này là đề xuất; nếu đổi thì cập nhật lại cả hai file.

## 1. Vị trí trong repo

```
programs/authority-guard/      # Anchor program
  src/lib.rs                   # khai báo lệnh
  src/state.rs                 # Guard, Proposal
  src/actions.rs               # enum Action và các CPI
  src/errors.rs
tests/authority-guard/         # test Rust chạy LiteSVM (crate riêng, không nằm trong workspace của program)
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
| `fast_track_threshold` | u8 | Số phiếu để `UpgradeProgram` đi đường nhanh; 0 = mọi guardian |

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
| `created_at`, `eta` | i64 | |
| `approvals` | u8 | Bitmap theo vị trí guardian |
| `status` | u8 | 0 Pending, 1 Executed, 2 Cancelled |
| `fast_track` | bool | true nếu đã thực thi theo đường nhanh |
| `executed_at` | i64 | 0 nếu chưa thực thi |
| `bump` | u8 | |
| `action` | Action | Borsh enum, **đặt cuối** |

`action` có độ dài thay đổi nên nằm cuối account. Mọi trường trước nó có offset cố định, nên Watcher đọc được
`status`, `approvals`, `eta` bằng `dataSlice` hoặc lọc `memcmp`. Offset từng byte ghi ở `docs/data-contract.md` mục 3.
Account Proposal luôn cấp đủ chỗ cho Action dài nhất.

Quy tắc ở `execute`: `status == Pending`, `proposal.mode_epoch == guard.mode_epoch`, và một trong hai:
- **Đường thường:** `now ≥ eta`; nếu `by_guardian` thì `guard.mode == Lockdown` và số bit trong `approvals` phải ≥ threshold;
  nếu không phải guardian thì `guard.mode == Normal`.
- **Đường nhanh:** `!by_guardian`, `guard.mode == Normal`, `guardian_count ≥ 2`,
  `popcount(approvals)` đủ `Guard::fast_track_votes(action)`: mọi guardian, riêng `UpgradeProgram` là
  `fast_track_threshold` nếu khác 0. `fast_track = true` chỉ khi thực thi trước `eta`
  (đủ phiếu nhưng đã quá `eta` thì vẫn là đường thường).

`propose` tự tính phiếu của guardian đã tạo đề xuất. `approve` yêu cầu đề xuất còn Pending và cùng `mode_epoch`.

Khi `UpdateConfig` thay danh sách guardian, **operator hoặc threshold**, Guard tăng `mode_epoch`. Mọi đề xuất đang chờ
mất hiệu lực và phải tạo lại: phiếu cũ của một guardian đã bị gỡ không còn được tính, và đề xuất của operator cũ
(có thể chính là khoá đã lộ) không còn thực thi được. Đổi riêng delay thì không tăng epoch. Nhờ `mode_epoch`,
lockdown vô hiệu hoá mọi đề xuất cũ mà không phải duyệt từng cái.

### Action

| Biến thể | Ai đề xuất | Ghi chú |
| --- | --- | --- |
| `Noop` | Operator hoặc guardian | Không làm gì. Dùng để kiểm thử luồng và diễn tập. |
| `UpgradeProgram { program, buffer, spill }` | như trên | Buffer phải do Authority PDA giữ từ lúc đề xuất (mục 3) |
| `SetProgramAuthority { program, new_authority }` | như trên | |
| `SetTokenAuthority { mint, authority_type, new_authority }` | như trên | `authority_type`: MintTokens, FreezeAccount, PermanentDelegate |
| `UpdateConfig { change }` | như trên | `change` gồm các trường tuỳ chọn: operator, guardians, guardian_threshold, operator_delay, guardian_delay |
| `Unlock { new_operator }` | Chỉ guardian, khi Lockdown | Về Normal, tăng `mode_epoch`, có thể thay operator |

Operator không được nằm trong danh sách guardian.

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

### Quy tắc chi tiết (Đợt 2)

- **Account của hành động** đi qua `remaining_accounts` của `execute`, thứ tự tuỳ ý; Guard tìm theo địa chỉ và
  kiểm tra từng cái khớp với Action đã lưu. Programdata luôn là địa chỉ tính lại từ `program`, không tin địa chỉ client gửi.
  Thiếu account thì báo `MissingAccount`.
- **Buffer phải "đóng băng" từ lúc đề xuất.** `propose` một `UpgradeProgram` cần truyền buffer trong `remaining_accounts`
  và buffer phải có authority là Authority PDA. Guard không có lệnh Write hay Close buffer, nên từ lúc đó nội dung buffer
  không ai đổi được: mã băm Watcher tính lúc đề xuất chính là code sẽ được thực thi. Nếu không đóng băng, kẻ tấn công
  có thể đề xuất một buffer sạch rồi thay nội dung trước `eta`.
- **adopt_*** kiểm tra trước CPI: owner của program/programdata là loader v3, mint thuộc đúng token program được truyền,
  và authority hiện tại khớp người ký (báo `NotCurrentAuthority` thay vì để CPI lỗi khó hiểu). Program đã bất biến thì không adopt được.
- **SetProgramAuthority**: nếu `new_authority` ký cùng giao dịch `execute` thì dùng `SetAuthorityChecked`; nếu không
  (ví dụ người nhận là PDA của chương trình khác) thì dùng `SetAuthority`. Đề xuất phải chờ `operator_delay`, đủ để guardian kiểm tra địa chỉ.
- **SetTokenAuthority**: `MintTokens` (mã 0), `FreezeAccount` (1), `PermanentDelegate` (8, chỉ Token-2022, đọc ở
  extension TLV loại 12). `new_authority = None` là bỏ hẳn quyền đó.
- Sau mỗi CPI đổi quyền, đọc lại account và báo `AuthorityNotChanged` nếu kết quả khác mong đợi.
- Program và token được tạo trong test bằng cách ghi account trực tiếp vào LiteSVM (programdata, buffer, mint có
  extension), dùng ELF của SPL Memo và SPL Token có sẵn trong LiteSVM làm code cũ và code mới.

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

- **Đơn vị và tích hợp:** LiteSVM (crate Rust `litesvm`) trong `tests/authority-guard/`, nạp `.so` của Guard, Vector,
  verifier Falcon-512 và một program mẫu `hello`. Không cần mạng, không tốn credit Helius. Chọn Rust thay vì
  TypeScript vì Vector và verifier Falcon cũng có harness test bằng Rust, và không cần thêm Node trong môi trường build.
  Crate test dựng instruction bằng discriminator Anchor và Borsh, đọc account theo offset ở data-contract,
  nên cũng kiểm luôn hợp đồng byte mà Watcher dùng.
- **Guardian Falcon thật:** crate riêng `tests/authority-guard-falcon/`, chạy trên Mollusk vì harness `vector-testing`
  của Vector dùng Mollusk, và Vector cần `solana-address >= 2.9.1` trong khi `litesvm 0.18` cần bản thấp hơn.
  `Cargo.lock` lấy từ repo verifier Falcon-512 để Mollusk build được. Verifier build bằng `build-fixtures.sh`
  vào `target/vendor/` (gitignore), không commit `.so`.
- **Chạy:** trong WSL Ubuntu, `anchor build` rồi `cargo test --manifest-path tests/authority-guard/Cargo.toml`;
  với guardian Falcon: `tests/authority-guard-falcon/build-fixtures.sh` rồi
  `cargo test --release --manifest-path tests/authority-guard-falcon/Cargo.toml`.
- **Khoá Falcon trong test:** sinh mới trong bộ nhớ bằng `pqcrypto-falcon` mỗi lần chạy, không ghi ra đĩa.
  `tools/falcon-keygen` (khoá dùng cho demo) làm ở Đợt 4.
- **Devnet:** chỉ thành viên trong đội chạy deploy, theo `CLAUDE.md`. AI không chạy lệnh deploy.
- Mỗi tiêu chí trong `spec.md` mục 6 ứng với ít nhất một test có tên `ac<N>_...`.

## 6. Ghi chú bảo mật

- `adopt_*` phải đọc lại trạng thái sau CPI và báo lỗi nếu authority chưa đổi.
- Kiểm tra owner của programdata và mint trước khi CPI.
- Không cho `UpdateConfig` hạ `operator_delay` xuống dưới mức tối thiểu.
- Không có lệnh nào chuyển SOL hay token khỏi một account khác ngoài các CPI trong danh sách.
