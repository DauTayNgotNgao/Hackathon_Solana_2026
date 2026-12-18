# MCP Gateway

Trạng thái: đề xuất MVP theo proposal Quantum Exposure §4.2, §5.2 và §9.1. [Thiết kế](plan.md) và [các mốc kiểm chứng](tasks.md).

## Phạm vi

P0 cung cấp tool chỉ đọc `check_program_risk(program_id)`. Caller truyền duy nhất một địa chỉ program Solana hợp lệ. Agent dùng kết quả để giải thích rủi ro upgrade authority trước khi hỏi người dùng có tiếp tục giao dịch hay không.

Demo local qua MCP stdio có giá **0 USD**. P1 tích hợp MCP HTTP với x402 bằng USDC trên Solana devnet. Nhóm chốt giá mỗi lượt trước demo devnet. Các tool `check_token_risk`, `key_footprint`, `ecosystem_summary`, giới hạn tần suất và log lượt gọi thuộc P2.

## Nguồn và lựa chọn bản ghi

Nguồn duy nhất là `LOCAL_DIR/data/program_risk.json` phiên bản 1 do bước 5 Scanner xuất. Nếu dùng đường dẫn tương đối, tính từ gốc repo. Mặc định là `local/`. Client chỉ truyền `program_id`. So khớp chính xác khóa của `programs`, phân biệt hoa thường. Một ID có tối đa một đánh giá quyền upgrade. Không đọc CSV thay thế.

## Schema phản hồi

| Trường | Ý nghĩa |
| --- | --- |
| `program_id`, `authority_type` | ID Solana hợp lệ hoặc null khi sai đầu vào. Quyền tra cứu là `upgrade`. |
| `snapshot` | Metadata từ Scanner, kể cả khi không tìm thấy ID. Null nếu lỗi. |
| `assessment_status`, `missing_reasons`, `evidence` | Giữ trạng thái, thứ tự lý do và bằng chứng Scanner cung cấp. Thiếu danh sách lý do ở bản ghi revoked tương ứng mảng rỗng. |
| `records` | Mảng một bản ghi với `target` bằng ID, hoặc rỗng khi lỗi hay không tìm thấy. |
| `records[0].risk`, `records[0].tier` | Điểm và hạng do Scanner công bố. Phân biệt số 0 và null. Dữ liệu thiếu vẫn có thể có điểm. |
| `records[0]` | Giữ key, structure, m, n, time_lock_seconds, v, k_power, k_pq, k_active, pq_status và bằng chứng. Trường tùy chọn vắng trả null. |

Trạng thái `assessed`, `insufficient_data` và `revoked` do Scanner xác định. Khóa đơn có thể thiếu ngưỡng ký và thời gian chờ. Không suy luận trạng thái từ các trường này, loại khóa hoặc PQ. Không tính lại điểm.

ID hợp lệ ngoài snapshot trả `not_found`. Đầu vào sai trả `invalid_input`. File vắng trả `missing_snapshot`. Các lỗi khác trả `invalid_snapshot`, phân biệt `invalid_json`, `invalid_schema` và `read_error` trong `missing_reasons`, không kèm đường dẫn.

## MCP stdio

Tool trả dữ liệu trong `structuredContent` cùng bản JSON dạng text. Lỗi ID, tham số thừa và lỗi file dùng `isError` với trạng thái an toàn. Kết quả `not_found` và `insufficient_data` vẫn là phản hồi nghiệp vụ. Metadata thiếu giữ giá trị null. stdout chỉ mang bản tin MCP, chẩn đoán đi qua stderr.

## M3 — HTTP-native x402 v2, thử nghiệm offline

