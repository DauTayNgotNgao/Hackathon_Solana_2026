# Authority Guard: đặc tả (spec)

Trạng thái: đã làm xong, chạy trên devnet, chưa audit (cập nhật 30/12/2026; bản đầu 13/12/2026). Người phụ trách: Hưng.
Quy tắc nền: `CLAUDE.md` ở gốc repo (chi phí 0 USD, không deploy, mỗi việc có test).

## 1. Vấn đề

Scanner (Phần 1) cho thấy phần lớn quyền nguy hiểm trên Solana (quyền nâng cấp program,
quyền mint, quyền freeze, permanent delegate) đang nằm trong một ví Ed25519 hoặc trong
multisig mà thành viên đều là ví Ed25519. Khi máy tính lượng tử suy ra được khoá riêng từ
khoá công khai Ed25519 (Q-Day), kẻ tấn công ký được thay chủ và chiếm quyền ngay lập tức.

Dự án không thể đổi sang chữ ký hậu lượng tử ở tầng giao thức vì Solana chưa hỗ trợ.
Anza và Firedancer đã chọn Falcon, nhưng việc kích hoạt ở tầng mạng chưa có lịch.

## 2. Mục tiêu

Authority Guard là một program on-chain giữ hộ các quyền trên, sao cho:

1. **Không ai chiếm quyền tức thì được, kể cả khi khoá Ed25519 đã lộ.** Mọi hành động của
   khoá Ed25519 phải chờ một khoảng trễ (time lock).
2. **Có lối thoát hậu lượng tử.** Một hoặc nhiều guardian dùng chữ ký Falcon-512 (qua Blueshift
   Vector) có thể huỷ hành động đang chờ và khoá chế độ thường (lockdown) trong thời gian trễ đó.
3. **Vận hành bình thường gần như không đổi.** Đội dự án vẫn dùng ví hoặc multisig hiện tại
   làm operator, chỉ thêm thời gian chờ.
4. **Tiếp nhận quyền an toàn.** Không thể chuyển quyền nhầm địa chỉ.

## 3. Ngoài phạm vi (v0.1)

- Ký hậu lượng tử ở tầng giao thức Solana.
- Mint token hằng ngày qua Guard (mỗi lần mint đều phải chờ time lock nên không thực tế).
  v0.1 chỉ giữ quyền và đổi quyền.
- Quyền của stake pool, SPL Governance, Squads config authority. Ghi nhận để làm sau.
- Tự động phát hiện Q-Day.
- Đảm bảo an toàn cho mainnet: program và verifier Falcon đều **chưa được audit**.

## 4. Vai trò

| Vai trò | Là ai | Khoá | Bị lượng tử phá? |
| --- | --- | --- | --- |
| Operator | Ví hoặc vault Squads hiện tại của dự án | Ed25519 | Có |
| Guardian | Tài khoản Vector của khoá Falcon-512 (một PDA) | Falcon-512 | Không (theo hiểu biết hiện nay) |
| Authority PDA | PDA của Guard, là địa chỉ được ghi làm upgrade/mint authority | Không có khoá riêng | Không |
| Bất kỳ ai | Gọi `execute` khi đủ điều kiện, trả phí giao dịch | Ed25519 | Không quan trọng: chỉ mất phí |

Điểm then chốt: authority PDA không có khoá riêng, nên chỉ có logic của Guard mới ký thay được.
Guard chỉ nhận lệnh từ operator (chậm, có thể bị huỷ) hoặc guardian (hậu lượng tử).

## 5. Hành vi

### 5.1 Chế độ

- **Normal:** operator đề xuất, chờ `operator_delay`, rồi thực thi. Guardian có thể huỷ bất kỳ đề
  xuất nào của operator hoặc bật lockdown.
- **Lockdown:** operator mất toàn bộ quyền. Chỉ guardian đề xuất được, cần đủ `guardian_threshold`
  chữ ký và chờ `guardian_delay`. Muốn thoát lockdown cũng phải có đủ threshold guardian.

### 5.2 Danh sách lệnh

