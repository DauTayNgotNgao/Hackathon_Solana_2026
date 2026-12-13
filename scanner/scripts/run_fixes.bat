@echo off
chcp 65001 >nul
rem Chạy các bước đã sửa theo danh sách Phần 1 (A1-A6, B1-B5, C1, C3-C5, C7, C8) trên dữ liệu đã có.
rem Ước tính 2.000-5.000 credit Helius. Cần Ollama đang chạy cho step3k (không có thì tự dùng luật từ khoá).
cd /d "%~dp0.."
set MAX_PDA_TX=5
set N_RANDOM=5000
set MAX_DEEP=8000

..\.venv\Scripts\python -m unittest discover -s tests
if errorlevel 1 (
    echo Test hỏng, dừng lại.
    exit /b 1
)
for %%S in (step3k_docs step3d_mints step3b_programs step3c_keys step3j_pda step3c_keys step3j_pda step3c_keys step3f_bytecode step3g_history step4_ml step5_report ablation stats_report export_gold) do (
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
echo stats.json, review_vua.csv, osec_dropped.csv, docs_labels.csv, gold_template_A.csv, gold_template_B.csv, gold_groups.csv
