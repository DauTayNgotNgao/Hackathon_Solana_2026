# Các mốc MCP Gateway

[Đặc tả](spec.md) và [thiết kế](plan.md). Trạng thái triển khai được ghi theo từng mốc. Dùng `SAMPLE_LIMIT=100` với fixture hoặc localnet. Đặt số AC trong tên test và giữ kết quả thực chạy. Bằng chứng demo devnet được ghi riêng với kết quả mô phỏng.

## M1 — Dữ liệu và kiểm thử offline

Dùng [lệnh trong README](../../mcp/README.md) với Node 24, npm và SAMPLE_LIMIT=100.

- [x] **AC1–AC3** [Truy vấn](../../mcp/test/program-risk.test.ts) phân biệt hoa thường, hạng Đỏ của khóa đơn, điểm 0, null, thiếu dữ liệu, revoked, ID ngoài danh sách và lỗi file.
- [ ] **AC4** Đối chiếu toàn bộ snapshot JSON v1 thật theo [plan](plan.md). Ghi riêng bằng chứng trên mẫu.

Đã chạy trên Windows, Node 24.20.0 và npm 11.19.0. Trước P6, lint, typecheck, build, 33 test và demo stdio đạt trên fixture, 0 credit Helius. Đối chiếu JSON từ bước 5 trên mẫu dựng lại từ 100 dòng khóa đơn của CSV cũ khớp cả 100 ID qua stdio (81 assessed, 19 insufficient_data). Mẫu này thiếu dữ liệu gốc của các bước thu thập. AC4 vẫn cần snapshot vận hành.

## M2 — MCP

- [x] **AC5** `ac5_discovers_and_calls_the_stdio_tool`. Dùng client SDK khởi chạy server, kiểm tra initialize, metadata, lỗi file an toàn và đóng process sạch. Qua stdio, chạy `tools/list` và `tools/call`, đối chiếu đầu ra với trường dự kiến từ fixture và kiểm tra luồng local không yêu cầu thanh toán.
- [x] **AC6** `ac6_rejects_extra_input_and_keeps_query_read_only`. Gửi ID sai và tham số đường dẫn. Instrument fixture để phát hiện mọi lần ghi, gọi RPC hoặc thanh toán từ query.

## M3 — x402

- [x] **AC7** `ac7_advertises_devnet_usdc_payment_over_mcp_http`. Client MCP HTTP gọi tool trên loopback và kiểm tra HTTP 402, network devnet, mint USDC, số tiền và người nhận theo fixture.
- [x] **AC8** `ac8_releases_result_only_after_payment_verification`. Dùng facilitator giả để kiểm tra thành công, sai điều khoản, bằng chứng không hợp lệ, xác minh thất bại và snapshot thiếu hoặc hỏng trước bước thanh toán. Đối chiếu payload thành công với query đọc cùng snapshot. Kiểm tra replay, batch và verifier lỗi. Chạy lại AC5–AC6.

**Chờ nhóm chốt** giá, tài khoản nhận, client và facilitator cho AC10. Test dùng mint [USDC Solana Devnet](https://developers.circle.com/stablecoins/usdc-contract-addresses) và [network x402](https://github.com/x402-foundation/x402/blob/main/typescript/packages/mechanisms/svm/src/constants.ts).

## M4 — Demo

- [x] **AC9** Chạy [client SDK](../../mcp/src/demo.ts) trên fixture JSON v1 qua stdio miễn phí.
- [ ] **AC10 — Demo devnet theo proposal §9.1**. Ghi lại agent khám phá và gọi tool qua MCP HTTP, nhận 402, hoàn tất x402 USDC devnet và nhận đánh giá từ JSON v1 cùng metadata đã đối chiếu. Owner demo cung cấp bằng chứng devnet. Kết quả loopback với facilitator giả kiểm chứng AC7–AC8.

**Chờ bàn giao** snapshot đã đối chiếu, cấu hình devnet được nhóm chốt và bằng chứng demo từ người phụ trách.

## P6 — Điều kiện kiểm thử offline

- [x] AC7 kiểm tra client SDK mặc định và client có fetch xử lý HTTP 402, miễn phí cho quản lý giao thức.
- [x] AC8 tái hiện thu phí sai trước khi sửa. Kiểm tra bộ đếm bằng 0 cho lỗi đầu vào, lỗi file và mọi trạng thái ngoài assessed.
- [x] AC8 kiểm tra ràng buộc snapshot, sai điều khoản, expiry, timeout, concurrency, hai proof, restart SQLite và mất response. Đối chiếu trạng thái và dữ liệu không được phép lộ.
- [x] AC5–AC9 kiểm thử hồi quy với HTTP tắt và listener giả bật, so với mẫu Scanner từ cả hai thư mục.

Phạm vi chỉ là kiểm thử. Chính sách thu phí, dữ liệu miễn phí, client, nguồn snapshot, điều khoản, cơ chế lưu bền và đối soát thật chờ nhóm duyệt. AC4 và AC10 còn mở.

### Bằng chứng P6.2–P6.6 trên Windows, Node 24.20.0 và npm 11.19.0

- Trước sửa, bốn ca ngoài snapshot hoặc không đủ điều kiện đều bị yêu cầu thanh toán (HTTP 402). Hai proof khác nhau cho cùng lượt mua gọi settle hai lần. [Test hồi quy](../../mcp/test/http.test.ts) xác nhận các ca miễn phí không gọi verify hoặc settle. Hai proof đồng thời qua verify chỉ có một lần settle.
- [Ma trận](../../mcp/test/parity.test.ts) đối chiếu cả hai thư mục. Mỗi lần chạy trên mẫu P4 có 100/100 ID khớp stdio, 81 assessed khớp đầy đủ qua HTTP sau thanh toán giả và 19 insufficient_data khớp phần công khai miễn phí. Fixture Scanner riêng khớp 2/2, gồm một assessed và một insufficient_data. Mẫu P4 được tái dựng từ CSV qua bước 4–5 trước P6.
- Cài đặt từ lockfile bằng npm ci offline, lint, typecheck, build, demo và 55/55 test đạt. Trong đó 14 test reader, 6 stdio, 33 HTTP và 2 so sánh giữa các giao diện. Không gọi RPC, 0 credit Helius, 0 USD.
- Kiểm thử restart dùng listener mới và cùng file SQLite. Mô phỏng gián đoạn sau claim, timeout và mất kết nối trước khi client nhận kết quả. Chưa thử sự cố hệ điều hành hoặc thanh toán thật. Xem [giới hạn và cách chạy](../../mcp/README.md).

## Kiểm tra bổ sung sau P6.6

- [ ] Kiểm tra stdio trên phiên bản Node không cung cấp SQLite và demo HTTP có custom fetch.
- [ ] Thử DB bị khóa, ghi sau settle thất bại, đổi snapshot sau paid và kiểm tra dữ liệu lưu trong DB.
- [ ] Chạy lại hồi quy trên HEAD cuối và tách bằng chứng offline khỏi AC4, AC10.