| Lệnh | Ai ký | Điều kiện | Kết quả |
| --- | --- | --- | --- |
| `init_guard` | Người tạo | Có từ 1 đến 5 guardian; threshold hợp lệ; delay nằm trong giới hạn | Tạo Guard và authority PDA |
| `adopt_program` | Upgrade authority hiện tại | Program đúng loại upgradeable | Authority PDA thành upgrade authority (dùng `SetAuthorityChecked`) |
| `adopt_mint` | Authority hiện tại của mint | Đúng token program; với quyền trong extension: mint Token-2022 có extension đó | Authority PDA nhận quyền (MintTokens / FreezeAccount, và với Token-2022: PermanentDelegate, CloseMint, TransferFeeConfig, WithheldWithdraw, InterestRate, TransferHookProgramId, MetadataPointer, GroupPointer, GroupMemberPointer, ScaledUiAmount, Pause, ConfidentialTransferMint, ConfidentialTransferFeeConfig, PermissionedBurn, TokenMetadata, TokenGroup; hai quyền cuối chỉ khi metadata/group nằm ngay trong mint) |
| `propose` | Operator (Normal) hoặc guardian (Lockdown) | Hành động thuộc danh sách cho phép | Tạo Proposal, `eta = now + delay` |
| `approve` | Guardian | Proposal đang chờ; chưa duyệt trước đó | Thêm phiếu |
| `cancel` | Guardian bất kỳ với đề xuất của operator; guardian chỉ huỷ đề xuất guardian do chính mình tạo; operator chỉ huỷ được đề xuất của mình khi ở Normal | Proposal đang chờ | Proposal bị huỷ |
| `lockdown` | Guardian bất kỳ (một người là đủ) | Đang ở Normal | Chuyển sang Lockdown; mọi đề xuất của operator đều không thực thi được nữa |
| `unlock` | Qua một proposal của guardian | Đủ threshold, quá `guardian_delay`; bắt buộc có operator mới, khác operator hiện tại | Về Normal với operator mới |
| `execute` | Bất kỳ ai | `now ≥ eta`, đủ phiếu, chế độ vẫn hợp lệ; hoặc đủ điều kiện đường nhanh (5.5) | Thực hiện CPI |

Lý do một guardian là đủ để bật lockdown: lockdown chỉ đóng băng, không chuyển được tài sản.

Lý do guardian không huỷ được đề xuất của guardian khác (sửa ngày 28/12/2026, `security-review.md` G1): nếu được,
một khoá guardian bị lộ sẽ huỷ mãi mọi đề xuất bỏ nó ra hoặc mở lockdown, và threshold mất ý nghĩa. Không đồng ý với
một đề xuất của guardian thì không bỏ phiếu cho nó.
Nếu khoá guardian bị trộm kiểu thông thường, kẻ trộm chỉ làm dự án tạm dừng chứ không lấy được quyền.

### 5.3 Hành động được phép (v0.1)

- `UpgradeProgram { program, buffer, spill }`
- `SetProgramAuthority { program, new_authority }`: chuyển quyền ra khỏi Guard (ví dụ khi Solana đã hỗ trợ Falcon gốc)
- `SetTokenAuthority { mint, authority_type, new_authority }`
- `UpdateConfig { operator?, guardians?, threshold?, operator_delay?, guardian_delay?, fast_track_threshold? }`

### 5.4 Giới hạn tham số

- `operator_delay`: từ 24 giờ đến 30 ngày. Mặc định 48 giờ. Với devnet và test cho phép tối thiểu 60 giây, bật bằng feature flag `devnet`.
- `guardian_delay`: từ 0 đến 7 ngày. Mặc định 24 giờ.
- Tối đa 5 guardian; `1 ≤ guardian_threshold ≤ số guardian`.
- `fast_track_threshold`: 0 (mặc định, mọi guardian) hoặc từ `max(2, guardian_threshold)` đến số guardian.

### 5.5 Đường nhanh (fast track)

Đề xuất của operator được thực thi ngay, không chờ `operator_delay`, khi **đủ tất cả** điều kiện sau:

1. Guard đang ở Normal.
2. Guard có **từ 2 guardian trở lên**.
3. Đề xuất do operator tạo (`by_guardian = false`).
4. Đủ phiếu `approve`: **toàn bộ** guardian; riêng `UpgradeProgram` thì `fast_track_threshold` phiếu là đủ nếu Guard
   đặt giá trị này khác 0.

Lý do an toàn: thời gian chờ chỉ để chống trường hợp khoá Ed25519 bị phá. Khi mọi khoá Falcon đã cùng ký,
kẻ tấn công phải chiếm được hết các khoá Falcon thì mới đi đường nhanh được.
Ngưỡng thấp hơn (thêm ngày 30/12/2026, lý do và đánh đổi ở `fast-track-threshold.md`) để vá được khi vắng một guardian.
Chỉ nâng cấp được dùng, vì sau đó upgrade authority vẫn trong Guard. Cái giá: ai có khoá operator và đủ số khoá guardian
đó thì cài được code xấu ngay.
Khi thực thi theo đường này, Proposal ghi `fast_track = true` để Scanner và Guard Watcher hiển thị.

Khuyến nghị (spec không kiểm tra được): mỗi guardian do một người khác nhau giữ, khoá cất ở chỗ khác nhau.
Đường nhanh dùng cho vá lỗi khẩn cấp, không dùng thay cho nâng cấp hằng ngày.

## 6. Tiêu chí chấp nhận

Mỗi tiêu chí là một test bắt buộc.

1. Operator không thể thực thi đề xuất trước `eta`.
2. Guardian huỷ đề xuất của operator trước `eta`, sau đó `execute` thất bại.
3. Sau lockdown, mọi lệnh có chữ ký operator đều thất bại, kể cả `execute` đề xuất đã tạo trước đó.
4. Ở Lockdown, đề xuất của guardian thiếu threshold thì không thực thi được.
5. `adopt_program` thất bại nếu thiếu chữ ký của authority hiện tại.
6. Sau `adopt_program`, upgrade authority đọc từ ProgramData đúng bằng authority PDA.
7. `UpgradeProgram` qua Guard thay được bytecode trên local validator.
8. Một guardian là tài khoản Vector Falcon-512: chuỗi `Advance` → `Passthrough(lockdown)` thành công
   và lệnh `lockdown` nhận guardian là người ký.
