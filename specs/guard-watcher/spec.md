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
| E3 | Thêm phiếu duyệt | `approvals` thay đổi | Thông tin |
| E4 | Đề xuất bị huỷ | `status = Cancelled` | Thông tin |
| E5 | Đề xuất đã thực thi | `status = Executed` | Thông tin; **Khẩn cấp** nếu trước đó chưa ai xác nhận |
| E6 | Đề xuất thực thi bằng đường nhanh | `status = Executed`, `fast_track = true` | Cảnh báo; **Khẩn cấp** nếu không khớp khai báo |
| E7 | Bật lockdown | `mode` đổi 0 → 1 | Khẩn cấp |
| E8 | Thoát lockdown | `mode` đổi 1 → 0 | Cảnh báo |
| E9 | Đổi cấu hình (operator, guardian, delay) | các trường của Guard thay đổi | Cảnh báo |
| E10 | Sắp đến giờ thực thi một đề xuất **chưa ai xác nhận** | `eta − now` < 12 giờ, rồi < 1 giờ | Khẩn cấp |
| E11 | Authority on-chain không còn là Authority PDA | đọc ProgramData hoặc mint | Khẩn cấp |
| E12 | Program bị nâng cấp ngoài luồng Guard | slot trong ProgramData đổi mà không có E5 tương ứng | Khẩn cấp |
| E13 | Bot không đọc được RPC quá 15 phút | lỗi liên tiếp | Cảnh báo gửi cho người vận hành bot |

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
10. Mã nguồn không chứa token Telegram hay Discord; token đọc từ biến môi trường.
11. Bot không có đoạn code nào ký giao dịch.

## 10. Câu hỏi còn mở

1. Kênh khai báo trước: file YAML trong repo của dự án hay lệnh `/expect` trên Telegram? Bản nháp làm cả hai: file là chính, Telegram là phụ.
2. Bot chạy ở đâu cho miễn phí: máy của đội, Oracle Cloud Free Tier, hay GitHub Actions theo lịch (5 phút một lần nhưng không đều)?
   Bản nháp: chạy trên máy của đội cho demo; ghi khuyến nghị cho sau này.
3. Chế độ công khai có đăng cảnh báo lên X hay chỉ đưa vào Console?
