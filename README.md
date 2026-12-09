# Quantum Exposure

Bản đồ khoá → quyền → tiền trên Solana, xếp hạng rủi ro lượng tử theo từng khoá.
Proposal đầy đủ: https://claude.ai/artifact/8JCVNtMaHAuKnCt45kXxDa

## Cấu trúc thư mục

| Thư mục | Nội dung |
| --- | --- |
| `collector/` | TypeScript: cào dữ liệu từ Helius RPC và DefiLlama |
| `ml/` | Python: đồ thị, lan nhãn, LightGBM, chấm điểm |
| `db/migrations/` | SQL tạo và cập nhật bảng Postgres |
| `mcp/` | MCP server và API chỉ đọc |
| `web/` | Next.js: trang tổng quan, bảng xếp hạng |
| `scripts/` | Lệnh `deploy`, `run`, `backup` |
| `docs/` | Ghi chú kỹ thuật |
| `local/` | Dữ liệu, backup, log, model, bí mật. **Không lên GitHub** |

## Hai máy

- **Máy viết code:** AI viết code, test với `SAMPLE_LIMIT=100`, commit, push.
- **Máy mạnh:** clone repo vào một thư mục KHÔNG nằm trong OneDrive (ví dụ `C:\Hackathon_Solana_2026`), chạy `scripts/deploy`, pipeline tự chạy 02:00 mỗi ngày.

Đường dẫn không viết cứng trong code: mọi script đọc `LOCAL_DIR` trong file `.env` để biết chỗ ghi dữ liệu, backup, log, model.

Dung lượng: mục tiêu dưới 25 GB, cảnh báo ở 40 GB, tự dừng ở 50 GB.
