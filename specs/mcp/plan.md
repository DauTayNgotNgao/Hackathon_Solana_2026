# Thiết kế MCP Gateway

[Xem đặc tả và AC](spec.md) và [các bước triển khai](tasks.md). Đây là thiết kế MVP đề xuất.

## Luồng chạy

```text
Local
Client MCP stdio → check_program_risk → query chỉ đọc → JSON v1

Tích hợp devnet
Agent → MCP HTTP → lớp x402 USDC devnet → check_program_risk → query chỉ đọc → JSON v1
                         ↳ HTTP 402 kèm điều khoản
                         ↳ Agent gửi lại bằng chứng thanh toán → lớp x402 xác minh
```

Lớp query kiểm tra base58 đủ 32 byte trước khi đọc. Kiểm tra JSON v1 và ánh xạ trường theo [spec](spec.md).

Lớp MCP công bố một tool với đầu vào duy nhất `program_id`. Cả stdio và HTTP dùng cùng query. HTTP kiểm tra đầu vào và tình trạng nguồn trước khi phát yêu cầu thanh toán. Lớp x402 quản lý giá, điều khoản, xác minh và kết quả thanh toán. Chỉ client hoặc hạ tầng thanh toán đã được nhóm phê duyệt tham gia ký hoặc quyết toán trên devnet. Gateway và lớp query chỉ đọc. Kiểm thử trong repo dùng fixture, client và facilitator giả với điều khoản mẫu, không ký hoặc chuyển tiền thật. Giá stdio là 0 USD. Mint USDC devnet đã đối chiếu với Circle. Giá x402, tài khoản nhận và facilitator chờ nhóm chốt.

## M1 — Reader JSON và truy vấn

Dùng npm, TypeScript strict và Vitest trong `mcp/`. Tính gốc repo từ vị trí module. Đọc UTF-8, kiểm tra version, snapshot và programs. Chỉ trả trường đã định nghĩa của quyền upgrade. Khi Scanner thay file nguyên tử, truy vấn tiếp theo đọc bản mới. Ngưỡng ký, time lock và PQ có thể vắng.

## M2 — Stdio

Dùng SDK TypeScript cho cả client và server. Kiểm tra đúng một tham số trước khi đọc JSON qua query M1. Đóng server khi client kết thúc stdin. Demo tự chọn ID từ fixture. HTTP và x402 tắt khi chưa có verifier.

## M3 — Tích hợp thử

SDK Streamable HTTP chạy stateless tại 127.0.0.1 trên cổng ngẫu nhiên. Mỗi request có server riêng. Kiểm tra ID và đọc một lần vào bộ nhớ trước bước x402. Dùng chính kết quả đó sau khi verify và settle thành công. Kiểm tra header transport trước thanh toán. Từ chối batch và chỉ cho phép các phương thức đã đăng ký. Verifier giả do test cung cấp, dùng bằng chứng một lần. Dùng @x402/core 2.34.0 cho ba header Base64 JSON PAYMENT-REQUIRED, PAYMENT-SIGNATURE và PAYMENT-RESPONSE theo [x402 v2](https://docs.x402.org/core-concepts/http-402). Giá mẫu 1000 đơn vị nhỏ nhất chỉ dùng trong fixture. Theo exact SVM, dùng extra.feePayer và memo gắn program, payload.transaction là Base64 giả. Client ngoài Gateway ký trong demo thật. Facilitator kiểm tra giao dịch, memo, điều khoản, hạn blockhash và trả kết quả verify rồi settle. Khóa theo digest transaction trong một tiến trình trước settle, giữ khóa khi chưa rõ kết quả. Có timeout và không retry settlement. Demo devnet cần chống trùng bền vững, đối soát trạng thái, facilitator và bằng chứng riêng.

## Đối chiếu kết quả

Dùng cùng file bước 5 ở LOCAL_DIR riêng. Kiểm tra phiên bản, metadata, số ID khác nhau và ID trùng trước khi đối chiếu. Gọi SDK qua stdio với từng ID từ gốc repo và từ mcp/. So trạng thái, lý do, records[0].risk, records[0].tier và bằng chứng với JSON đọc độc lập. Thử thêm một ID hợp lệ ngoài danh sách. Ghi riêng kết quả trên fixture và dữ liệu thật.
