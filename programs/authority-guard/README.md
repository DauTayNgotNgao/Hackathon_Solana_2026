# Authority Guard (Phần 3a)

Program on-chain giữ upgrade/mint authority thay dự án. Lệnh của operator (khoá Ed25519) phải chờ time lock;
guardian dùng Falcon-512 qua Blueshift Vector có thể huỷ lệnh hoặc bật lockdown; đủ toàn bộ guardian thì đi đường nhanh.

Trạng thái: có spec, chưa có code. Phát triển trên branch `dev/guard-console`.

- Spec: `specs/authority-guard/spec.md`, `plan.md`, `tasks.md`. Bắt đầu từ Đợt 0 (kiểm chứng Vector, compute, CPI).
- Công nghệ: Rust, Anchor, test bằng LiteSVM.
- **Chưa audit. Không dùng trên mainnet.**
- Quy tắc cho AI: `programs/authority-guard/CLAUDE.md`.
