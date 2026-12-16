# MCP Gateway

Trạng thái: đề xuất MVP theo proposal Quantum Exposure §4.2, §5.2 và §9.1. [Thiết kế](plan.md) và [các mốc kiểm chứng](tasks.md).

## Phạm vi

P0 cung cấp tool chỉ đọc `check_program_risk(program_id)`. Caller truyền duy nhất một địa chỉ program Solana hợp lệ. Agent dùng kết quả để giải thích rủi ro upgrade authority trước khi hỏi người dùng có tiếp tục giao dịch hay không.

Demo local qua MCP stdio có giá **0 USD**. P1 tích hợp MCP HTTP với x402 bằng USDC trên Solana devnet. Nhóm chốt giá mỗi lượt trước demo devnet. Các tool `check_token_risk`, `key_footprint`, `ecosystem_summary`, giới hạn tần suất và log lượt gọi thuộc P2.

## Nguồn và lựa chọn bản ghi

- **Hợp đồng tích hợp sau migration** là `LOCAL_DIR/data/program_risk.json` phiên bản 1 theo hợp đồng Scanner đã đối chiếu. `version` xác định schema, `snapshot` mang nguồn, slot và thời điểm, còn `programs` ánh xạ program ID sang kết quả có `evidence` và `missing_reasons`. Bản hợp đồng chung tại mốc này mô tả CSV. Scanner cần bàn giao bản JSON và schema tương ứng để nghiệm thu tích hợp. [Hợp đồng tại mốc repo](../../docs/data-contract.md)
- **CSV tạm cho demo local** là `LOCAL_DIR/data/risk_scores.csv` hoặc fixture cùng định dạng. Giữ từng dòng có `target` bằng chính xác program ID và `authority_type=upgrade`, theo thứ tự nguồn. Giữ cả các dòng cùng target trong cùng snapshot. Reader JSON chỉ lấy khóa program ID chính xác và chấp nhận bản đánh giá quyền `upgrade`.
- Mỗi lượt đọc dùng đúng một snapshot từ nguồn cấu hình khi khởi động. `LOCAL_DIR` mặc định là `local/` tại gốc repo. Schema tool chỉ nhận `program_id` và từ chối tham số thừa, kể cả đường dẫn hay lựa chọn nguồn.

CSV bắt buộc có các cột `target`, `authority_type`, `tier` và `risk`. Ô tier hoặc risk trống là dữ liệu thiếu, còn số không hữu hạn hay header trùng làm snapshot không hợp lệ. Các cột tùy chọn vắng mặt vẫn đọc được. `key` và `pubkey` giữ giá trị riêng nếu nguồn có cả hai. Phân trang nội bộ theo vị trí trên kết quả đã lọc và cùng snapshot, giữ thứ tự nguồn và mọi dòng trùng. Tool P0 trả toàn bộ các dòng khớp theo schema của nó.

## Schema phản hồi đề xuất

| Trường | Kiểu và ý nghĩa |
| --- | --- |
| `program_id` | Địa chỉ Solana dạng chuỗi, hoặc `null` nếu đầu vào không hợp lệ. |
| `authority_type` | Giá trị cố định `upgrade`. |
| `assessment_status` | Một trong các trạng thái mô tả bên dưới. |
| `snapshot` | Metadata nguồn, mã snapshot, slot và thời điểm nếu có. Metadata chưa biết để `null`. |
| `records[]` | Danh sách đánh giá theo quyền. CSV giữ từng dòng khớp. JSON v1 cung cấp tối đa một đối tượng đánh giá cho mỗi program theo schema hiện có. |
| `records[].tier`, `records[].risk` | Hạng Scanner công bố và điểm risk dạng số hữu hạn hoặc `null`. Giữ nguyên số 0 có bằng chứng. Điểm risk không mang nghĩa xác suất. |
| `records[].key_type`, `records[].m`, `records[].n`, `records[].time_lock_seconds` | Kiểu khóa, ngưỡng ký, số thành viên và thời gian chờ tính theo giây. Chỉ lấy từ trường hoặc ánh xạ đã được Scanner xác nhận. Thiếu bằng chứng thì để `null` và ghi lý do. |
| `records[].pq_status` | Trạng thái do Scanner công bố. Dùng `unknown` và ghi lý do khi chưa có bằng chứng. Giữ `unverified` nếu Scanner cung cấp giá trị đó. |
| `records[].evidence`, `records[].missing_reasons` | Nguồn và bằng chứng gắn với bản ghi, cùng mã lý do cho trường thiếu. |
| `evidence`, `missing_reasons` | Bằng chứng và lý do ở cấp program hoặc lượt tra cứu, kể cả khi `records` rỗng. |

