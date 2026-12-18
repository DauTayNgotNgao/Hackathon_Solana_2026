# Migration Console (Phần 3b)

Web để chủ dự án tra rủi ro của mình (dữ liệu Scanner), tạo Authority Guard, chuyển quyền vào Guard an toàn,
và diễn tập lockdown trên devnet.

Trạng thái: C2–C8 xong (tra cứu, kết nối ví, tạo Guard, chuyển quyền có xác nhận 4 ký tự, đọc lại chain, đề xuất qua vault Squads). Còn C9–C10.
Chưa chạy với ví thật: cần Authority Guard đã deploy lên devnet (người trong đội làm).

## Chạy

```bash
cd web/console
npm install
npm run sync-data   # chép LOCAL_DIR/data/program_risk.json vào public/data (không có thì bỏ qua)
npm run dev         # http://localhost:3000
npm test            # Vitest, không cần mạng
npm run build       # trang tĩnh trong out/
```

Biến môi trường (đều công khai, nằm trong trang tĩnh; không đặt URL có api-key):
`NEXT_PUBLIC_LOOKUP_RPC` (mặc định mainnet công khai, chỉ đọc), `NEXT_PUBLIC_ACTION_RPC` (mặc định devnet),
`NEXT_PUBLIC_RPC_BUDGET` (credit/tháng mỗi endpoint, mặc định 2000; dừng ở 80%).

- Spec: `specs/migration-console/spec.md`, `plan.md`, `tasks.md`. Việc C1–C3 làm được trước khi có program.
- Công nghệ: Next.js (xuất trang tĩnh), TypeScript, `@solana/kit`.
- Quy tắc cho AI: `web/console/CLAUDE.md`.
