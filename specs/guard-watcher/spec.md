# Guard Watcher: đặc tả (spec)

Trạng thái: bản nháp v0.1, ngày 13/12/2026.
Quy tắc nền: `CLAUDE.md` ở gốc repo (chi phí 0 USD, không deploy, mỗi việc có test, đếm credit).
Phụ thuộc: `specs/authority-guard/` (cấu trúc account Guard và Proposal).

## 1. Vấn đề

Authority Guard bắt mọi lệnh của operator phải chờ (mặc định 48 giờ). Khoảng chờ này chỉ có tác dụng
nếu **có người phát hiện lệnh giả trong lúc chờ** rồi bật lockdown. Không ai ngồi xem chain cả ngày được.
Nếu không ai để ý, lệnh của kẻ tấn công vẫn được thực thi khi hết giờ chờ.

## 2. Mục tiêu

Guard Watcher là một chương trình chạy liên tục, có nhiệm vụ:

1. Phát hiện mọi thay đổi của các Guard được theo dõi trong vòng **5 phút**.
2. Phân loại từng thay đổi: đã khai báo trước, lạ, hay nguy hiểm.
3. Báo cho tất cả guardian qua kênh miễn phí (Telegram, Discord), báo lặp lại tới khi có người xác nhận.
4. Kiểm tra code trong buffer nâng cấp có khớp với bản build đội đã công bố không.
5. Không giữ khoá riêng nào, không ký giao dịch nào.

## 3. Ngoài phạm vi (v0.1)

- **Tự động bật lockdown.** Làm vậy bot phải giữ khoá Falcon trên máy chủ, mà khoá đó dễ bị trộm. Bot chỉ báo, người quyết định.
- Theo dõi program hay mint không nằm trong Guard. Việc đó là của Scanner.
- Ứng dụng di động, SMS hay gọi điện (đều tốn tiền).
- Giao diện web riêng. Kết quả công khai đưa sang Migration Console.

## 4. Người dùng

| Người dùng | Cần gì |
| --- | --- |
| Guardian của một dự án | Biết ngay khi có đề xuất lạ, bấm một link là tới trang lockdown |
| Operator | Khai báo trước bản nâng cấp sắp làm để bot không báo nhầm |
| Cộng đồng / đội Quantum Exposure | Chế độ công khai: theo dõi mọi Guard trên chain, công bố cảnh báo |

## 5. Sự kiện cần phát hiện

| Mã | Sự kiện | Cách nhận biết | Mức mặc định |
| --- | --- | --- | --- |
| E1 | Đề xuất mới của operator | `proposal_count` tăng; Proposal mới có `by_guardian = false` | Cảnh báo, hoặc Thông tin nếu khớp khai báo |
| E2 | Đề xuất mới của guardian | như trên, `by_guardian = true` | Cảnh báo |
| E3 | Thêm phiếu duyệt | `approvals` thay đổi | Thông tin; **Khẩn cấp** nếu nâng cấp sắp hoặc đã đủ phiếu đường nhanh (AC23) |
| E4 | Đề xuất bị huỷ | `status = Cancelled` | Thông tin |
| E5 | Đề xuất đã thực thi | `status = Executed` | Thông tin; **Khẩn cấp** nếu trước đó chưa ai xác nhận |
| E6 | Đề xuất thực thi bằng đường nhanh | `status = Executed`, `fast_track = true` | Cảnh báo; **Khẩn cấp** nếu không khớp khai báo |
| E7 | Bật lockdown | `mode` đổi 0 → 1 | Khẩn cấp |
| E8 | Thoát lockdown | `mode` đổi 1 → 0 | Cảnh báo |
| E9 | Đổi cấu hình (operator, guardian, delay) | các trường của Guard thay đổi | Cảnh báo |
| E10 | Sắp đến giờ thực thi một đề xuất **chưa ai xác nhận** | `eta − now` < 12 giờ, rồi < 1 giờ | Khẩn cấp |
| E11 | Authority on-chain không còn là Authority PDA | đọc ProgramData hoặc mint | Khẩn cấp |
| E12 | Program bị nâng cấp ngoài luồng Guard | slot nâng cấp tăng sau baseline và thiếu E5/E6 UpgradeProgram đã thực thi, khớp Guard và program, chưa dùng để giải thích lần nâng cấp khác | Khẩn cấp |
| E13 | Bot không đọc được RPC quá 15 phút | lỗi liên tiếp | Cảnh báo gửi cho người vận hành bot |
| E14 | Program mà guardian dựa vào (Vector 2.0, verifier Falcon-512 của Blueshift) bị nâng cấp hoặc đổi upgrade authority | đọc 45 byte đầu ProgramData, so với lần đọc trước; mặc định 10 phút một lần | Khẩn cấp, gửi guardian chính của mọi Guard |

