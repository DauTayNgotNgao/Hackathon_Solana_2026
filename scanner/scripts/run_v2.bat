@echo off
chcp 65001 >nul
rem Scanner theo kế hoạch sau góp ý mentor (specs/scanner): đo sâu Raydium và Orca.
rem Mỗi quyền có hai kết quả riêng: khoá khó chiếm đến đâu, và chiếm được thì bao nhiêu tiền (đo bằng RPC, có slot).
rem Cần dữ liệu bước 1-4 đã có. SOLSCAN_API_KEY trong local\secrets\.env (không có vẫn chạy, bỏ phần đối chiếu Solscan).
rem Chỉ chạy một case: set CASES=raydium (hoặc orca) trước khi bấm.
cd /d "%~dp0.."
..\.venv\Scripts\python -m unittest discover -s tests
if errorlevel 1 (
    echo Test hỏng, dừng lại.
    exit /b 1
)
for %%S in (step3f_bytecode step3m_vaults step3c_keys step3j_pda step3c_keys step3j_pda step3n_dao step3m_vaults step3l_solscan validate_case step5_report validate_case case_report stats_report) do (
    echo.
    echo ===== %%S =====
    ..\.venv\Scripts\python -m demo.%%S
    if errorlevel 1 (
        echo Dừng ở %%S. Gửi vài dòng cuối cho AI.
        exit /b 1
    )
)
echo.
echo Xong. Commit local/data: report.html, risk_scores.csv, key_scores.csv, protocol_exposure.csv, protocol_exposure.json,
echo program_risk.json, stats.json, validation.csv, validation.json, vault_crosscheck.csv, cases\raydium.html, cases\orca.html
