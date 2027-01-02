# Soát bảo mật Authority Guard (tự soát, chưa phải audit)

Ngày 28/12/2026. Người soát: AI (Claude), đọc toàn bộ `programs/authority-guard/src/` (lib.rs, actions.rs, cpi.rs,
state.rs, errors.rs) theo Security Checklist của skill `solana-dev` (`references/security.md`). Không chạy công cụ ngoài,
không gửi code ra ngoài (chưa dùng `program_autofixer` của Solana MCP vì công cụ đó gửi code lên mcp.solana.com).

Đây **không** thay cho review của người có kinh nghiệm hay audit. Guard vẫn "chưa audit, không dùng trên mainnet".

## Tóm tắt

| # | Mức | Vấn đề | Trạng thái |
|---|---|---|---|
| G1 | Cao | Một guardian huỷ được mọi đề xuất, kể cả đề xuất đã đủ threshold, nên một khoá guardian bị lộ có thể khoá cứng Guard vĩnh viễn | **Đã sửa 28/12/2026** (AC14) |
| G2 | Trung bình | `Unlock` không kèm operator mới thì trả quyền lại cho đúng khoá operator vừa bị lộ | **Đã sửa 28/12/2026** ở program (AC15): Unlock phải kèm operator mới, khác operator hiện tại |
| G3 | Trung bình | Upgrade authority của chính program Guard là một khoá | Để sau: audit rồi khoá Guard bất biến (spec mục 7) |
| G4 | Thấp | Threshold 1 và `guardian_delay` 0: một guardian toàn quyền ngay lập tức khi Lockdown | **Đã xử lý 28/12/2026:** Console cảnh báo, phải tích ô xác nhận mới tạo được |
| G5 | Thấp (gia cố) | `read_mint_authority` nhận account dài hơn 82 byte của SPL Token (token account) như mint | **Đã sửa 28/12/2026** |
| G6 | Thông tin | Proposal không bao giờ đóng, rent nằm lại | Chấp nhận cho hackathon |
| G7 | Trung bình | Guard chỉ giữ mint, freeze, permanent delegate; các quyền extension khác của Token-2022 (đóng mint, pause, transfer hook…) vẫn ở ngoài | **Đã sửa 28/12/2026** (AC16): Guard giữ thêm 12 quyền extension; 30/12/2026 thêm metadata, group và permissioned burn |
| G8 | Thấp | Console chỉ từ chối tên trường khoá riêng khớp đúng, sót `secret_key_hex`, trường trong object con | **Đã sửa 28/12/2026** |
| G9 | Cao (bên thứ ba) | Vector và verifier Falcon nâng cấp được bằng multisig (Ed25519) của Blueshift; ai nâng cấp được verifier thì giả được guardian | Không vá được phía nhóm. Chấp nhận, nói thẳng trong deck và với giám khảo. Guard Watcher báo E14 khi hai program này bị nâng cấp (nhánh `feat/watcher-guard-live`) |
| G10 | Thông tin | Threshold guardian cùng bị lộ thì không ai chặn được | Giới hạn chung của multisig; chấp nhận. Khuyên giữ khoá guardian ở nơi và người khác nhau |
| G11 | Thông tin | Guard đặt `fast_track_threshold` thấp hơn số guardian: lộ khoá operator và đủ số khoá guardian đó thì code xấu được cài ngay | Đội tự chọn, mặc định là mọi guardian; Console cảnh báo; chỉ áp dụng cho nâng cấp. Xem `fast-track-threshold.md` mục 3 |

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
Devnet: hiện là **một ví đơn** của đội (`3dXBR9b1…`, đọc trên chain ngày 02/01/2027), chưa chuyển sang nhiều người giữ.
Trước mainnet: audit rồi đặt Guard bất biến.

**Phương án Guard tự giữ chính nó** (thử ngày 02/01/2027 trên validator local, `web/console/test/guard-self-custody.e2e.test.ts`):
Guard nhận upgrade authority của chính program Guard, time lock 24 giờ, 3 guardian Falcon-512, vá khẩn cấp cần 2 phiếu.

- Guard tự nâng cấp được hai lần liên tiếp (bản devnet sang production rồi ngược lại), khoảng 18.000 CU mỗi lần, quyền
  vẫn ở Authority PDA. Ví cũ không nâng cấp được nữa.
- Lộ khoá operator: một guardian bật lockdown thì đề xuất cài code lạ mất hiệu lực (lỗi 6006, epoch cũ).
- **Rủi ro không sửa được:** nếu đủ phiếu cho một bản hỏng, quyền kẹt ở Authority PDA mà không còn code nào ký thay được, phải
  deploy Guard mới ở địa chỉ khác. Guardian phải dựng lại bản build và đối chiếu hash của buffer trước khi duyệt.
- Không thay được audit: lỗ hổng trong Guard cũng mở luôn lớp bảo vệ của chính nó, và G9 vẫn còn.
- `@solana/kit` từ chối giao dịch này vì program vừa được gọi vừa writable. Runtime cho phép khi có loader v3, nên phải ghép
  giao dịch bằng cách khác.

## G4. Threshold 1, guardian_delay 0 (Thấp)

