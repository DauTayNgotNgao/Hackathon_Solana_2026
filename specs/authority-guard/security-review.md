# Soát bảo mật Authority Guard (tự soát, chưa phải audit)

Ngày 28/12/2026. Người soát: AI (Claude), đọc toàn bộ `programs/authority-guard/src/` (lib.rs, actions.rs, cpi.rs,
state.rs, errors.rs) theo Security Checklist của skill `solana-dev` (`references/security.md`). Không chạy công cụ ngoài,
không gửi code ra ngoài (chưa dùng `program_autofixer` của Solana MCP vì công cụ đó gửi code lên mcp.solana.com).

Đây **không** thay cho review của người có kinh nghiệm hay audit. Guard vẫn "chưa audit, không dùng trên mainnet".

## Tóm tắt

| # | Mức | Vấn đề | Trạng thái |
|---|---|---|---|
| G1 | Cao | Một guardian huỷ được mọi đề xuất, kể cả đề xuất đã đủ threshold, nên một khoá guardian bị lộ có thể khoá cứng Guard vĩnh viễn | **Đã sửa 28/12/2026** (AC14) |
| G2 | Trung bình | `Unlock` không kèm operator mới thì trả quyền lại cho đúng khoá operator vừa bị lộ | Chờ chốt; Console nên cảnh báo |
| G3 | Trung bình | Upgrade authority của chính program Guard là một khoá | Đã có trong spec mục 7 |
| G4 | Thấp | Threshold 1 và `guardian_delay` 0: một guardian toàn quyền ngay lập tức khi Lockdown | Thiết kế cho phép; Console nên cảnh báo |
| G5 | Thấp (gia cố) | `read_mint_authority` nhận account dài hơn 82 byte của SPL Token (token account) như mint | Không khai thác được (token program tự kiểm, Guard đọc lại sau CPI); nên siết |
| G6 | Thông tin | Proposal không bao giờ đóng, rent nằm lại | Chấp nhận cho hackathon |

## G1. Một guardian phủ quyết được cả threshold (Cao, đã sửa)

**Đã sửa ngày 28/12/2026** theo cách đề xuất bên dưới: spec mục 4 và 7, thêm AC14; `cancel` trong `lib.rs`; 3 test
`ac14_*` trong `tests/authority-guard/tests/guard.rs`. Trả `cancel` về luật cũ thì 2 trong 3 test báo lỗi. Không đổi
cấu trúc account; Watcher chỉ đọc `status` nên không ảnh hưởng.

**Code:** `lib.rs` `cancel` cho mọi guardian huỷ mọi đề xuất đang chờ, đúng như spec mục 4 dòng 67 ("Guardian bất kỳ").

**Kịch bản:** Guard có 3 guardian, threshold 2. Khoá guardian C bị lộ (trộm thông thường; spec mục 7 đã nêu rủi ro này).

1. C bật lockdown (một guardian là đủ).
2. A và B đề xuất `UpdateConfig` bỏ C, hoặc `Unlock`. Đề xuất có đủ 2 phiếu.
3. Trong `guardian_delay`, C gọi `cancel`. Đề xuất bị huỷ. Lặp lại mãi.

Kết quả: không bao giờ thoát lockdown, không nâng cấp hay chuyển quyền được nữa: program bị đóng băng vĩnh viễn.
Ở Normal cũng vậy: C huỷ mọi đề xuất của operator, kể cả đề xuất `UpdateConfig` bỏ C.

Điều này mâu thuẫn với chính spec: "Muốn thoát lockdown cũng phải có đủ threshold guardian" (mục 3) và "rút quyền cần
đủ threshold" (mục 7). Thực tế chỉ cần **một** guardian để chặn mọi lối ra.

**Đề xuất sửa (cần đổi spec mục 4 trước):** guardian chỉ được huỷ
- đề xuất của operator (giữ nguyên, đây là chức năng chính), và
- đề xuất guardian **do chính mình** tạo.

Đề xuất của guardian khác thì không huỷ được; muốn chặn thì không bỏ phiếu. Với cách này, khi C bị lộ: A hoặc B bật
lockdown (nếu chưa), A và B đề xuất `UpdateConfig` bỏ C, đủ threshold thì thực thi, rồi `Unlock`. C không chặn được.
Cái giá: một đề xuất xấu của guardian khác đã đủ threshold thì không ai huỷ được, nhưng đủ threshold nghĩa là
threshold guardian đã đồng ý, đúng với ý nghĩa của threshold.

