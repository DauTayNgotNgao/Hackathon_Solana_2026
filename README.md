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
.venv\Scripts\python -m demo.step3a_seeds      # địa chỉ nào trong adapter là program thật
.venv\Scripts\python -m demo.step3d_mints      # quyền trên token + giá (chạy trước 3c)
.venv\Scripts\python -m demo.step3e_stakepools # pool LST trong program stake pool dùng chung (chạy trước 3c)
.venv\Scripts\python -m demo.step3b_programs   # chọn ~3.000 program, ví deploy, IDL (~6.000 credit)
.venv\Scripts\python -m demo.step3c_keys       # phân loại khoá: ví thường, Squads, PDA
```

Sau bước 3:

```powershell
.venv\Scripts\python -m demo.export_gold      # xuất 50 program để đội kiểm tra tay
.venv\Scripts\python -m demo.step4_ml         # gán nhãn dự án: luật + đồ thị + LightGBM (0 credit)
.venv\Scripts\python -m demo.step5_report     # chấm điểm, xuất local\data\report.html (0 credit)
```

Khi đội đã điền `local\data\gold_labels.csv`, chạy lại step4 và step5 để báo cáo có thêm độ chính xác trên tập chuẩn.

Thứ tự bước 3 là 3a → 3d → 3e → 3b → 3c. Bước 3b chạy lâu nhất (khoảng 15–30 phút) và chạy lại được: program đã xong sẽ bỏ qua.

Không muốn gõ lệnh: bấm đúp lần lượt `scripts\demo_0_install.bat`, `demo_1_defillama.bat`, `demo_2_programdata.bat`, `demo_status.bat`.

Muốn chạy thử nhỏ trước: đặt `SAMPLE_LIMIT=100` trong `.env`, chạy xong thì đặt lại `SAMPLE_LIMIT=0`.
