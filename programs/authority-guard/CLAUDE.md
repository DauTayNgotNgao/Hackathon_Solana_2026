# Quy tắc riêng cho `programs/authority-guard/`

Bổ sung cho `CLAUDE.md` ở gốc repo.

- Làm đúng theo `specs/authority-guard/`. Muốn đổi thiết kế thì sửa spec trước và nói rõ trong báo cáo.
- Mỗi tiêu chí chấp nhận `AC<N>` có ít nhất một test tên `ac<N>_...`.
- Không chạy `anchor deploy`, `solana program deploy` hay lệnh nào gửi giao dịch lên devnet/mainnet. Chỉ test trên LiteSVM hoặc local validator.
- Không commit keypair (`*-keypair.json`, `id.json`) hay file `.so` lớn.
- Mọi CPI dùng Authority PDA phải kiểm tra owner của account đích trước, và đọc lại trạng thái sau CPI khi spec yêu cầu.
- Đổi cấu trúc account Guard hoặc Proposal là thay đổi phá vỡ: cập nhật `docs/data-contract.md` và báo người làm Watcher.