Việc sửa gồm: một điều kiện trong `cancel`, test `ac` mới cho kịch bản trên, cập nhật spec mục 4 và 7.
Không đổi cấu trúc account, không ảnh hưởng Watcher.

## G2. Unlock giữ nguyên operator cũ (Trung bình)

`Action::Unlock { new_operator: None }` đưa Guard về Normal với operator cũ. Lockdown thường xảy ra chính vì khoá
operator bị lộ, nên mở khoá mà không đổi operator là trả quyền cho kẻ tấn công (họ lại phải chờ time lock, guardian
lại phải canh). Đề xuất: Console mặc định bắt buộc nhập operator mới khi tạo đề xuất `Unlock`, chỉ cho bỏ trống kèm
xác nhận. Có thể cân nhắc bắt buộc ở program.

## G3. Upgrade authority của program Guard (Trung bình)

Đã ghi ở spec mục 7. Ai giữ quyền nâng cấp Guard thì thay được code Guard và lấy quyền của mọi dự án dùng Guard.
Devnet: multisig của đội. Trước mainnet: audit rồi đặt Guard bất biến.

## G4. Threshold 1, guardian_delay 0 (Thấp)

`validate_config` cho phép. Khi đó một guardian (kể cả khoá bị lộ) bật lockdown rồi đề xuất và thực thi
`SetProgramAuthority` ngay. Đề xuất: Console cảnh báo khi threshold < 2 hoặc `guardian_delay` < 24 giờ với Guard thật.

## G5. Mint và token account (Thấp, gia cố)

`read_mint_authority` chỉ đòi `len >= 82` và byte 45 bằng 1. Với SPL Token, token account (165 byte) cũng có thể lọt
qua bước đọc. Không khai thác được: SPL Token tự từ chối `SetAuthority` loại mint trên token account, và Guard đọc lại
sau CPI. Gia cố: SPL Token đòi `len == 82`; Token-2022 đòi `len == 82` hoặc byte 165 bằng 1 (AccountType::Mint).

## Các mục checklist đã soát, không thấy vấn đề

| Mục checklist | Cách Guard xử lý |
|---|---|
| Owner check | Guard, Proposal là `Account<>` của Anchor; `read_program`, `read_programdata_authority`, `read_buffer_authority` kiểm owner loader v3; mint kiểm owner là SPL Token/Token-2022 |
| Signer check | `proposer`, `guardian`, `signer`, `current_authority` là `Signer`; vai trò so với `guard.operator`/`guardian_index` |
| Arbitrary CPI | Program đích cố định (loader v3, hai token program); account program lấy theo đúng địa chỉ từ `remaining_accounts` |
| Reinitialization | `init` cho Guard và Proposal; seeds Proposal dùng `proposal_count` |
| PDA sharing | Authority PDA theo từng Guard (`["authority", guard]`); Guard theo `creator` + `guard_id` |
| Type cosplay | Discriminator Anchor; `has_one = guard` cho Proposal |
| Duplicate mutable | Các account mut khác loại; `payer` trùng `proposer` vô hại |
| Revival | Không đóng account nào |
| Data matching | Programdata khớp địa chỉ dẫn xuất; authority hiện tại so với người ký / PDA |
| remaining_accounts | Tìm theo khoá, mỗi account được kiểm owner và trạng thái trước khi dùng |
| TOCTOU (tráo buffer) | Buffer phải do Authority PDA giữ ngay lúc `propose`, kiểm lại lúc `execute`; Guard không có lệnh ghi buffer |
| Stale state quanh CPI | Đọc lại authority sau mọi CPI (`AuthorityNotChanged`) |
| Self-reentrancy | CPI chỉ tới loader và token program; trạng thái Executed được ghi trước CPI |
| Arithmetic | `checked_add` cho `proposal_count`, `eta`, `mode_epoch`; delay có giới hạn |
| Epoch | Lockdown, Unlock, đổi operator/guardian/threshold đều tăng `mode_epoch`; đề xuất cũ thành stale |
| `unsafe` | Không có |

## Việc còn lại

1. ~~Sửa G1~~ (xong 28/12/2026). Chốt G2 nếu muốn bắt ở program.
2. Gia cố G5.
3. Review của người có kinh nghiệm (mentor) và audit trước mainnet.
4. Cân nhắc chạy `program_autofixer` của Solana MCP: chỉ khi cả nhóm đồng ý gửi code lên mcp.solana.com.
