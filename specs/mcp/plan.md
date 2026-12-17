# Thiết kế MCP Gateway

[Xem đặc tả và AC](spec.md) và [các bước triển khai](tasks.md). Đây là thiết kế MVP đề xuất.

## Luồng chạy

```text
Local
Client MCP stdio → check_program_risk → query chỉ đọc → JSON v1

HTTP loopback trong test
Client → POST /mcp → kiểm tra transport → query JSON v1 → xét trạng thái
  ↳ Miễn phí hoặc lỗi → dừng
  ↳ assessed chưa có proof → ghi lượt mua → 402
  ↳ Gửi lại → tra cứu lại → đối chiếu lượt mua → verify → giữ quyền settle → settle → ghi nhận → MCP
```

Lớp query kiểm tra base58 đủ 32 byte trước khi đọc. Kiểm tra JSON v1 và ánh xạ trường theo [spec](spec.md).

Lớp MCP công bố một tool với đầu vào duy nhất `program_id`. Cả stdio và HTTP dùng cùng query. HTTP kiểm tra đầu vào và tình trạng nguồn trước khi phát yêu cầu thanh toán. Lớp x402 quản lý giá, điều khoản, xác minh và kết quả thanh toán. Chỉ client hoặc hạ tầng thanh toán đã được nhóm phê duyệt tham gia ký hoặc quyết toán trên devnet. Gateway và lớp query chỉ đọc. Kiểm thử trong repo dùng fixture, client và facilitator giả với điều khoản mẫu, không ký hoặc chuyển tiền thật. Giá stdio là 0 USD. Mint USDC devnet đã đối chiếu với Circle. Giá x402, tài khoản nhận và facilitator chờ nhóm chốt.

## M1 — Reader JSON và truy vấn

Dùng npm, TypeScript strict và Vitest trong `mcp/`. Tính gốc repo từ vị trí module. Đọc UTF-8, kiểm tra version, snapshot và programs. Chỉ trả trường đã định nghĩa của quyền upgrade. Khi Scanner thay file nguyên tử, truy vấn tiếp theo đọc bản mới. Ngưỡng ký, time lock và PQ có thể vắng.

## M2 — Stdio

Dùng SDK TypeScript cho cả client và server. Kiểm tra đúng một tham số trước khi đọc JSON qua query M1. Đóng server khi client kết thúc stdin. Demo tự chọn ID từ fixture. HTTP và x402 tắt khi chưa có verifier.

## M3 — Tích hợp thử

SDK MCP 1.32.2 chạy stateless ở 127.0.0.1. Mỗi request dùng một kết quả tra cứu xuyên suốt. Giữ digest SHA-256 của đúng bytes đã parse. Không công khai digest qua stdio. Mỗi lần gửi lại kiểm tra toàn bộ snapshot, cả khi snapshot_id null hoặc không đổi. Không chấp nhận batch. Chỉ bật listener với adapter fixture từ test, không có công tắc live.

Dùng codec Base64 JSON của @x402/core 2.34.0 cho ba header theo [spec](spec.md). Giữ fixture 1000 đơn vị nhỏ nhất, mạng và mint USDC devnet mẫu, feePayer và payTo giả. Mỗi challenge có memo chứa mã lượt mua ngẫu nhiên. Gắn mã với resource, tool, ID, digest, điều khoản và hạn 60 giây ở server. Adapter giả kiểm tra proof tổng hợp gắn memo. Chưa có xác minh chữ ký, blockhash hoặc tích hợp [exact SVM](https://github.com/x402-foundation/x402/blob/main/specs/schemes/exact/scheme_exact_svm.md) thật. Gateway không đọc khóa, không có client Python hoặc signer.

### Idempotency và đối soát

Dùng [node:sqlite](https://github.com/nodejs/node/blob/v24.x/doc/api/sqlite.md) trên Node 24. Cùng công nghệ SQLite với Watcher, tránh thêm native addon. Chỉ test lưu file dưới local/ được Git bỏ qua. Tách trạng thái thanh toán khỏi reader. Không lưu proof thô hoặc dữ liệu Scanner. Chuyển từ offered sang settling trong một UPDATE có điều kiện và ràng buộc UNIQUE trên digest proof trước khi gọi settle. Một mã lượt mua không thể settle hai lần kể cả khi có hai proof khác nhau.

Chỉ ghi paid sau receipt khớp. Nếu lỗi hoặc timeout sau khi giành quyền settle, giữ trạng thái cần đối soát. Khi mở lại cùng DB sau khi tiến trình duy nhất dừng, coi settling dở dang là cần đối soát. Không tự thu lại. Người vận hành phải so khớp mã lượt, giao dịch, payer và điều khoản với nguồn đáng tin trước khi quyết định xử lý thủ công. Không có API giải phóng khóa. Mất DB thì từ chối proof không có lượt mua.

Client có thể gắn Idempotency-Key ngẫu nhiên 32 byte dạng hex từ request đầu để phục hồi response bị mất. Chỉ lưu hash. Trong hạn, cùng khóa, cùng proof, tài nguyên, snapshot và lượt đã paid mới được nhận lại kết quả mà không thu thêm. Không có khóa thì từ chối replay. Khóa mới hoặc lượt mới là giao dịch độc lập. Chưa có bảo đảm phân tán hoặc quy trình phục hồi trên hạ tầng thật.

## Đối chiếu kết quả

Dùng cùng file bước 5 ở LOCAL_DIR riêng. Kiểm tra phiên bản, metadata, số ID khác nhau và ID trùng trước khi đối chiếu. Gọi SDK qua stdio với từng ID từ gốc repo và từ mcp/. So trạng thái, lý do, records[0].risk, records[0].tier và bằng chứng với JSON đọc độc lập. Thử thêm một ID hợp lệ ngoài danh sách. Ghi riêng kết quả trên fixture và dữ liệu thật.

### Thiết kế kiểm chứng bổ sung

Dùng lại ca tích hợp client SDK qua Vitest làm demo HTTP có đầu ra tóm tắt. Không thêm entry point mở cổng ngoài test. Tách thư mục tạm theo LOCAL_DIR gốc của test khỏi nguồn JSON fixture. Giới hạn ghi trong local/ của checkout, ngoài vùng bí mật. Kiểm tra SQLite thật bằng khóa độc quyền và trigger chỉ trong DB test. Xác minh khi mở lại DB và không lưu proof, khóa khôi phục hay bản ghi rủi ro.
