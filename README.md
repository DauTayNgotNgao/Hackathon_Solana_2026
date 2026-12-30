# Shorline

Bảo vệ upgrade authority và mint authority trên Solana trước khoá bị lộ và máy tính lượng tử.

Sản phẩm chính là **Authority Guard**: một program giữ quyền thay cho ví đơn. Mỗi lệnh phải chờ time lock, và các guardian
ký bằng khoá hậu lượng tử Falcon-512 có thể chặn lệnh xấu rồi khôi phục bằng khoá mới. Đi kèm là web để dùng Guard, bot
cảnh báo, scanner tìm program đang phụ thuộc vào ví đơn, và MCP gateway cho AI agent.

**Đang chạy trên devnet, chưa audit. Đừng giao quyền thật cho Guard.** Tên cũ của dự án là Quantum Exposure.

## Dùng thử web trong 10 phút

Cần [Node.js 24](https://nodejs.org) và Git. Không cần API key, không cần cài Rust hay Solana CLI.

```bash
git clone https://github.com/DauTayNgotNgao/Hackathon_Solana_2026.git
cd Hackathon_Solana_2026/web/console
npm ci
npm run dev
```

Mở http://localhost:3000. Trang giới thiệu và **Look up** xem được ngay, không cần ví.

### Chuẩn bị ví (cho Drill, Create Guard, Move authority, Recover)

1. Cài [Phantom](https://phantom.com) và **tạo ví mới để thử**. Đừng dùng ví có tiền thật.
2. Settings → Developer Settings → bật **Testnet Mode**, chọn **Solana Devnet**.
3. Xin 1 SOL devnet ở https://faucet.solana.com. Nếu faucet báo hết lượt thì đợi hoặc nhờ người trong nhóm chuyển.

### Chạy buổi diễn tập

Mở http://localhost:3000/drill/, kết nối Phantom, rồi bấm nút chính theo thứ tự:

| Nút | Ký ví? | Kết quả đúng |
| --- | --- | --- |
| Set up | Có | Guard được tạo và giữ mint authority |
| Send the attacker's proposal | Có | "Under attack", đồng hồ time lock bắt đầu chạy |
| Trigger lockdown | Không | Giáp khép lại, chim cắt đậu lên đỉnh |
| Try to execute (đợi hết khoảng 60 giây) | Không | Lệnh của kẻ tấn công bị từ chối |
| Check the mint authority | Không | "The authority is still in the Guard" |
| Propose unlock | Không | "Ready to unlock" |
| Execute unlock | Có | "A new operator is in place" |
| Try the old key | Không | "The leaked key is useless" |

Đừng tải lại trang giữa chừng, vì trang sẽ quên Guard đang thử. Guardian trong trang này dùng khoá demo công khai.

### Các trang khác

- **Look up:** dán địa chỉ một program hoặc mint để xem khoá nào đang nắm quyền. Chỉ đọc mainnet.
- **Create Guard:** tạo Guard của riêng mình. **Lưu lại địa chỉ Guard**, tải lại trang là mất.
- **Move authority:** chuyển quyền của một program hoặc mint devnet vào Guard.
- **Recover:** dán địa chỉ Guard để xem trạng thái. Guardian dùng ví thường bấm lockdown và Unlock ở đây; guardian Falcon
  ký bằng CLI `programs/authority-guard/tools/falcon-guardian`.

### Khi gặp lỗi

| Hiện tượng | Cách xử lý |
| --- | --- |
| "No devnet wallet found" | Cài Phantom rồi tải lại trang. MetaMask chưa được thử với web này |
| Ví báo đang ở mainnet | Từ chối ký, bật lại Testnet Mode |
| Lockdown hoặc Unlock báo chữ ký hết hạn | Bấm lại nút đó |
| Hình đứng yên | Windows: Settings → Accessibility → Visual effects → bật Animation effects |
| PowerShell chặn `npm.ps1` | Dùng `npm.cmd ci` và `npm.cmd run dev`, hoặc mở Command Prompt |
| "No Scanner data yet" | Bình thường: web đọc thẳng từ chain khi chưa có dữ liệu Scanner |

## Thử các phần khác

Các lệnh dưới chạy từ gốc repo, không cần mạng Solana, không tốn credit Helius.

```bash
# MCP gateway: tra rủi ro một program bằng dữ liệu mẫu
npm --prefix mcp ci
npm --prefix mcp run demo

# Guard Watcher: ba kịch bản cảnh báo với RPC giả
npm --prefix watcher ci
npm --prefix watcher test -- -t "demo offline"
```

- **Watcher với Guard thật, Telegram và Discord:** `watcher/README.md`.
- **Build và test Authority Guard** (cần WSL hoặc Linux): `programs/authority-guard/README.md`.
- **Scanner:** code và cách chạy ở branch `dev/scanner`.

## Các phần của dự án

| Phần | Thư mục | Làm gì | Branch phát triển |
| --- | --- | --- | --- |
| 1. Scanner và AI | `scanner/` | Cào dữ liệu on-chain, phân loại khoá, gán nhãn dự án bằng ML, chấm rủi ro | `dev/scanner` |
| 2a. MCP gateway | `mcp/` | Cho AI agent hỏi dữ liệu rủi ro qua MCP, thu phí bằng x402 | `dev/mcp-watcher` |
| 2b. Guard Watcher | `watcher/` | Bot theo dõi Authority Guard, báo động khi có đề xuất lạ | `feat/watcher-*` |
| 3a. Authority Guard | `programs/authority-guard/` | Program on-chain giữ quyền, có time lock và guardian Falcon | `feat/guard-*` |
| 3b. Shorline Console | `web/console/` | Web để tra quyền, tạo Guard, chuyển quyền, diễn tập và phục hồi | `feat/console-*` |

Proposal ban đầu: https://claude.ai/artifact/8JCVNtMaHAuKnCt45kXxDa

Cách các phần nối với nhau: xem `docs/architecture.md`. Định dạng dữ liệu trao đổi giữa các phần: `docs/data-contract.md`.

## Cấu trúc thư mục

```
.
├── scanner/                 Phần 1 (Python)
├── mcp/                     Phần 2a
├── watcher/                 Phần 2b (TypeScript)
├── programs/authority-guard Phần 3a (Rust, Anchor)
├── web/console/             Phần 3b (Next.js)
├── specs/                   Đặc tả theo kiểu spec-driven: spec.md, plan.md, tasks.md cho từng phần
├── docs/                    Kiến trúc, hợp đồng dữ liệu, ghi chú kỹ thuật
├── local/                   Dữ liệu, log, model, bí mật trên từng máy. Không lên GitHub (trừ vài file kết quả nhỏ)
├── CLAUDE.md                Quy tắc cho AI, áp dụng toàn repo
└── CONTRIBUTING.md          Cách làm việc với branch, commit, PR
```

Mỗi thư mục phần có `README.md` (cách chạy) và `CLAUDE.md` (quy tắc riêng cho AI).

## Bắt đầu phát triển

1. Đọc `CONTRIBUTING.md`.
2. Tạo branch từ `main`: `git checkout -b feat/<phần>-<việc>`. Scanner làm trên `dev/scanner`.
3. Đọc spec của phần mình trong `specs/`, rồi `README.md` trong thư mục phần đó.
4. Bí mật (API key, token) đặt trong `local/secrets/.env`, tạo từ `.env.example`. Không commit.

## Quy tắc chung

- Chi phí mục tiêu: 0 USD. Helius gói Free, luôn đếm credit, dừng ở 80%.
- Không push thẳng lên `main`. Mọi thay đổi vào `main` qua Pull Request có người khác đọc.
- Không commit `local/` (trừ các file kết quả được liệt kê trong `.gitignore`), `.env`, key, token.