## 6. Khai báo trước (expectation)

Operator khai báo trước một việc sắp làm để bot không báo động nhầm. Mỗi khai báo gồm:

- `guard`, loại hành động, tham số chính (ví dụ mã băm của code nâng cấp, địa chỉ nhận quyền)
- `valid_until` (tối đa 7 ngày)
- Người khai báo và lý do (ví dụ link PR hoặc release)

Quy tắc an toàn bắt buộc:

1. **Khai báo chỉ hạ mức báo, không bao giờ tắt báo.** Đề xuất khớp khai báo vẫn được gửi cho mọi guardian ở mức Thông tin.
   Lý do: kẻ tấn công có thể chiếm luôn kênh khai báo (ví dụ tài khoản Telegram của operator).
2. Khai báo chỉ khớp khi **mọi** tham số khớp. Ví dụ đúng buffer nhưng sai mã băm code thì vẫn là đề xuất lạ.
3. Khai báo chỉ nhận từ danh sách người được phép trong cấu hình.

## 7. Báo động và báo lặp

- Mỗi tin báo gồm: tên dự án, Guard, loại sự kiện, ai đề xuất, hành động, giờ thực thi (theo giờ Việt Nam và UTC),
  kết quả kiểm tra mã băm, link explorer và **link mở thẳng trang lockdown trên Migration Console**.
- Đề xuất lạ (E1 không khớp, E2): báo ngay; báo lại sau 1 giờ, 6 giờ, còn 12 giờ, còn 1 giờ, cho tới khi một guardian bấm "Đã xem" (`/ack`)
  hoặc đề xuất bị huỷ, hoặc Guard đã lockdown.
- `/ack` chỉ dừng báo lặp cho đề xuất đó, không thay đổi gì on-chain.
- Mức Khẩn cấp gửi trên mọi kênh đã cấu hình. Mức Thông tin chỉ gửi kênh chính.

### Quy ước W2.4

- Mốc +1h và +6h tính từ lần gửi E1 lạ hoặc E2 thành công đầu tiên, kể cả khi khởi động lại. Tới đúng mốc thì nhắc. Nếu bỏ qua nhiều mốc, chỉ gửi mốc muộn nhất. Khi trùng E10, ưu tiên E10 khẩn cấp và ghi nhận cả mốc tương đối đã qua. E10 vẫn áp dụng cho mọi Pending theo AC18. Dừng nhắc khi tới ETA, sau ack, hủy, thực thi, đổi epoch hoặc khi lockdown. Giữ thông báo sự kiện độc lập.
- Handler nhận danh tính đã xác thực từ kênh, kiểm tra cặp kênh và ID người gửi với guardian hiện tại của Guard. Dùng `/ack <index>` hoặc `/ack <index> <Guard>`. Nếu cùng index có ở nhiều Guard đang theo dõi, yêu cầu chỉ rõ Guard. Ack lặp là thao tác idempotent trong SQLite.
- **AC20**. Tin có tên dự án, Guard, sự kiện, proposer, hành động, ETA giờ Việt Nam và UTC, trạng thái hash, Explorer, Console. Thiếu route Console thì gắn nhãn demo. Tin chỉ cung cấp liên kết. Kênh chính nhận Thông tin và Cảnh báo, mọi kênh nhận Khẩn cấp.

## 8. Kiểm tra mã băm code

Với `UpgradeProgram`, bot đọc account buffer, bỏ phần header, tính mã băm theo đúng cách của
`solana-verify get-executable-hash`, rồi so với:
- mã băm trong khai báo trước, và/hoặc
- mã băm của bản build xác minh (verified build) của dự án, nếu có.

Kết quả hiện trong tin báo: Khớp, Không khớp hoặc Không có dữ liệu để so.

## 9. Tiêu chí chấp nhận

1. Một Proposal mới xuất hiện trên devnet thì bot gửi tin trong vòng 5 phút.
2. Đề xuất khớp khai báo gửi mức Thông tin; đề xuất không khớp gửi mức Cảnh báo.
3. Khai báo khớp buffer nhưng sai mã băm thì vẫn là đề xuất lạ.
4. Đề xuất lạ được báo lặp đúng lịch, và dừng sau `/ack`, sau khi bị huỷ hoặc khi Guard lockdown.
5. Bật lockdown thì gửi mức Khẩn cấp trên mọi kênh.
6. Sửa trực tiếp upgrade authority ra ngoài Authority PDA (giả lập) thì gửi E11.
7. Khởi động lại bot thì không gửi trùng tin đã gửi.
8. Mất RPC quá 15 phút thì gửi E13 cho người vận hành.
9. Theo dõi 100 Guard trong một tháng dùng dưới 5% hạn mức credit của Helius Free; bot dừng hỏi khi credit của tháng chạm 80%.
   Đối chiếu AC9 bằng mô phỏng 30 ngày theo plan §5, ghi riêng tải đo được trên môi trường thật nếu có.
