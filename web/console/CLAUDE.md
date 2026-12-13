# Quy tắc riêng cho `web/console/`

Bổ sung cho `CLAUDE.md` ở gốc repo.

- Không có chỗ nào nhận, lưu hay gửi khoá riêng (Ed25519 hay Falcon).
- Mặc định devnet. Mainnet chỉ bật bằng cờ rõ ràng kèm cảnh báo "chưa audit".
- Chỉ biến `NEXT_PUBLIC_*` được dùng ở trình duyệt; không đưa API key Helius ra phía trình duyệt.
- Mọi lời gọi RPC đi qua bộ đếm credit.
- Giao dịch chuyển quyền luôn có bước xác nhận (gõ lại 4 ký tự cuối địa chỉ) và bước đọc lại chain sau khi gửi.
