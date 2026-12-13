# Quy tắc riêng cho `scanner/`

Bổ sung cho `CLAUDE.md` ở gốc repo.

- Chạy lệnh từ thư mục `scanner/`: `..\.venv\Scripts\python -m demo.<bước>` (Windows) hoặc `../.venv/bin/python -m demo.<bước>`.
- Test: từ `scanner/`, `..\.venv\Scripts\python -m unittest discover -s tests -v`.
- Dữ liệu ghi vào `LOCAL_DIR` ở gốc repo (mặc định `<repo>/local`), không tạo `scanner/local/`.
- Tìm ví deploy qua account ProgramData, không qua program ID.
- Bytecode tải về để tính MinHash rồi xoá ngay. Không lưu block thô; chỉ lưu số lần các cặp program cùng xuất hiện.
- Đổi cột của `risk_scores.csv` hay file xuất cho Console/MCP thì cập nhật `docs/data-contract.md` trong cùng PR.
- Kiểm tra tay để làm tập chuẩn phải do người làm; AI không tự điền nhãn vào `gold_labels.csv` hay `review_vua.csv`.
