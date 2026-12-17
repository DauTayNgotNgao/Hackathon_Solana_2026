# MCP gateway (Phần 2a)

Tool chỉ đọc `check_program_risk(program_id)` tra quyền upgrade trong snapshot JSON v1 của Scanner. MCP stdio miễn phí. M3 mô phỏng x402 với điều khoản fixture trên loopback. Chạy `npm test -- test/http.test.ts` từ mcp/ để kiểm tra HTTP 402 và phản hồi sau xác minh. Lệnh start vẫn chỉ mở stdio. Tích hợp devnet thực chờ verifier và điều khoản của nhóm. Demo chạy offline, không cần ví.

## Chạy từ clone sạch

Môi trường tham chiếu là Node.js 24 và npm. `package.json` không đặt engines.node. Stdio không nạp SQLite. Demo stdio đã chạy với Node 20.19.6, 22.13.1 và 24.20.0. Không suy ra phiên bản tối thiểu của toàn dự án từ các lần thử này.

Riêng HTTP mock dùng DatabaseSync, exec, prepare, get, run và close của [node:sqlite](https://nodejs.org/api/sqlite.html). Các API này có từ Node 22.5.0 và trên dòng 22 không cần cờ thử nghiệm từ 22.13.0. Test HTTP chạy trên Node 22.13.1 với cảnh báo SQLite thử nghiệm và trên 24.20.0. Dùng Node 24 cho toàn bộ quy trình sau.

Từ gốc repo trong PowerShell, chạy lần lượt

```powershell
Set-Location mcp
npm ci
$env:SAMPLE_LIMIT = '100'
npm run lint
npm run typecheck
npm test
npm run build
npm run demo
npm run demo:http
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

## M3 — Kiểm thử HTTP x402 offline

Chạy từ gốc repo với Node.js 24 và npm sau khi cài dependency trong `mcp/`.

```powershell
$env:SAMPLE_LIMIT = '100'
npm --prefix mcp test -- test/http.test.ts test/parity.test.ts
```

Mặc định dùng fixture trong Git. Để kiểm tra mẫu bước 5 riêng, đặt `P6_SAMPLE_DIR` bằng đường dẫn tuyệt đối đến thư mục chứa `data/program_risk.json` v1 có 1–100 ID. Biến này chỉ dùng cho test parity. Test khởi động stdio từ gốc repo và từ mcp/, so từng kết quả với JSON, kiểm tra lại khi HTTP giả đang mở. Trong test HTTP, chỉ cho phép TCP tới 127.0.0.1. Test stdio chặn mạng và quyền ghi của tiến trình con.

Lệnh `npm run demo:http` dùng lại một ca Vitest để trình diễn client SDK và listener tạm. Các ca khác được lọc khỏi lệnh demo. Chạy `npm test` để kiểm tra đủ bộ. Demo hiển thị tools/list, insufficient_data và not_found miễn phí, rồi 402, proof giả, receipt giả và kết quả assessed. Không in nội dung proof.

### Client và giới hạn giao thức

- Dùng [HTTP-native x402 v2](https://github.com/x402-foundation/x402/blob/main/specs/transports-v2/http.md), @x402/core 2.34.0 và MCP SDK 1.32.2 với Streamable HTTP stateless. Chỉ test Vitest có adapter `offline-fixture` mới mở listener. Không có lệnh live. Không dùng bridge tới stdio.
- Client mặc định gọi được ping và tools/list, gặp lỗi transport ở HTTP 402. Xem [test client có fetch xử lý 402](test/http.test.ts) để nhận PAYMENT-REQUIRED, kiểm tra resource và điều khoản, gửi lại cùng POST /mcp với PAYMENT-SIGNATURE và đọc PAYMENT-RESPONSE. Không dùng cơ chế thanh toán trong [MCP tool result](https://github.com/x402-foundation/x402/blob/main/specs/transports-v2/mcp.md).
- Chỉ tra cứu `assessed` hợp lệ mới có challenge. HTTP miễn phí trả ID, trạng thái và lý do cho `not_found`, `revoked` và `insufficient_data`. Ẩn records, snapshot và evidence. Kết quả đã thanh toán mô phỏng khớp stdio. Xem [mã HTTP](../specs/mcp/spec.md).
- Điều khoản trong [payment.ts](src/payment.ts) chỉ là fixture. Mạng và mint USDC devnet, 1000 đơn vị nhỏ nhất, payTo và feePayer dùng để kiểm thử codec. Proof và receipt tổng hợp, không kiểm tra chữ ký, blockhash hoặc giao dịch SVM. Không gửi tiền tới địa chỉ mẫu. Gateway không đọc khóa.

### Lượt mua, lỗi và khôi phục

Memo chứa UUID mỗi lượt mua. Server đối chiếu URL, tool, ID, SHA-256 của snapshot, điều khoản và hạn 60 giây. Nếu snapshot thay đổi giữa hai POST, proof cũ không thể mua dữ liệu mới. Trong một POST kết quả luôn lấy từ bản đã tra.

SQLite tích hợp Node 24 giữ trạng thái riêng. Test thông thường dùng bộ nhớ. Test restart mở lại file trong `LOCAL_DIR/pr23/` được Git bỏ qua (mặc định `local/pr23/`), cùng URL và một tiến trình sở hữu DB tại mỗi thời điểm. Mỗi lượt chỉ được chuyển từ offered sang settling một lần. Digest proof là duy nhất. Khi mất phản hồi, chỉ client đã gửi `Idempotency-Key` ngẫu nhiên 32 byte dạng hex ngay từ yêu cầu đầu mới có thể nhận lại kết quả paid với cùng proof, key và snapshot trong hạn. Đây là quy ước cục bộ của demo. Không ghi khóa khôi phục hoặc proof thô vào DB.

Timeout sau khi bắt đầu settle, receipt sai hoặc settling dở dang sau restart đều cần đối soát. Không yêu cầu trả tiền lại khi chưa rõ kết quả. Người vận hành cần tra mã lượt mua, đối chiếu giao dịch, số tiền, payer và bên nhận với nguồn đã xác minh, rồi xử lý thủ công. Không có API tự mở khóa. DB mất, URL đổi hoặc hết hạn thì không phục hồi kết quả qua retry. Chưa hỗ trợ nhiều tiến trình dùng chung DB, dọn lịch sử hay hoàn tiền.

Với test ghi file, đặt LOCAL_DIR mặc định hoặc dùng thư mục con trong local/ của checkout, tên gồm chữ ASCII, số, gạch nối hoặc gạch dưới. Test từ chối thư mục liên kết hoặc vùng bí mật. Dùng P6_SAMPLE_DIR riêng để đọc mẫu ngoài worktree. Khi không ghi được receipt sau settle, DB giữ settling và lượt bị chặn. Mở lại DB chuyển lượt này sang reconcile.

Xem [điều kiện cho người vận hành](../specs/mcp/tasks.md). AC4 và AC10 còn mở. Cần snapshot vận hành, client x402, chính sách và cấu hình được nhóm duyệt, adapter [exact SVM](https://github.com/x402-foundation/x402/blob/main/specs/schemes/exact/scheme_exact_svm.md) cùng bằng chứng devnet riêng.

## Kết nối MCP client

Sau `npm run build` trong `mcp/`, cấu hình client chạy `node` với đối số là đường dẫn tuyệt đối đến `mcp/dist/server.js`. Server dành stdout cho giao thức MCP và ghi chẩn đoán qua stderr. Client dùng `tools/list` rồi `tools/call` với duy nhất `program_id` dạng base58 giải mã thành 32 byte. Đọc `structuredContent.assessment_status` và kiểm tra `isError` khi ID hoặc snapshot gặp lỗi.

Để thử fixture với client riêng, đặt biến môi trường `LOCAL_DIR=mcp/test/fixtures` cho tiến trình server.

- Đặc tả và bằng chứng: [spec](../specs/mcp/spec.md), [plan](../specs/mcp/plan.md), [tasks](../specs/mcp/tasks.md).
