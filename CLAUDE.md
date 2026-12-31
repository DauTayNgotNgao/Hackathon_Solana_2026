# Quy tắc cho AI làm việc trong repo này

## Dự án
Quantum Exposure: cào dữ liệu on-chain Solana, lập bản đồ khoá → quyền → tiền, gán nhãn dự án bằng ML,
xếp hạng rủi ro lượng tử; cùng các công cụ bảo vệ (Authority Guard, Migration Console, Guard Watcher) và MCP gateway.
Proposal: https://claude.ai/artifact/8JCVNtMaHAuKnCt45kXxDa

## Repo gồm nhiều phần
- Mỗi phần nằm trong một thư mục riêng: `scanner/`, `mcp/`, `watcher/`, `programs/authority-guard/`, `web/console/`.
- Trước khi làm việc trong một thư mục, đọc `CLAUDE.md` và `README.md` của thư mục đó. Quy tắc ở thư mục con bổ sung cho file này, không thay thế.
- Chỉ sửa file trong thư mục của phần đang làm. Muốn sửa phần khác, hoặc sửa `docs/data-contract.md`, thì nói rõ trong báo cáo để người phụ trách phần đó duyệt.
- Việc lớn: viết hoặc cập nhật spec trong `specs/<phần>/` (spec.md, plan.md, tasks.md) trước khi viết code.

## Ranh giới
- Chỉ làm việc trong thư mục repo này.
- KHÔNG đọc, in ra hay sửa bất cứ thứ gì trong `local/secrets/` hoặc file `.env` thật.
- KHÔNG commit thư mục `local/` (trừ các file kết quả mà `.gitignore` cho phép), file `.env`, key, token.
- KHÔNG push lên GitHub; người trong đội đọc diff rồi tự push.
- KHÔNG commit thẳng lên `main`. Làm trên branch `dev/<phần>` hoặc `feat/<phần>-<việc>`.
- KHÔNG chạy lệnh deploy (kể cả deploy program lên devnet) hay lệnh trên máy mạnh.

## Chi phí: mục tiêu 0 USD
- Helius gói Free, 1 triệu credit/tháng, dùng chung cho cả đội. Luôn đếm credit; dừng ở 80%.
- Dùng `getProgramAccountsV2` (1 credit/trang), KHÔNG dùng `getProgramAccounts` bản cũ (10 credit).
- Dùng `dataSlice` để chỉ lấy phần cần; dùng `getMultipleAccounts` theo lô 100.
- KHÔNG dùng Enhanced Transactions (100 credit) hay tạo webhook (100 credit).
- Không gọi API trả phí. LLM chỉ chạy local qua Ollama.

## Dung lượng: tiết kiệm tối đa
- Mọi dữ liệu ghi vào thư mục `LOCAL_DIR` (mặc định `./local` ở gốc repo); không viết cứng đường dẫn tuyệt đối.

## Cách làm mỗi việc
1. Viết code kèm test.
2. Chạy test với `SAMPLE_LIMIT=100`, trên devnet hoặc localnet.
3. Báo lại: đã đổi gì, đã chạy lệnh gì, kết quả, số credit đã dùng.

## Nguyên tắc chấm điểm
- Mỗi quyền có hai kết quả riêng, không nhân thành một điểm: khoá khó chiếm đến đâu (số chữ ký Ed25519, thời gian chờ, người ký hậu lượng tử) và chiếm được thì bao nhiêu tiền (v_direct đo bằng RPC trong vault do PDA của chính program ký). Chỉ có TVL dự án thì không xếp Đỏ. Xem `specs/scanner/spec.md`. Không dùng ML để chấm rủi ro.
- ML chỉ gán program → dự án. Bằng chứng mạnh (Adapters, domain chính thức, verified build) là luật, không phải feature.
