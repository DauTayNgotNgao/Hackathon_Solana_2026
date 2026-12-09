# Quy tắc cho AI làm việc trong repo này

## Dự án
Quantum Exposure: cào dữ liệu on-chain Solana, lập bản đồ khoá → quyền → tiền, gán nhãn dự án bằng ML,
xếp hạng rủi ro lượng tử. Proposal: https://claude.ai/artifact/8JCVNtMaHAuKnCt45kXxDa

## Ranh giới
- Chỉ làm việc trong thư mục repo này.
- KHÔNG đọc, in ra hay sửa bất cứ thứ gì trong `local/secrets/` hoặc file `.env` thật.
- KHÔNG commit thư mục `local/`, file `.env`, key, token, dữ liệu.
- KHÔNG push lên GitHub; người trong đội đọc diff rồi tự push.
- KHÔNG chạy lệnh deploy hay lệnh trên máy mạnh.

## Chi phí: mục tiêu 0 USD
- Helius gói Free, 1 triệu credit/tháng. Luôn đếm credit; dừng ở 80%.
- Dùng `getProgramAccountsV2` (1 credit/trang), KHÔNG dùng `getProgramAccounts` bản cũ (10 credit).
- Dùng `dataSlice` để chỉ lấy header; dùng `getMultipleAccounts` theo lô 100.
- KHÔNG dùng Enhanced Transactions (100 credit) hay tạo webhook (100 credit).
- Tìm ví deploy qua account ProgramData, không qua program ID.
- Không gọi API trả phí. LLM chỉ chạy local qua Ollama.

## Dung lượng: tiết kiệm tối đa
- Mọi dữ liệu ghi vào thư mục `LOCAL_DIR` (mặc định `./local`); không viết cứng đường dẫn tuyệt đối. Bytecode tải về để tính MinHash rồi xoá ngay.
- Không lưu block thô; chỉ lưu số lần các cặp program cùng xuất hiện.

## Cách làm mỗi việc
1. Viết code kèm test.
2. Chạy test với `SAMPLE_LIMIT=100` hoặc trên devnet.
3. Báo lại: đã đổi gì, đã chạy lệnh gì, kết quả, số credit đã dùng.

## Nguyên tắc chấm điểm
- Risk = V · k_pq · k_active. Không dùng ML để chấm rủi ro.
- ML chỉ gán program → dự án. Bằng chứng mạnh (Adapters, domain chính thức, verified build) là luật, không phải feature.
