# Scanner: tiến độ và cách kiểm tra

[Đặc tả](spec.md) · [Thiết kế](plan.md)

## Việc theo kế hoạch (1–6 bắt buộc)

- [x] 1 Chặn kết quả sai: chỉ có TVL thì không xếp Đỏ — `step5_report.py`, `test_ac43_orca_old_program…`
- [x] 2 Đo vault theo program — `step3m_vaults.py`, `cases.py`, `db.py`
- [x] 3 Tách "khó chiếm" và "ảnh hưởng" — `step5_report.py`, `docs/data-contract.md` (v2)
- [x] 4 Kiểm chứng tự động — `validate_case.py`, `tests/test_cases.py`
- [ ] 5 Xuất dữ liệu thật và gộp vào main — Scanner đã xuất `program_risk.json` v2; **MCP và Console cần đọc v2**
- [x] 6 Báo cáo cho từng protocol — `case_report.py` (Hưng nối với demo Guard)
- [x] 7 Đọc security.txt — `step3f_bytecode.py`, `security_txt.py`
- [x] 8 Solscan đo và đối chiếu — `step3l_solscan.py`
- [ ] Chạy `run_v2.bat` trên máy mạnh (Raydium trước nếu thiếu credit), ghi credit và CU
- [ ] Chốt mốc 80–110% sau khi đo Raydium
- [ ] Gửi `cases/*.html` cho đội Raydium / Orca, rồi mới đăng X

## Đối chiếu với test

- AC1, AC2 — `test_load_demo_fixture.py`
- AC9, AC16, AC17, AC40 — `test_query_risk.py`
- AC13, AC20–AC27 — `test_keygraph.py`
- AC30–AC44 — `test_scanner_v2.py`
- AC45, kiểm chứng, báo cáo case — `test_cases.py`

Chạy từ `scanner/`: `..\.venv\Scripts\python -m unittest discover -s tests -v` (không gọi mạng).