Chọn duy nhất [HTTP x402 v2](https://github.com/x402-foundation/x402/blob/main/specs/transports-v2/http.md) ở ngoài [MCP Streamable HTTP](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports). AC7 và AC10 yêu cầu HTTP 402. SDK MCP 1.32.2 hỗ trợ truyền `fetch` cho StreamableHTTPClientTransport. Client thử nghiệm phải xử lý 402 tại đây trước khi SDK biến phản hồi ngoài 2xx thành lỗi transport. Client mặc định chỉ khám phá tool và nhận lỗi khi cần trả phí. Chưa xác nhận client demo của nhóm.

[MCP-native x402](https://github.com/x402-foundation/x402/blob/main/specs/transports-v2/mcp.md) dùng tool result với `isError: true`, PaymentRequired trong `structuredContent` và text, proof qua `params._meta["x402/payment"]`, receipt qua `_meta["x402/payment-response"]`. Không triển khai giao thức này. Dữ liệu MCP vẫn dùng structuredContent và text theo [MCP tools](https://modelcontextprotocol.io/specification/2025-11-25/server/tools).

HTTP mặc định tắt. Chỉ listener kiểm thử trên loopback nhận POST /mcp. Initialize, notifications, ping, tools/list và quản lý giao thức không bị challenge. Chỉ xét tools/call đúng tool sau khi kiểm tra transport, tham số và JSON v1. Stdio miễn phí và giữ nguyên kết quả.

| Trường hợp HTTP | Kết quả mong đợi |
| --- | --- |
| Sai ID, tool hoặc thêm path | 400 invalid_input, không thanh toán |
| Thiếu snapshot, hỏng JSON hoặc sai schema | 503 missing_snapshot hoặc invalid_snapshot, không lộ đường dẫn |
| not_found, insufficient_data, revoked | 200 MCP miễn phí, giữ trạng thái và lý do, ẩn bản ghi và bằng chứng |
| assessed hợp lệ kể cả điểm 0 | 402 kèm PAYMENT-REQUIRED khi chưa có proof |
| Proof lỗi hoặc verify từ chối | 400 hoặc 403, không settle |
| Hết hạn, xung đột lượt mua, snapshot đổi hoặc replay | 409, không tự cấp lượt mua mới |
| Adapter lỗi, timeout hoặc receipt chưa xác nhận | 503, không cấp dữ liệu trả phí |
| Xác nhận thành công | 200 kèm PAYMENT-RESPONSE và đúng kết quả MCP đã tra |

Ví dụ POST với body `{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"check_program_risk","arguments":{"program_id":"US517G5965aydkZ46HS38QLi7UQiSojurfbQfKCELFx"}}}` trên fixture nhận 402 và `{"error":"payment_required"}`. Client kiểm tra điều khoản trong header, gửi lại cùng POST với PAYMENT-SIGNATURE. Thử nghiệm chỉ dùng proof tổng hợp. Các mã lỗi cục bộ mô tả hành vi gateway, không phải quy ước chung của mọi client x402.

## Tiêu chí chấp nhận

- **AC1**. Tra đúng một mục quyền upgrade theo program ID trong JSON v1.
- **AC2**. Phân biệt hạng Thấp, thiếu dữ liệu đánh giá, không tìm thấy, file thiếu và file hỏng.
- **AC3**. Giữ giá trị 0, thể hiện trường thiếu và lý do, phản ánh bằng chứng Scanner cho khóa, m-of-n, time lock và PQ.
- **AC4**. Đầu ra dùng snapshot JSON v1 chính thức khớp kỳ vọng Scanner, kể cả `revoked` có bằng chứng.
- **AC5**. Client stdio khám phá và gọi tool P0, nhận đúng đầu ra truy vấn với giá 0 USD.
- **AC6**. Tool chỉ nhận program ID. Truy vấn không ghi file, gọi RPC hoặc đi qua thanh toán.
- **AC7**. Client MCP HTTP có fetch xử lý 402 nhận yêu cầu x402 với điều khoản USDC devnet đã cấu hình.
- **AC8**. Lớp HTTP chỉ trả kết quả được bảo vệ sau khi verify và settle thành công, kể cả khi có replay, hết hạn hoặc lỗi facilitator. Lỗi đầu vào hoặc file nguồn được báo trước bước thanh toán.
- **AC9**. Demo local chạy trọn luồng stdio với JSON v1, hạng, bằng chứng và trường thiếu.
- **AC10**. Demo devnet theo proposal §9.1 chạy từ khám phá tool trên MCP HTTP đến kết quả JSON v1 sau x402 USDC devnet.

### Kiểm tra bổ sung trước bàn giao offline

- Stdio phải khởi động độc lập khi runtime không có node:sqlite. Chỉ listener thử nghiệm cần module này.
- Demo loopback qua client SDK có fetch tùy chỉnh phải khám phá tool, tra ID miễn phí, nhận 402 cho assessed, gửi proof giả một lần và nhận receipt cùng kết quả. Không in proof hoặc khóa khôi phục.
- Không cho phép khôi phục payload đã trả tiền khi snapshot đổi hoặc hết hạn. Nếu DB không truy cập được, dừng xử lý. Nếu ghi kết quả sau settle bị lỗi, giữ quyền settle đã ghi nhận, không tiết lộ dữ liệu hoặc tự thu lại. Mở lại DB phải chuyển lượt dở dang sang đối soát.