10. Mã nguồn không chứa token Telegram hay Discord; token đọc từ biến môi trường.
11. Bot không có đoạn code nào ký giao dịch.

**AC12**. Trước mỗi lần RPC, kể cả retry, giữ chỗ theo giá cấu hình. Tổng đã dùng của các nguồn khác và phần local trong tháng UTC tối đa 80%. Test lô 100, timeout, retry hữu hạn, đổi tháng, restart và trường hợp thiếu số chung. Live tắt khi chưa có dữ liệu chung đáng tin.

**AC13**. Lưu snapshot và ý định gửi nguyên tử. Retry riêng đích lỗi. Tách Guard, proposal hoặc lần chuyển trạng thái, sự kiện, mốc nhắc, kênh và đích. Test hai epoch lockdown, restart và rollback. Nếu kênh đã nhận nhưng tiến trình chết trước khi ghi thành công, lần gửi lại có thể trùng.

**AC14**. Kiểm tra config trong LOCAL_DIR/watcher và hai adapter bằng transport giả, bao gồm phản hồi từ chối.

**AC15**. Từ chối sai owner, loại account, kích thước hoặc dữ liệu lỗi. Giữ None và slot u64. Kiểm tra mint SPL, Token-2022 và hash payload bỏ padding cuối. W1.3 cần thêm fixture mainnet có nguồn. W1.4 cần đối chiếu solana-verify trên cùng payload.

**AC16** (sửa 28/12/2026). Baseline và slot giữ nguyên không phát E12. Một E5 hoặc E6 `UpgradeProgram` đã thực thi, đọc từ chain, đúng Guard và program, giải thích được đúng một lần slot tăng; mỗi lần thực thi chỉ dùng một lần. Proposal không lưu slot nên không khớp theo slot như bản trước. Nếu thiếu bằng chứng, cảnh báo ghi rõ chưa xác minh. AC6 bao gồm mất authority (None). AC8 chỉ gửi E13 cho người vận hành một lần mỗi đợt lỗi RPC liên tiếp quá 15 phút. Thành công hoặc tạm ngưng do quota kết thúc chuỗi.

**AC17 — giải mã account thật**. Giải mã Guard và Proposal theo `docs/data-contract.md` §3 (IDL là nguồn chuẩn): kiểm owner, discriminator Anchor, kích thước, ô guardian trống, tag Action và phần đệm. Index đầu là 0, seed index 8 byte LE. Giữ u64/i64 dưới dạng bigint. Đối chiếu với account do program thật ghi ra (mọi loại Action và trạng thái); test phải hỏng khi đổi thứ tự trường.

**AC18 — E1–E10**. Baseline không phát sự kiện tạo mới. Đọc đủ khoảng tăng và đọc lại Pending, giữ chỗ cho mục thiếu tới khi đọc được. Chỉ status 2 xác nhận hủy. Lần đầu thấy đề xuất mới đã kết thúc thì phát cả sự kiện tạo và kết thúc. E3 khi có bit mới. Một execution chỉ phát E5 hoặc E6. Epoch mới vô hiệu nhắc cho proposal cũ, không tự tạo E4. E9 gồm thay đổi thành viên, thứ tự, threshold, operator và delay. E10 kiểm tra mỗi vòng cho Pending đúng epoch chưa ack khi 0 < eta − now < 12 giờ hoặc < 1 giờ. Nếu bỏ qua cả hai ngưỡng, chỉ báo mốc gần nhất, mỗi mốc một lần.

**AC22 — theo dõi program và mint của Guard (E11, E12)** (28/12/2026). `npm run watch` lập danh sách target cho từng Guard từ hai nguồn: tự dò bằng `getProgramAccountsV2` (ProgramData có upgrade authority là Authority PDA; mint SPL Token và Token-2022 có mint hoặc freeze authority là PDA; `dataSlice` độ dài 0; tối đa 5 trang mỗi truy vấn), chạy khi khởi động rồi mỗi ngày một lần, và danh sách `protected` trong cấu hình (program, hoặc mint kèm tên `TokenAuthority`; bắt buộc với quyền trong extension Token-2022 vì không lọc được bằng memcmp). Mỗi `account_poll_seconds` (mặc định 1200) kiểm mọi target trong tối đa 2 lời gọi `getMultipleAccounts` (45 byte ProgramData; toàn bộ dữ liệu mint). Quyền rời PDA qua một E5/E6 `SetProgramAuthority` hoặc `SetTokenAuthority` đã thực thi, đúng target, đúng kiểu quyền và đúng authority mới thì không báo E11 và thôi theo dõi target đó. Nhật ký thực thi giữ trong snapshot của Guard (50 lần gần nhất). Chính program Authority Guard được thêm vào danh sách E14 (G3).

