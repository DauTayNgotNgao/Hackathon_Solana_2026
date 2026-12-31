@echo off
chcp 65001 >nul
rem Chạy dữ liệu lớn: 500 dự án, ~8.000 program xử lý sâu, 1.000 block CPI.
rem Ước tính ~50.000 credit Helius (gói Free 1.000.000/tháng), 2-3 giờ, DuckDB tăng thêm < 1 GB.
rem Các bước 3b, 3f, 3g bỏ qua program đã xử lý, nên chạy lại sau khi dừng giữa chừng không tốn lại credit.
cd /d "%~dp0.."
set TOP_PROTOCOLS=500
set N_RANDOM=5000
set MAX_DEEP=8000
set MAX_SIG_PAGES=5
set MAX_UPGRADE_TX=5
set N_BLOCKS=1000
set BLOCK_STEP=1000

for %%S in (step2_defillama step1_programdata step3a_seeds step3i_verified step3k_docs step3d_mints step3e_stakepools step3b_programs step3c_keys step3j_pda step3c_keys step3j_pda step3c_keys step3f_bytecode step3g_history step3h_cpi step4_ml step5_report) do (
    echo.
    echo ===== %%S =====
    ..\.venv\Scripts\python -m demo.%%S
    if errorlevel 1 (
        echo Dừng ở %%S. Sửa lỗi rồi chạy lại file này, các bước trước sẽ không tốn lại nhiều credit.
        exit /b 1
    )
)
echo.
echo Xong. Commit local/data/metrics.json, report.html, risk_scores.csv, review_vua.csv bằng GitHub Desktop.
