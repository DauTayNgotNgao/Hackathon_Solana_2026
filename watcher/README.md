# Guard Watcher (Phần 2b)

Bot theo dõi các Authority Guard, báo động qua Telegram/Discord khi có đề xuất lạ để guardian kịp bật lockdown.

Trạng thái: có spec, chưa có code. Phát triển trên branch `dev/mcp-watcher`.

- Spec: `specs/guard-watcher/spec.md`, `plan.md`, `tasks.md`. Bắt đầu từ Đợt 1 trong `tasks.md` (không phụ thuộc Authority Guard).
- Công nghệ: TypeScript, Node 20+, SQLite, Vitest.
- Quy tắc cho AI: `watcher/CLAUDE.md`.