9. Không ai ngoài guardian và operator gọi được `propose`, `cancel` hay `lockdown`.
10. `execute` gọi lại lần hai thì thất bại (không thực thi lặp).
11. Thay operator hoặc guardian chỉ có hiệu lực sau delay, trừ khi đi đường nhanh.
12. Đề xuất của operator có đủ phiếu của toàn bộ guardian (từ 2 trở lên) thì thực thi được ngay và ghi `fast_track = true`.
13. Đường nhanh bị từ chối khi: Guard chỉ có 1 guardian, thiếu dù chỉ một phiếu, hoặc Guard đang Lockdown.
14. Một guardian không huỷ được đề xuất của guardian khác, nên khi một khoá guardian bị lộ, đủ threshold guardian
    còn lại vẫn bỏ được guardian đó và thoát lockdown. Guardian vẫn huỷ được đề xuất guardian của chính mình.
15. Đề xuất `Unlock` không có operator mới, hoặc operator mới trùng operator hiện tại, bị từ chối (G2: lockdown thường
    vì khoá operator bị lộ, nên thoát lockdown phải đổi khoá).
16. Mọi quyền của mint Token-2022 có `SetAuthority` (đóng mint, phí, lãi suất, transfer hook, metadata/group pointer,
    scaled UI, pause, confidential transfer) chuyển được vào Guard và ra khỏi Guard qua đề xuất; mint thiếu extension
    hoặc là SPL Token thì bị từ chối (G7). Metadata, group và permissioned burn chưa hỗ trợ.
17. Ba guardian, `fast_track_threshold` = 2: `UpgradeProgram` có 2 phiếu thực thi được trước `eta`, ghi `fast_track = true`;
    có 1 phiếu thì bị từ chối.
18. Cùng Guard đó, `SetProgramAuthority`, `SetTokenAuthority`, `UpdateConfig` có 2 phiếu bị từ chối trước `eta`, đủ 3 thì được.
19. `fast_track_threshold` = 0 giữ nguyên AC12 và AC13.
20. Giá trị ngoài giới hạn ở mục 5.4 bị từ chối (6024), kể cả khi thành sai do đổi danh sách guardian hoặc threshold.
21. Hạ ngưỡng không có hiệu lực trước `eta` nếu thiếu dù một phiếu; đổi ngưỡng làm mọi đề xuất cũ mất hiệu lực.
22. Đủ phiếu nhưng một guardian đã huỷ hoặc lockdown trước khi `execute` thì bản vá không chạy.

Việc giám sát và báo động khi có đề xuất lạ do Guard Watcher đảm nhiệm (xem `specs/guard-watcher/`).

## 7. Phụ thuộc và rủi ro đã biết

| Rủi ro | Mức | Cách xử lý |
| --- | --- | --- |
| Verifier Falcon-512 của Vector chưa audit (28/12/2026: Vector 2.0 và verifier đã có trên devnet và mainnet; ML-DSA-44 đang audit) | Cao | Chỉ dùng trên localnet/devnet; ghi rõ trong demo; cân nhắc guardian ML-DSA-44 khi audit xong |
| Mỗi lần kiểm Falcon tốn khoảng 174K CU | Trung bình | Thêm lệnh tăng compute budget; đo thực tế |
| Giao dịch giới hạn 1.232 byte; chữ ký Falcon dài 666 byte | Trung bình | Dùng address lookup table; giữ ít account trong lệnh của guardian |
| Độ sâu CPI: Vector → Guard → loader | Trung bình | Có test riêng; nếu vượt giới hạn thì đổi thiết kế |
| Squads Altitude (công bố 7/12/2026) làm việc gần tương tự cho multisig | Sản phẩm | Khác biệt: Guard giữ trực tiếp từng quyền, dùng được với cả ví đơn lẻ, có time lock và lockdown, nối với kết quả Scanner |
| Bản thân upgrade authority của Guard | Cao | Trên devnet hiện do một ví đơn của đội giữ (G3); về lâu dài phải bất biến sau audit |
| Khoá guardian bị trộm kiểu thông thường | Trung bình | Lockdown chỉ đóng băng; rút quyền cần đủ threshold; guardian bị lộ không huỷ được đề xuất bỏ nó ra (AC14) |

## 8. Câu hỏi còn mở (cần đội chốt)

1. Có cần cho operator tự thoát lockdown sau một thời gian rất dài (ví dụ 90 ngày) để phòng mất hết khoá guardian không?
   Bản nháp hiện trả lời là không.
2. Có làm v0.1 cho Token-2022 permanent delegate không, hay chỉ làm upgrade, mint và freeze?
   Kỹ thuật: làm được (T0.5, test `t0_5_token_2022_permanent_delegate_can_move_into_guard`). Code hiện đã hỗ trợ; đội chốt có giữ trong v0.1 không.
3. Dùng Anchor hay Pinocchio? Bản nháp dùng Anchor cho nhanh.
