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

## M3 — Test HTTP loopback

Chỉ bật HTTP trong tiến trình kiểm thử có verifier giả. Khởi tạo và khám phá tool miễn phí. Trên POST /mcp, truy vấn hợp lệ chưa có bằng chứng nhận 402. Điều khoản x402 v2 gắn với tài nguyên và program ID. Bằng chứng giả sai hoặc đã dùng bị từ chối. Chỉ trả dữ liệu và biên nhận mô phỏng khi verify hợp lệ và settle xác nhận thành công trên đúng mạng. Từ chối proof hết hạn, sai điều khoản hoặc dùng lại. Hai yêu cầu đồng thời cùng proof chỉ được settle một lần. Settlement không rõ kết quả phải chặn truy vấn trả phí và tránh thử thu lại. Không công khai bridge tới stdio. Lỗi snapshot hoặc verifier trả lỗi an toàn. Stdio tiếp tục miễn phí.

[Test HTTP](../../mcp/test/http.test.ts) kiểm tra AC7–AC8 trên loopback. AC10 là tiêu chí demo hackathon do nhóm vận hành thực hiện. Xem [bằng chứng chạy thử](tasks.md) cho phạm vi mô phỏng và phần còn chờ ở AC10.

## Tiêu chí chấp nhận

- **AC1**. Tra đúng program và quyền upgrade, tra đúng một mục theo ID trong JSON v1.
- **AC2**. Phân biệt hạng Thấp, thiếu dữ liệu đánh giá, không tìm thấy, file thiếu và file hỏng.
- **AC3**. Giữ giá trị 0, thể hiện trường thiếu và lý do, phản ánh bằng chứng Scanner cho khóa, m-of-n, time lock và PQ.
- **AC4**. Đầu ra dùng snapshot JSON v1 chính thức khớp kỳ vọng Scanner, kể cả `revoked` có bằng chứng.
- **AC5**. Client stdio khám phá và gọi tool P0, nhận đúng đầu ra truy vấn với giá 0 USD.
- **AC6**. Tool chỉ nhận program ID. Truy vấn không ghi file, gọi RPC hoặc đi qua thanh toán.
- **AC7**. Client MCP HTTP nhận yêu cầu x402 với điều khoản USDC devnet đã cấu hình.
- **AC8**. Lớp HTTP chỉ trả kết quả được bảo vệ sau khi verify và settle thành công, kể cả khi có replay, hết hạn hoặc lỗi facilitator. Lỗi đầu vào hoặc file nguồn được báo trước bước thanh toán.
- **AC9**. Demo local chạy trọn luồng stdio với JSON v1, hạng, bằng chứng và trường thiếu.
- **AC10**. Demo devnet theo proposal §9.1 chạy từ khám phá tool trên MCP HTTP đến kết quả JSON v1 sau x402 USDC devnet.
