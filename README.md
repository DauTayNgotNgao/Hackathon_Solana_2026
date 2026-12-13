# Quantum Exposure

Bản đồ khoá → quyền → tiền trên Solana, xếp hạng rủi ro lượng tử, và công cụ để dự án tự bảo vệ quyền admin
bằng chữ ký hậu lượng tử Falcon-512.

Proposal: https://claude.ai/artifact/8JCVNtMaHAuKnCt45kXxDa

## Ba phần của dự án

| Phần | Thư mục | Làm gì | Branch phát triển |
| --- | --- | --- | --- |
| 1. Scanner và AI | `scanner/` | Cào dữ liệu on-chain, phân loại khoá, gán nhãn dự án bằng ML, chấm rủi ro | `dev/scanner` |
| 2a. MCP gateway | `mcp/` | Cho AI agent hỏi dữ liệu rủi ro qua MCP, thu phí bằng x402 | `dev/mcp-watcher` |
| 2b. Guard Watcher | `watcher/` | Bot theo dõi Authority Guard, báo động khi có đề xuất lạ | `dev/mcp-watcher` |
| 3a. Authority Guard | `programs/authority-guard/` | Program on-chain giữ quyền, có time lock và guardian Falcon | `dev/guard-console` |
| 3b. Migration Console | `web/console/` | Web để dự án tra rủi ro và chuyển quyền vào Guard | `dev/guard-console` |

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

## Bắt đầu

1. Đọc `CONTRIBUTING.md`.
2. Chuyển sang branch của phần mình: `git checkout dev/<phần>`.
3. Đọc spec của phần mình trong `specs/`, rồi `README.md` trong thư mục phần đó.
4. Bí mật (API key, token) đặt trong `local/secrets/.env`, tạo từ `.env.example`. Không commit.

## Quy tắc chung

- Chi phí mục tiêu: 0 USD. Helius gói Free, luôn đếm credit, dừng ở 80%.
- Không push thẳng lên `main`. Mọi thay đổi vào `main` qua Pull Request có người khác đọc.
- Không commit `local/` (trừ các file kết quả được liệt kê trong `.gitignore`), `.env`, key, token.
