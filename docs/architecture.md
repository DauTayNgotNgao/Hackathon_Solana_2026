# Kiến trúc

## Các phần và dữ liệu đi giữa chúng

```
                 Helius RPC (Free) · DefiLlama · OtterSec verified builds
                                   │
                                   ▼
                         ┌───────────────────┐
                         │ 1. Scanner và AI  │  scanner/
                         └─────────┬─────────┘
                                   │  file kết quả (local/data/*.csv, *.json)
                 ┌─────────────────┼──────────────────┐
                 ▼                 ▼                  ▼
        ┌────────────────┐ ┌────────────────┐  (sau này: Watcher
        │ 2a. MCP gateway│ │ 3b. Console    │   chế độ công khai)
        └────────────────┘ └───────┬────────┘
                                   │ giao dịch do người dùng ký
                                   ▼
                         ┌───────────────────┐       ┌──────────────────┐
                         │ 3a. Authority     │◄──────│ 2b. Guard Watcher│
                         │     Guard program │ đọc   └──────────────────┘
                         └─────────┬─────────┘ account
                                   │ CPI (Authority PDA ký thay)
                                   ▼
                      BPF Upgradeable Loader · SPL Token · Token-2022

        Guardian Falcon-512 → Blueshift Vector → Authority Guard
```

## Ranh giới giữa các phần

| Từ | Đến | Qua cái gì | Định nghĩa ở đâu | Trạng thái |
| --- | --- | --- | --- | --- |
| Scanner | MCP, Console | File trong `local/data/` | `docs/data-contract.md` mục 1, 2 | `risk_scores.csv` đã có; JSON cho Console chưa có |
| Authority Guard | Console, Watcher | Cấu trúc account Guard, Proposal; IDL | `specs/authority-guard/plan.md` mục 2 | Bản nháp, chưa có code |
| Console | Authority Guard | Giao dịch | `specs/authority-guard/spec.md` mục 5 | Bản nháp |
| Watcher | Console | Link lockdown trong tin báo | `specs/guard-watcher/spec.md` mục 7 | Bản nháp |

Quy tắc: phần **tạo ra** dữ liệu chịu trách nhiệm giữ định dạng ổn định. Muốn đổi thì cập nhật
`docs/data-contract.md` trong cùng PR và hỏi người phụ trách phần dùng dữ liệu đó.

## Công nghệ

| Phần | Ngôn ngữ | Chạy ở đâu |
| --- | --- | --- |
| Scanner | Python 3.11+, DuckDB, LightGBM, Ollama (tuỳ chọn) | Máy của đội |
| MCP | Chưa chốt | Máy của đội |
| Watcher | TypeScript, Node 20+, SQLite | Máy của đội |
| Authority Guard | Rust, Anchor; test bằng LiteSVM | Localnet, devnet |
| Console | Next.js, TypeScript, xuất trang tĩnh | Trình duyệt; dữ liệu devnet |
