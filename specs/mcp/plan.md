# Thiết kế MCP Gateway

[Xem đặc tả và AC](spec.md) và [các bước triển khai](tasks.md). Đây là thiết kế MVP đề xuất.

## Luồng chạy

```text
Local
Client MCP stdio → check_program_risk → query chỉ đọc → CSV tạm

Tích hợp devnet
Agent → MCP HTTP → lớp x402 USDC devnet → check_program_risk → query chỉ đọc → JSON v1
                         ↳ HTTP 402 kèm điều khoản
                         ↳ Agent gửi lại bằng chứng thanh toán → lớp x402 xác minh
```

Lớp query kiểm tra program ID, đọc đúng nguồn cấu hình và chuẩn hóa trạng thái, bản ghi và bằng chứng. Bộ đọc CSV xử lý UTF-8 có hoặc không có BOM, kiểm tra header và phân biệt cột tùy chọn vắng với dữ liệu sai cấu trúc. Giá trị trống được biểu diễn bằng `null`. Bộ đọc JSON kiểm tra phiên bản 1, metadata và ánh xạ `programs`, rồi đọc mục theo program ID. Khi đã chọn JSON v1, file thiếu hoặc hỏng trả lỗi tương ứng ngay tại nguồn đó.

Lớp MCP công bố một tool với đầu vào duy nhất `program_id`. Cả stdio và HTTP dùng cùng query. HTTP kiểm tra đầu vào và tình trạng nguồn trước khi phát yêu cầu thanh toán. Lớp x402 quản lý giá, điều khoản, xác minh và kết quả thanh toán. Chỉ client hoặc hạ tầng thanh toán đã được nhóm phê duyệt tham gia ký hoặc quyết toán trên devnet. Gateway và lớp query chỉ đọc. Kiểm thử trong repo dùng fixture, client và facilitator giả với điều khoản mẫu, không ký hoặc chuyển tiền thật. Giá stdio là 0 USD. Mint USDC devnet đã đối chiếu với Circle. Giá x402, tài khoản nhận và facilitator chờ nhóm chốt.

## M1 — Reader CSV và truy vấn

Dùng npm trong `mcp/`, TypeScript strict, Vitest và bộ phân tích CSV `csv-parse`. Đường dẫn mặc định được tính từ vị trí module. Nếu `LOCAL_DIR` tương đối, diễn giải từ gốc repo của module để lệnh chạy tại repo root và `mcp/` đọc cùng nguồn. Reader giữ thông tin bằng chứng đã có, kể cả `project`, `key` và `pubkey` riêng biệt. Adapter demo nhận các cột lịch sử `threshold`, `n_members` và `time_lock_s` theo hợp đồng tại mốc repo, ưu tiên trường hiện hành khi cả hai cùng có giá trị. Trạng thái PQ chỉ dùng cột `pq_status` được cung cấp trực tiếp. Đối chiếu ánh xạ sản xuất sau migration thuộc AC4.

Smoke test đọc luồng tối đa 100 bản ghi dữ liệu từ file có sẵn, chỉ báo số dòng và tình trạng đọc. Phân trang hoạt động trên danh sách kết quả đã lọc trong bộ nhớ để thứ tự và các dòng trùng được giữ giữa các trang. M1 triển khai reader CSV. JSON v1 vẫn là đích tích hợp cần xác minh khi có snapshot và schema Scanner bàn giao.

## M2 — Stdio

Dùng SDK TypeScript cho cả client và server. Kiểm tra đúng một tham số trước khi đọc CSV qua query M1. Đóng server khi client kết thúc stdin. Demo tự chọn target upgrade từ fixture. HTTP và x402 tắt khi chưa có verifier.

## M3 — Tích hợp thử

