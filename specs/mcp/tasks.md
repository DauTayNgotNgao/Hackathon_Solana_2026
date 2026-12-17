# Các mốc MCP Gateway

[Đặc tả](spec.md) và [thiết kế](plan.md). Trạng thái triển khai được ghi theo từng mốc. Dùng `SAMPLE_LIMIT=100` với fixture hoặc localnet. Đặt số AC trong tên test và giữ kết quả thực chạy. Bằng chứng demo devnet được ghi riêng với kết quả mô phỏng.

## M1 — Dữ liệu và kiểm thử offline

Dùng [lệnh trong README](../../mcp/README.md) với Node 24, npm và SAMPLE_LIMIT=100.

- [ ] **AC1–AC3** [Truy vấn](../../mcp/test/program-risk.test.ts) phân biệt hoa thường, hạng Đỏ của khóa đơn, điểm 0, null, thiếu dữ liệu, revoked, ID ngoài danh sách và lỗi file.
- [ ] **AC4** Đối chiếu toàn bộ snapshot JSON v1 thật theo [plan](plan.md). Ghi riêng bằng chứng trên mẫu.

## M2 — MCP

- [x] **AC5** `ac5_discovers_and_calls_the_stdio_tool`. Dùng client SDK khởi chạy server, kiểm tra initialize, metadata thiếu, lỗi file an toàn và đóng process sạch. Qua stdio, chạy `tools/list` và `tools/call`, đối chiếu đầu ra với query trên cùng fixture và kiểm tra luồng local không yêu cầu thanh toán.
- [x] **AC6** `ac6_rejects_extra_input_and_keeps_query_read_only`. Gửi ID sai và tham số đường dẫn. Instrument fixture để phát hiện mọi lần ghi, gọi RPC hoặc thanh toán từ query.

## M3 — x402

- [x] **AC7** `ac7_advertises_devnet_usdc_payment_over_mcp_http`. Client MCP HTTP gọi tool trên loopback và kiểm tra HTTP 402, network devnet, mint USDC, số tiền và người nhận theo fixture.
- [x] **AC8** `ac8_releases_result_only_after_payment_verification`. Dùng facilitator giả để kiểm tra thành công, sai điều khoản, bằng chứng không hợp lệ, xác minh thất bại và snapshot thiếu hoặc hỏng trước bước thanh toán. Đối chiếu payload thành công với query đọc cùng snapshot. Kiểm tra replay, batch và verifier lỗi. Chạy lại AC5–AC6.

**Chờ nhóm chốt** giá, tài khoản nhận, client và facilitator cho AC10. Test dùng mint [USDC Solana Devnet](https://developers.circle.com/stablecoins/usdc-contract-addresses) và [network x402](https://github.com/x402-foundation/x402/blob/main/docs/core-concepts/network-and-token-support.mdx).

## M4 — Demo

- [ ] **AC9** Chạy [client SDK](../../mcp/src/demo.ts) trên fixture JSON v1 qua stdio miễn phí.
- [ ] **AC10 — Demo devnet theo proposal §9.1**. Ghi lại agent khám phá và gọi tool qua MCP HTTP, nhận 402, hoàn tất x402 USDC devnet và nhận đánh giá từ JSON v1 cùng metadata đã đối chiếu. Owner demo cung cấp bằng chứng devnet. Kết quả loopback với facilitator giả kiểm chứng AC7–AC8.

**Chờ bàn giao** snapshot đã đối chiếu, cấu hình devnet được nhóm chốt và bằng chứng demo từ người phụ trách.