`validate_config` cho phép. Khi đó một guardian (kể cả khoá bị lộ) bật lockdown rồi đề xuất và thực thi
`SetProgramAuthority` ngay. Đề xuất: Console cảnh báo khi threshold < 2 hoặc `guardian_delay` < 24 giờ với Guard thật.

## G5. Mint và token account (Thấp, gia cố)

`read_mint_authority` chỉ đòi `len >= 82` và byte 45 bằng 1. Với SPL Token, token account (165 byte) cũng có thể lọt
qua bước đọc. Không khai thác được: SPL Token tự từ chối `SetAuthority` loại mint trên token account, và Guard đọc lại
sau CPI. Gia cố: SPL Token đòi `len == 82`; Token-2022 đòi `len == 82` hoặc byte 165 bằng 1 (AccountType::Mint).

## Các xử lý ngày 28/12/2026 (sau G1)

- **G4:** `guardWarnings` trong `web/console/lib/guard.ts` cảnh báo khi chỉ 1 guardian, threshold 1, hoặc time lock guardian
  dưới 24 giờ. Trang Tạo Guard bắt tích ô "Tôi hiểu" mới tạo được. Mặc định time lock guardian đổi từ 1 giờ lên 24 giờ.
- **G5:** `read_mint_authority` (cpi.rs) đòi SPL Token mint dài đúng 82 byte; Token-2022 dài 82 byte hoặc byte loại account
  ở 165 là Mint. Test `g5_token_account_is_not_taken_for_a_mint`; trả code cũ thì test báo lỗi.
- **G7:** Console đọc mọi extension có authority của Token-2022 (`decodeMint` trong `lib/authorities.ts`, theo
  `ExtensionType` của `@solana-program/token-2022` 0.21.0) và trang Bảo vệ liệt kê quyền nào vẫn nằm ngoài Guard,
  kể cả mint/freeze/permanent delegate chưa chuyển. Quyền đóng mint (`MintCloseAuthority`) là nguy hiểm nhất: đóng mint
  khi supply bằng 0 rồi tạo lại mint khác ở cùng địa chỉ (checklist "Mint close authority").
- **G8:** `findSecretField` (lib/vector-account.ts) từ chối mọi tên trường chứa secret, private, seed, mnemonic, keypair,
  passphrase hoặc đúng "sk", không phân biệt hoa thường, ở mọi cấp object.
- **G9:** đọc trên chain ngày 28/12/2026: upgrade authority của `vector6ET…` và `Fa1con512…` là `EPbSKYg6…` (mainnet) và
  `ALn9B18N…` (devnet), đều là địa chỉ ngoài đường cong do System program giữ, nhiều khả năng là vault Squads (chưa xác minh).

- **G2 ở program:** `Action::Unlock` vẫn là `Option<Pubkey>` để giữ định dạng Proposal, nhưng `None` hoặc trùng
  operator hiện tại trả lỗi 6023 `UnlockNeedsNewOperator` lúc propose và lúc execute. Cái giá: lockdown bấm nhầm cũng
  phải đổi khoá operator. Test `ac15_*`; bỏ luật thì test báo lỗi.
- **G7 ở program:** `TokenAuthority` thêm 12 biến thể ở cuối; `read_mint_authority` đọc authority trong đúng extension
  (`token_authority_spec` trong cpi.rs), `SetAuthority` dùng mã `AuthorityType` của Token-2022, đọc lại sau CPI như cũ.
  Cả 12 kiểu và permanent delegate được thử trên Token-2022 thật trong LiteSVM (`ac16_*`). Metadata và group đổi
  authority bằng lệnh riêng của interface, không qua `SetAuthority`, nên chưa hỗ trợ; permissioned burn mới, chưa thử.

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

1. ~~Sửa G1, G2~~ (xong 28/12/2026).
2. ~~Gia cố G5, G7~~ (xong 28/12/2026). Còn: quyền metadata/group (cần CPI tới token-metadata interface).
3. Review của người có kinh nghiệm (mentor) và audit trước mainnet.
4. Cân nhắc chạy `program_autofixer` của Solana MCP: chỉ khi cả nhóm đồng ý gửi code lên mcp.solana.com.

## program_autofixer của Solana MCP (29/12/2026)

Hưng đồng ý gửi code lên mcp.solana.com (repo đã công khai). Đã chạy trên `lib.rs`, `cpi.rs`, `actions.rs`,
`state.rs` của commit `7fc7a49` (bản đang deploy devnet); `errors.rs` chỉ là danh sách mã lỗi nên không gửi.

| File | Kết quả |
|---|---|
| `lib.rs` | Không có vấn đề |
| `actions.rs`, `state.rs` | Không có vấn đề |
| `cpi.rs` | 1 cảnh báo mức thấp `unsafe-unwrap` ở `extension_authority`: `raw.try_into().unwrap()` |

Cảnh báo `unsafe-unwrap` không phải lỗi thật: `raw` lấy bằng `value.get(offset..offset + 32)` ngay dòng trên nên luôn
dài đúng 32 byte, `try_into` không thể thất bại (khớp gợi ý false positive "validated by a helper before the call").
Để nguyên, không phải deploy lại. Công cụ báo `require_another_tool_call_after_fixing: false`.

Đây là linter tĩnh, không thay được review của người hay audit (G3).
