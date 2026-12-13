# Quy tắc riêng cho `watcher/`

Bổ sung cho `CLAUDE.md` ở gốc repo.

- Bot không giữ khoá riêng và không ký giao dịch. Không viết code tự bật lockdown.
- Token Telegram, Discord và URL RPC đọc từ biến môi trường. Không viết vào code hay file cấu hình được commit.
- Mọi lời gọi RPC đi qua bộ đếm credit; dừng ở 80% hạn mức tháng.
- Test không gửi tin thật: dùng bộ gửi giả.
- Giải mã account Guard/Proposal theo `specs/authority-guard/plan.md`; khi có IDL thì theo IDL.
