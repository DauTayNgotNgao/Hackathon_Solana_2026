# MCP gateway (Phần 2a)

Tool chỉ đọc `check_program_risk(program_id)` tra quyền upgrade trong snapshot JSON v1 của Scanner. MCP stdio miễn phí. M3 thử x402 USDC devnet bằng verifier giả trên loopback. Chạy `npm test -- test/http.test.ts` từ mcp/ để kiểm tra HTTP 402 và phản hồi sau xác minh. Lệnh start vẫn chỉ mở stdio. Tích hợp devnet thực chờ verifier và điều khoản của nhóm. Demo chạy offline, không cần ví.

## Chạy từ clone sạch

Dùng Node.js 24 và npm. Từ gốc repo trong PowerShell, chạy lần lượt

```powershell
Set-Location mcp
npm ci
$env:SAMPLE_LIMIT = '100'
npm run lint
npm run typecheck
npm test
npm run build
npm run demo
```

Demo mở server qua client SDK, tra khóa đơn hạng Đỏ trong `test/fixtures/data/program_risk.json` và đóng kết nối. Kết quả là `assessed`, điểm 5.000.000, không có ngưỡng ký hay thời gian chờ. Xem [ma trận AC](../specs/mcp/tasks.md).

## Dùng dữ liệu Scanner

Khi main chưa có exporter, dùng checkout Scanner của PR #2 riêng. Chạy bước 5 ở đó trên bản sao DuckDB đã qua bước 4. Đặt `LOCAL_DIR` của tiến trình MCP bằng đường dẫn tuyệt đối tới cùng thư mục dữ liệu, hoặc sao chép nguyên file `data/program_risk.json` sang `LOCAL_DIR/data/` của MCP và kiểm tra SHA-256. Không commit dữ liệu vận hành. Chỉ có CSV cũ thì chưa đủ để tra cứu.

Từ `mcp/`, có thể thử kết nối bằng fixture sau khi build.

```powershell
$env:LOCAL_DIR = 'mcp/test/fixtures'
node dist/server.js
```

Để đọc snapshot riêng, thay giá trị trên trong cấu hình client. `npm run demo` luôn mở fixture. Server mặc định dùng `<repo>/local`, đường dẫn tương đối tính từ gốc repo.

- Mỗi ID là một khóa phân biệt hoa thường trong `programs`. Đọc `structuredContent.assessment_status`, `missing_reasons` và `snapshot`. Với ID có trong file, `records[0].risk` và `records[0].tier` là điểm và hạng của Scanner. Điểm có thể bằng 0 hoặc null.
- `assessed`, `insufficient_data` và `revoked` đến từ Scanner. ID hợp lệ ngoài danh sách trả `not_found`. Tool không tự tính lại điểm hoặc suy luận trạng thái từ m/n, thời gian chờ và PQ.
- ID sai, tham số thừa, file thiếu hoặc lỗi trả `isError`. Xem [mã lỗi](../specs/mcp/spec.md). Không có cơ chế đọc CSV dự phòng.

## M3 và tiêu chí demo hackathon

Chạy tại gốc repo với `SAMPLE_LIMIT=100` bằng `npm --prefix mcp test -- test/http.test.ts`. SDK MCP 1.32.2 dùng Streamable HTTP stateless, POST /mcp trên 127.0.0.1. Chọn [HTTP x402 v2](https://github.com/x402-foundation/x402/blob/main/specs/transports-v2/http.md) với @x402/core 2.34.0 và [exact SVM](https://github.com/x402-foundation/x402/blob/main/specs/schemes/exact/scheme_exact_svm.md). Đây là lớp HTTP bên ngoài MCP, client phải xử lý 402 và gửi lại POST. Không dùng bridge công khai đến stdio. Lệnh start chỉ phục vụ stdin/stdout.

- [Network devnet](https://github.com/x402-foundation/x402/blob/main/typescript/packages/mechanisms/svm/src/constants.ts) là `solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1`. [Mint USDC devnet của Circle](https://developers.circle.com/stablecoins/usdc-contract-addresses) là `4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU`.
- Fixture dùng 1000 đơn vị nhỏ nhất (0,001 USDC), payTo và feePayer giả. Không sử dụng các địa chỉ mẫu để gửi tiền. Transaction giả là chuỗi byte tổng hợp, hạn 60 giây do verifier giả kiểm soát. Không kiểm tra chữ ký hoặc blockhash thật.
- Gateway chỉ phát kết quả sau verify và settle thành công. Khóa digest theo transaction chỉ tồn tại trong vòng đời listener giả. Khi timeout hoặc chưa rõ kết quả, giữ khóa và không tự thử thu lại. Hai proof khác nhau cho cùng ý định mua cần cơ chế idempotency ở tầng vận hành.
- AC10 vẫn bắt buộc cho demo hackathon. Nhóm duyệt giá, địa chỉ nhận công khai, facilitator hỗ trợ exact SVM devnet và feePayer. Cần adapter thật, kiểm tra hạn blockhash, memo và giao dịch, lưu trạng thái chống trùng qua restart, đối soát settlement chưa rõ và snapshot Scanner JSON v1 chuẩn. Client bên ngoài ký. Gateway không giữ khóa. Nhóm vận hành ghi bằng chứng khám phá tool, 402, retry, settlement devnet và kết quả đối chiếu. Chưa có lệnh chạy live.

## Kết nối MCP client

Sau `npm run build` trong `mcp/`, cấu hình client chạy `node` với đối số là đường dẫn tuyệt đối đến `mcp/dist/server.js`. Server dành stdout cho giao thức MCP và ghi chẩn đoán qua stderr. Client dùng `tools/list` rồi `tools/call` với duy nhất `program_id` dạng base58 giải mã thành 32 byte. Đọc `structuredContent.assessment_status` và kiểm tra `isError` khi ID hoặc snapshot gặp lỗi.

Để thử fixture với client riêng, đặt biến môi trường `LOCAL_DIR=mcp/test/fixtures` cho tiến trình server.

- Đặc tả và bằng chứng: [spec](../specs/mcp/spec.md), [plan](../specs/mcp/plan.md), [tasks](../specs/mcp/tasks.md).
