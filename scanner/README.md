# Scanner và AI (Phần 1)

Bản đồ khoá → quyền → tiền trên Solana, xếp hạng rủi ro lượng tử theo số khoá Ed25519 phải phá.

## Case study Raydium và Orca (31/12/2026, theo góp ý mentor)

Đặc tả: [specs/scanner/spec.md](../specs/scanner/spec.md). Scanner trả lời đúng một câu hỏi: **khoá nào điều khiển program
này, và nếu khoá đó bị giả thì bao nhiêu tiền thực sự bị ảnh hưởng.**

- Mỗi quyền có hai kết quả riêng: **khó chiếm** (số chữ ký Ed25519, thời gian chờ, config authority, người ký Falcon) và
  **ảnh hưởng** (`v_direct`: tiền trong vault do PDA của chính program ký, đọc bằng RPC kèm slot).
- Ba mức tin cậy: measured (độ phủ 80–110% TVL), partial ("ít nhất X"), upper_bound ("chưa đo", không bao giờ Đỏ).
- Mint: vốn hoá chỉ là bối cảnh. Freeze: không quy ra tiền.
- Đỏ: từ 1 triệu USD đã đo, và khoá là ví đơn hoặc multisig chờ dưới 24 giờ.

Cần trong `local\secrets\.env` trên máy mạnh: `SOLSCAN_API_KEY=...` (gói Complimentary: 150 triệu CU/tháng, 1.000 lượt/phút).
Kiểm tra key một lần: `..\.venv\Scripts\python -m demo.solscan_check` (~500 CU).

Chạy: bấm đúp `scanner\scripts\run_v2.bat` (cần dữ liệu bước 1–4). Chỉ Raydium: `set CASES=raydium` rồi chạy.
Thứ tự: test → step3f_bytecode → step3m_vaults → step3c_keys → step3j_pda → step3c_keys → step3j_pda → step3n_dao →
step3m_vaults → step3l_solscan → validate_case → step5_report → validate_case → case_report → stats_report.