| `assessment_status` | Điều kiện |
| --- | --- |
| `assessed` | Nguồn có đánh giá và đủ bằng chứng theo trạng thái Scanner công bố hoặc fixture đã xác nhận. Hạng Thấp chỉ xuất hiện khi nguồn cung cấp hạng Thấp. |
| `insufficient_data` | Nguồn có program hoặc dòng phù hợp nhưng thiếu bằng chứng hoặc dữ liệu để đánh giá đầy đủ. Giữ lại các trường đã biết. Với CSV có nhiều dòng, dùng trạng thái này nếu có ít nhất một dòng khớp thiếu dữ liệu đánh giá. |
| `not_found` | ID hợp lệ nhưng không có đánh giá upgrade trong nguồn đã đọc. Với CSV, phạm vi kết luận là các dòng trong file. |
| `revoked` | Scanner xác nhận ProgramData khớp đã được quan sát với authority `null`. CSV vắng bản ghi không đủ bằng chứng cho trạng thái này. |
| `invalid_input` | Thiếu hoặc sai địa chỉ program, hay có tham số ngoài schema. |
| `missing_snapshot` | File của nguồn đã chọn chưa tồn tại. |
| `invalid_snapshot` | File không đọc hoặc giải mã được, sai cấu trúc, hoặc JSON sai phiên bản. |

MCP trích xuất kiểu khóa, m-of-n, time lock và PQ từ dữ liệu có bằng chứng. `structure` dạng văn bản và các giá trị `risk`, `tier`, `k_pq` không được dùng để suy ra trạng thái PQ hay tự phân loại khóa. Owner Scanner xác minh Attestation, tính điểm và cập nhật hạng. MCP công bố kết quả và nguồn đã bàn giao.

## MCP stdio

Tool trả dữ liệu trong `structuredContent` cùng bản JSON dạng text. Lỗi ID, tham số thừa và lỗi file dùng `isError` với trạng thái an toàn. Kết quả `not_found` và `insufficient_data` vẫn là phản hồi nghiệp vụ. Metadata thiếu giữ giá trị null. stdout chỉ mang bản tin MCP, chẩn đoán đi qua stderr.

## M3 — Test HTTP loopback

Chỉ bật HTTP trong tiến trình kiểm thử có verifier giả. Khởi tạo và khám phá tool miễn phí. Trên POST /mcp, truy vấn hợp lệ chưa có bằng chứng nhận 402. Điều khoản x402 v2 gắn với tài nguyên và program ID. Bằng chứng giả sai hoặc đã dùng bị từ chối. Chỉ trả dữ liệu và biên nhận mô phỏng khi verify hợp lệ và settle xác nhận thành công trên đúng mạng. Từ chối proof hết hạn, sai điều khoản hoặc dùng lại. Hai yêu cầu đồng thời cùng proof chỉ được settle một lần. Settlement không rõ kết quả phải chặn truy vấn trả phí và tránh thử thu lại. Không công khai bridge tới stdio. Lỗi snapshot hoặc verifier trả lỗi an toàn. Stdio tiếp tục miễn phí.

[Test HTTP](../../mcp/test/http.test.ts) kiểm tra AC7–AC8 trên loopback. AC10 là tiêu chí demo hackathon do nhóm vận hành thực hiện. Xem [bằng chứng chạy thử](tasks.md) cho phạm vi mô phỏng và phần còn chờ ở AC10.

## Tiêu chí chấp nhận

- **AC1**. Tra đúng program và quyền upgrade, giữ mọi bản ghi khớp trong một snapshot.
- **AC2**. Phân biệt hạng Thấp, thiếu dữ liệu đánh giá, không tìm thấy, file thiếu và file hỏng.
- **AC3**. Giữ giá trị 0, thể hiện trường thiếu và lý do, phản ánh bằng chứng Scanner cho khóa, m-of-n, time lock và PQ.
- **AC4**. Đầu ra dùng snapshot JSON v1 chính thức khớp kỳ vọng Scanner, kể cả `revoked` có bằng chứng.
- **AC5**. Client stdio khám phá và gọi tool P0, nhận đúng đầu ra truy vấn với giá 0 USD.
- **AC6**. Tool chỉ nhận program ID. Truy vấn không ghi file, gọi RPC hoặc đi qua thanh toán.
- **AC7**. Client MCP HTTP nhận yêu cầu x402 với điều khoản USDC devnet đã cấu hình.
- **AC8**. Lớp HTTP chỉ trả kết quả được bảo vệ sau khi verify và settle thành công, kể cả khi có replay, hết hạn hoặc lỗi facilitator. Lỗi đầu vào hoặc file nguồn được báo trước bước thanh toán.
- **AC9**. Demo local chạy trọn luồng stdio với CSV, hạng, bằng chứng và trường thiếu.
- **AC10**. Demo devnet theo proposal §9.1 chạy từ khám phá tool trên MCP HTTP đến kết quả JSON v1 sau x402 USDC devnet.