SDK Streamable HTTP chạy stateless tại 127.0.0.1 trên cổng ngẫu nhiên. Mỗi request có server riêng. Kiểm tra ID và đọc một lần vào bộ nhớ trước bước x402. Dùng chính kết quả đó sau khi verify và settle thành công. Kiểm tra header transport trước thanh toán. Từ chối batch và chỉ cho phép các phương thức đã đăng ký. Verifier giả do test cung cấp, dùng bằng chứng một lần. Dùng @x402/core 2.34.0 cho ba header Base64 JSON PAYMENT-REQUIRED, PAYMENT-SIGNATURE và PAYMENT-RESPONSE theo [x402 v2](https://docs.x402.org/core-concepts/http-402). Giá mẫu 1000 đơn vị nhỏ nhất chỉ dùng trong fixture. Theo exact SVM, dùng extra.feePayer và memo gắn program, payload.transaction là Base64 giả. Client ngoài Gateway ký trong demo thật. Facilitator kiểm tra giao dịch, memo, điều khoản, hạn blockhash và trả kết quả verify rồi settle. Khóa theo digest transaction trong một tiến trình trước settle, giữ khóa khi chưa rõ kết quả. Có timeout và không retry settlement. Demo devnet cần chống trùng bền vững, đối soát trạng thái, facilitator và bằng chứng riêng.

## Bàn giao Scanner sau migration

Owner Scanner bàn giao:

1. `program_risk.json` v1 mẫu, mô tả schema và ý nghĩa trạng thái, metadata nguồn, mã snapshot, slot, thời điểm và commit hoặc định danh lượt xuất khi có.
2. Từ điển trường và ánh xạ được xác nhận cho `key_type`, `m`, `n`, `time_lock_seconds`, PQ và bằng chứng. Chốt cách xử lý cột lịch sử như `threshold`, `n_members`, `time_lock_s` nếu có. MCP chỉ áp dụng ánh xạ đã được owner xác nhận.
3. Bộ program ID và kết quả chuẩn, gồm assessed, hạng Thấp, risk bằng 0, thiếu dữ liệu, ngoài snapshot và `revoked` với ProgramData khớp. Nếu dùng CSV để đối chiếu, bàn giao file từ cùng lượt xuất và một ca có nhiều dòng upgrade cho cùng program.
4. Bằng chứng và trạng thái PQ sau khi Scanner xác minh Attestation. Việc tính lại điểm và hạng thuộc Scanner.

## Đối chiếu kết quả

1. Kiểm tra phiên bản và metadata để xác nhận cùng lượt xuất trước khi đối chiếu các nguồn. Ghi chưa xác minh nếu metadata thiếu hoặc không khớp.
2. Theo từng program ID, so đầu ra MCP với bản ghi JSON và kết quả CLI Scanner do owner cung cấp. So trạng thái, hạng, risk, phân biệt 0 với `null`, kiểu khóa, m-of-n, time lock, PQ, bằng chứng và lý do thiếu.
3. Với CSV cùng lượt xuất, so các trường chung đã được xác nhận và ghi lại khác biệt về số bản ghi. Mỗi dòng CSV phù hợp phải được giữ. Nếu Scanner công bố một đối tượng JSON đại diện cho nhiều dòng, ghi quy tắc đó do Scanner xác nhận. Báo sai khác kèm program ID, trường và metadata snapshot.
4. Xác nhận Gateway đọc được JSON v1 chính thức sau khi bộ đối chiếu đạt. CSV tiếp tục phục vụ demo local và fixture.

## Điểm cần xác minh về tool Scanner

Tài liệu Scanner đã đối chiếu mô tả tool stdio cùng tên gọi hàm tra cứu JSON v1. Demo x402 của Scanner dùng HTTP GET cho cùng tên truy vấn. Luồng đó cần được xác minh riêng với yêu cầu gọi tool qua MCP HTTP. Sau migration, owner Scanner xác nhận API hoặc fixture có thể dùng lại và quy tắc biểu diễn nhiều dòng CSV trong đối tượng JSON v1. Ghi nhận kết quả trước khi chọn tích hợp lại phần truy vấn, để tránh triển khai trùng hành vi đã bàn giao.
