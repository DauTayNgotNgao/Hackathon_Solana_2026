# Quy tắc riêng cho `mcp/`

Bổ sung cho `CLAUDE.md` ở gốc repo.

- MCP server chỉ đọc. Không có tool nào ký giao dịch hay chuyển tiền thay người dùng.
- x402 chỉ chạy trên devnet / testnet. Không dùng ví có tiền thật.
- Không gọi API trả phí. Dữ liệu lấy từ file kết quả của Scanner, không tự gọi Helius trừ khi spec cho phép và có đếm credit.
- Viết spec trong `specs/mcp/` trước khi viết code.
