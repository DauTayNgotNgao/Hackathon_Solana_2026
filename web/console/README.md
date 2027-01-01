# Shorline Console (Phần 3b, trước đây là Migration Console)

Web để xem ai nắm quyền của một program, tạo Authority Guard, chuyển quyền vào Guard, diễn tập một vụ lộ khoá và phục hồi.

Hướng dẫn dùng thử từng bước, kể cả cài ví: `README.md` ở gốc repo.

**Trạng thái (30/12/2026):** chạy được trên devnet. Trang diễn tập đã chạy trọn bằng Phantom thật ở `ccc32d5`; giao diện mới
sau đó mới thử bằng ví giả của E2E. Mainnet chỉ dùng để đọc ở trang Look up.

| Trang | Làm gì |
| --- | --- |
| `/` | Giới thiệu |
| `/lookup/` | Tra program hoặc mint, chỉ đọc mainnet |
| `/guard/new/` | Tạo Guard |
| `/protect/` | Chuyển quyền vào Guard, kể cả từ vault Squads |
| `/recover/` | Lockdown, Unlock với operator mới |
| `/drill/` | Diễn tập trọn vòng, có mô phỏng 3D |

## Chạy

Cần Node.js 24. Chỉ phải cài trong thư mục này, không cần cài riêng cho `programs/authority-guard/client`.

```bash
cd web/console
npm ci
npm run dev         # http://localhost:3000
npm test            # Vitest, không cần mạng
npm run typecheck
npm run build       # trang tĩnh trong out/
npm run sync-data   # tuỳ chọn: chép LOCAL_DIR/data/program_risk.json vào public/data
```

Biến môi trường (đều công khai, nằm trong trang tĩnh; không đặt URL có api-key):
`NEXT_PUBLIC_LOOKUP_RPC` (mặc định `solana-rpc.publicnode.com`, mainnet, chỉ đọc), `NEXT_PUBLIC_ACTION_RPC` (mặc định devnet),
`NEXT_PUBLIC_RPC_BUDGET` (credit/tháng mỗi endpoint, mặc định 2000; dừng ở 80%), `NEXT_PUBLIC_SITE_URL` (địa chỉ công khai của web, dùng cho ảnh xem trước khi chia sẻ link).

### Test diễn tập (LiteSVM, chạy trong WSL/Linux)

`test/drill.e2e.test.ts` chỉ chạy khi có `DRILL_FIXTURES`, thư mục chứa `authority_guard.so` (build
`cargo build-sbf --features devnet`), `vector.so` và `falcon512.so` (từ `tests/authority-guard-falcon/build-fixtures.sh`).
LiteSVM npm không có bản Windows, nên cài `npm ci` và chạy `DRILL_FIXTURES=... npx vitest run test/drill.e2e.test.ts`
trên Linux.

### Tài khoản Vector của guardian (C11)

Trang Tạo Guard nhận file `<tên>.pub.json` của `falcon-keygen` (chỉ phần công khai), tính lại địa chỉ Vector và tạo tài
khoản nếu mạng chưa có. Lệnh `Initialize` của khoá Falcon nặng 1.309 byte nên phải gửi bằng **giao dịch v1**; nút chỉ
hiện khi ví báo hỗ trợ v1. Trang diễn tập dùng cùng cách để tạo tài khoản Vector của khoá demo.

### E2E Playwright (C10, C11)

E2E cần cài thêm thư viện của client: `npm --prefix ../../programs/authority-guard/client ci`. Web mở ở cổng 4173, đổi bằng
`E2E_PORT` và `PORT` (cùng giá trị) nếu cổng đang bận.

1. Trong WSL: `DRILL_FIXTURES=~/drill-fixtures bash e2e/start-validator.sh` (local validator, cổng 8899). Validator
   không có sẵn tài khoản Vector demo; test bấm nút tạo nó bằng giao dịch v1.
2. Ở máy chạy trình duyệt (Windows cũng được): `npx playwright install chromium` một lần, rồi
   `E2E_RPC=http://127.0.0.1:8899 npm run e2e`. Lệnh này build lại `out/` trỏ vào validator.
3. Trên devnet thật: `E2E_RPC=https://api.devnet.solana.com E2E_WALLET_FILE=<file> npm run e2e -- drill.spec.ts`.
   `<file>` là JSON `{pkcs8, publicKey}` của một ví test đã nạp SOL devnet, để ngoài repo (faucet hay chặn). Lần chạy
   28/12/2026: đạt sau 1,2 phút. Guard `JDtjxxqDRm6oUUD6Ss8TGhfCtXsmcNwySnpSBWKLgaKT` ở lockdown, đề xuất
   `9yQ7n8MXrdBHHfiCVnt3S6HMJWkZWerxr9T92845VDS4` của kẻ tấn công không thực thi được, mint authority vẫn là Authority PDA.

### Phục hồi (C12)

`/recover/?guard=<địa chỉ>`: guardian ký bằng ví bật lockdown, đề xuất Unlock kèm operator mới, duyệt và thực thi. Guardian
Falcon không ký ở trang này. Luồng và các tình huống: `specs/authority-guard/recovery.md`. Test: `e2e/recover.spec.ts`
(chỉ local validator, vì cần airdrop).

- Spec: `specs/migration-console/spec.md`, `plan.md`, `tasks.md`.
- Công nghệ: Next.js (xuất trang tĩnh), TypeScript, `@solana/kit`.
- Quy tắc cho AI: `web/console/CLAUDE.md`.