**AC23 — sắp đủ phiếu đường nhanh** (30/12/2026). Đề xuất `UpgradeProgram` của operator, Guard ở Normal, cùng `mode_epoch`, chưa tới ETA: khi có phiếu mới mà số phiếu còn thiếu một hoặc đã đủ thì E3 lên Khẩn cấp và tin ghi rõ code sắp cài được ngay. Khớp khai báo thì hạ xuống Cảnh báo, không tắt. Số phiếu cần là `fast_track_threshold`, hoặc mọi guardian nếu trường này bằng 0. Lần đầu thấy đề xuất mà đã có đủ phiếu như vậy thì gửi E3 kèm E1. Đã `/ack` vẫn báo, vì `/ack` chỉ dừng báo lặp. Guard 2 guardian thì phiếu đầu tiên của mọi bản nâng cấp đều báo.

**AC21 — program phụ thuộc (E14)**. Lần đọc đầu là baseline, không báo. Slot ProgramData tăng hoặc upgrade authority đổi (kể cả thành None) thì gửi E14 một lần cho mỗi thay đổi. Slot nhỏ hơn lần trước thì bỏ qua, không báo. Mỗi lần kiểm là một lời gọi `getMultipleAccounts` cho mọi program phụ thuộc. Lý do: ai nâng cấp được verifier thì giả được guardian (`specs/authority-guard/security-review.md` G9).

**AC19 — nguồn khai báo**. Cấu hình tin cậy ghim SHA-256 của expectations.yaml, người đã xác thực và giây UTC phê duyệt trước lúc tạo proposal. Người đó phải có trong allowed_expecters. Hạn hiệu lực tối đa 604800 giây từ lúc duyệt, hết hiệu lực ngay tại valid_until. Sai nguồn hoặc thiếu bằng chứng giữ mức mặc định. E1 khớp vẫn đến mọi guardian qua kênh chính, E2 luôn Cảnh báo.

## 10. Câu hỏi còn mở

1. Kênh khai báo trước: file YAML trong repo của dự án hay lệnh `/expect` trên Telegram? Bản nháp làm cả hai: file là chính, Telegram là phụ.
2. Bot chạy ở đâu cho miễn phí: máy của đội, Oracle Cloud Free Tier, hay GitHub Actions theo lịch (5 phút một lần nhưng không đều)?
   Bản nháp: chạy trên máy của đội cho demo; ghi khuyến nghị cho sau này.
3. Chế độ công khai có đăng cảnh báo lên X hay chỉ đưa vào Console?

## Bổ sung nghiệm thu offline sau W2.5

- AC4, AC5, AC13, AC18. Guard hợp lệ quyết định quyền và E7–E9 ngay cả khi Proposal chưa đọc được. Lưu cùng giao dịch cả đích có thể gửi và bằng chứng theo guardian thiếu route. Cấm chuyển tiếp cho người bị gỡ. Giữ bằng chứng lịch sử để vận hành đối soát, chưa tự phát lại khi có route mới. Chỉ ACK với danh tính cá nhân đã xác thực, Pending cùng epoch và phiên bản Guard còn tin cậy khi ghi.
- AC4. Khi đến mốc mới, thay nhắc cũ đã thử và báo lỗi của cùng đề xuất bằng mốc mới. Không thay tin chưa thử, đang gửi hoặc E10 bằng nhắc thường. Không xóa sự kiện độc lập. Tin đã tới transport có thể không thu hồi được.
- AC19. Giây duyệt phải nhỏ hơn giây tạo, không hạ mức khi bằng nhau.
- AC8, AC16. Theo dõi từ lỗi transport hết retry, mỗi nguồn RPC một chuỗi bền, báo vận hành duy nhất khi quá 900000 ms. Thành công hoặc quota kết thúc chuỗi. Phân biệt lỗi cục bộ và dữ liệu.
- AC1, AC9, AC12. Đo tại transport qua vòng poll. Trong điều kiện tương thích, 100 Guard và 100 Pending cần hai lô. Độ trễ và giá fixture không thay cho nghiệm thu devnet và số dùng chung.