Kết quả trong `local\data\`: `cases\raydium.html`, `cases\orca.html` (báo cáo gửi developer), `validation.csv`,
`vault_crosscheck.csv`, `program_risk.json` (phiên bản 2), `protocol_exposure.json`, `risk_scores.csv`, `key_scores.csv`,
`report.html`, `stats.json`.

Tuỳ chọn: `VAULT_MIN_POOLS` (3), `VAULT_MINT_MIN_USD` (10000), `CASE_EXTRA_MINTS`, `SECOND_RPC_URL`
(mặc định RPC công khai của Solana), `COVERAGE_MEASURED_MIN` / `MAX` (0.8 / 1.1), `SOLSCAN_RPM` (600).
`demo.custody_all` (đo toàn hệ sinh thái qua Solscan) vẫn còn nhưng không nằm trong luồng case study.

## Vị trí

| Đường dẫn | Nội dung |
| --- | --- |
| `scanner/demo/` | Pipeline Python: bước 1 → 5 (package `demo`) |
| `scanner/scripts/` | File `.bat` / `.ps1` chạy nhanh trên Windows |
| `scanner/tests/` | Test (`unittest`), chạy từ `scanner/`: `..\.venv\Scripts\python -m unittest discover -s tests -v` |
| `scanner/requirements*.txt` | Thư viện Python |
| `<gốc repo>/local/` | Dữ liệu, log, model, bí mật (đọc `LOCAL_DIR` trong `.env`) |
| `<gốc repo>/.venv/` | Môi trường ảo Python |

Mọi lệnh `python -m demo.<bước>` chạy **từ thư mục `scanner/`**. Dữ liệu vẫn ghi vào `local/` ở gốc repo như trước khi tái cấu trúc,
nên dữ liệu và `local/secrets/.env` đã có không phải chuyển đi đâu.

Đường dẫn không viết cứng trong code: mọi script đọc `LOCAL_DIR` trong file `.env` để biết chỗ ghi dữ liệu, backup, log, model.

Dung lượng: mục tiêu dưới 25 GB, cảnh báo ở 40 GB, tự dừng ở 50 GB.

## Chạy demo (máy mạnh, chạy tay một lần)

Dùng Python 3.14 trên Windows x64. Từ gốc repo, mở PowerShell và tạo môi trường ảo mới:

```powershell
cd scanner
py -3.14 -m venv ..\.venv
..\.venv\Scripts\python -m pip install --only-binary=:all: -r requirements.txt
..\.venv\Scripts\python -m pip check
```

Tạo thư mục `local\` và file `local\secrets\.env`: bấm đúp `scanner\scripts\setup_local.bat`, rồi dán Helius key vào Notepad vừa mở và lưu lại. File `.env` chỉ nằm trên máy, không lên GitHub.

Sau đó, vẫn trong thư mục `scanner\`:

```powershell
..\.venv\Scripts\python -m demo.step2_defillama   # 100 dự án + địa chỉ trong adapter, không tốn credit
..\.venv\Scripts\python -m demo.step1_programdata # quét header ProgramData, vài trăm credit
..\.venv\Scripts\python -m demo.status            # số bản ghi, credit, dung lượng
..\.venv\Scripts\python -m demo.step3a_seeds      # địa chỉ nào trong adapter là program thật
..\.venv\Scripts\python -m demo.step3i_verified   # thêm nhãn từ OtterSec Verified Builds (repo GitHub), 0 credit
..\.venv\Scripts\python -m demo.step3k_docs       # địa chỉ program trong tài liệu chính thức, LLM local qua Ollama
..\.venv\Scripts\python -m demo.step3d_mints      # quyền trên token + giá (chạy trước 3c)
..\.venv\Scripts\python -m demo.step3e_stakepools # pool LST trong program stake pool dùng chung (chạy trước 3c)
..\.venv\Scripts\python -m demo.step3b_programs   # chọn ~3.000 program, ví deploy, IDL (~6.000 credit)
..\.venv\Scripts\python -m demo.step3c_keys       # phân loại khoá: ví thường, Squads, PDA
..\.venv\Scripts\python -m demo.step3j_pda        # PDA -> program sinh ra nó (~6 credit / PDA), rồi chạy lại step3c
```

Sau bước 3:

```powershell
..\.venv\Scripts\python -m demo.export_gold      # xuất 50 program để đội kiểm tra tay
..\.venv\Scripts\python -m demo.step3f_bytecode  # chữ ký bytecode (deploy lại / fork), ~300 credit
..\.venv\Scripts\python -m demo.step3g_history   # ví đã ký upgrade, ~16.000 credit (MAX_UPGRADE_TX=5)
..\.venv\Scripts\python -m demo.step3h_cpi       # đồ thị CPI từ 200 block mẫu, ~200 credit
..\.venv\Scripts\python -m demo.step4_ml         # gán nhãn dự án: luật + đồ thị + LightGBM (0 credit)
# tuỳ chọn, để có ngữ nghĩa IDL bằng mô hình ngôn ngữ thay cho TF-IDF:
# ..\.venv\Scripts\pip install -r requirements-semantic.txt
..\.venv\Scripts\python -m demo.step5_report     # chấm điểm, xuất local\data\report.html (0 credit)
```

Khi đội đã điền `local\data\gold_labels.csv`, chạy lại step4 và step5 để báo cáo có thêm độ chính xác trên tập chuẩn.

Xác nhận nhãn "vua": mở `local\data\review_vua.csv` (dự án TVL lớn ở trên), điền cột `dung` = y/n, sai thì ghi slug đúng vào `du_an_dung`.
Chạy lại step4: các dòng đã điền được gộp vào `local\data\confirmed_labels.csv`, thành nhãn "cao" và thành dữ liệu huấn luyện.
`gold_labels.csv` chỉ dùng để chấm, không đưa vào huấn luyện.

Thứ tự bước 3 là 3a → 3d → 3e → 3b → 3c. Bước 3b chạy lâu nhất (khoảng 15–30 phút) và chạy lại được: program đã xong sẽ bỏ qua.

Không muốn gõ lệnh: bấm đúp lần lượt `scanner\scripts\demo_0_install.bat`, `demo_1_defillama.bat`, `demo_2_programdata.bat`, `demo_status.bat`.

Muốn chạy thử nhỏ trước: đặt `SAMPLE_LIMIT=100` trong `.env`, chạy xong thì đặt lại `SAMPLE_LIMIT=0`.


## Sửa theo danh sách Phần 1 (11/12/2026)

`scanner\scripts\run_fixes.bat` chạy test rồi các bước đã sửa trên dữ liệu có sẵn. Test riêng (trong `scanner\`): `..\.venv\Scripts\python -m unittest discover -s tests -v`.

- Ollama (tuỳ chọn, cho step3k): cài từ ollama.com, rồi `ollama pull qwen2.5:7b-instruct` (khoảng 4,7 GB).
- Tập chuẩn do người dán: `..\.venv\Scripts\python -m demo.export_gold` -> copy `gold_template_A.csv`, `gold_template_B.csv` thành
  `gold_A.csv`, `gold_B.csv`, hai người dán độc lập (mỗi dòng một link bằng chứng) -> `..\.venv\Scripts\python -m demo.gold_merge`
  -> người thứ ba điền `quyet_dinh` trong `gold_conflicts.csv` -> chạy lại `gold_merge`, rồi step4, step5.
- Ablation (AI đóng góp bao nhiêu): `..\.venv\Scripts\python -m demo.ablation` -> `metrics_ablation.json`.
