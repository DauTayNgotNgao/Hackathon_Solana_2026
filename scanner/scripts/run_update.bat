@echo off
chcp 65001 >nul
rem Chạy lại sau bản sửa ngày 12/12: khôi phục tập xử lý sâu (~5.800 program, phần đã có không tốn lại credit),
rem tìm lại program điều khiển PDA (bỏ loader/system), nhận DAO tự deploy governance, đọc Goki, rồi chấm lại.
rem KHÔNG chạy lại export_gold: giữ gold_template_A/B đã xuất để đội dán.
cd /d "%~dp0.."
set N_RANDOM=5000
set MAX_DEEP=8000
..\.venv\Scripts\python -m unittest discover -s tests
if errorlevel 1 (
    echo Test hỏng, dừng lại.
    exit /b 1
)
for %%S in (step3b_programs step3c_keys step3j_pda step3c_keys step3j_pda step3c_keys step3f_bytecode step3g_history step4_ml step5_report ablation stats_report) do (
    echo.
    echo ===== %%S =====
    ..\.venv\Scripts\python -m demo.%%S
    if errorlevel 1 (
        echo Dừng ở %%S. Gửi vài dòng cuối cho AI.
        exit /b 1
    )
)
echo.
echo Xong. Commit local/data: metrics.json, metrics_ablation.json, report.html, risk_scores.csv, key_scores.csv,
echo stats.json, review_vua.csv, osec_dropped.csv
