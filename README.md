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

## Chạy demo (máy mạnh, chạy tay một lần)

Lần đầu, trong PowerShell tại thư mục repo:

```powershell
python -m venv .venv
.venv\Scripts\python -m pip install -r requirements.txt
```

Tạo thư mục `local\` và file `local\secrets\.env`: bấm đúp `scripts\setup_local.bat`, rồi dán Helius key vào Notepad vừa mở và lưu lại. File `.env` chỉ nằm trên máy, không lên GitHub.

Sau đó:

```powershell
.venv\Scripts\python -m demo.step2_defillama   # 100 dự án + địa chỉ trong adapter, không tốn credit
.venv\Scripts\python -m demo.step1_programdata # quét header ProgramData, vài trăm credit
.venv\Scripts\python -m demo.status            # số bản ghi, credit, dung lượng
```

Không muốn gõ lệnh: bấm đúp lần lượt `scripts\demo_0_install.bat`, `demo_1_defillama.bat`, `demo_2_programdata.bat`, `demo_status.bat`.

Muốn chạy thử nhỏ trước: đặt `SAMPLE_LIMIT=100` trong `.env`, chạy xong thì đặt lại `SAMPLE_LIMIT=0`.
