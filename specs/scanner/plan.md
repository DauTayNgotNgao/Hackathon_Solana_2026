# Thiết kế Scanner — từ dữ liệu tới kết quả tra cứu

[Đặc tả](spec.md) · [Cách kiểm tra](tasks.md) · [Cách chạy Scanner](../../scanner/README.md)

## 1. Thư mục và dữ liệu đầu vào

Cài các phiên bản ghim trong [requirements.txt](../../scanner/requirements.txt) bằng wheel trên Python 3.14. Chạy bước 4 và 5 trên bản sao dữ liệu để giữ nguyên đầu vào đối chiếu.

Chạy module Python từ `scanner/`. [paths.py](../../scanner/demo/paths.py) tính gốc repo từ vị trí module. `LOCAL_DIR` mặc định là `<repo>/local`. [config.py](../../scanner/demo/config.py) chuẩn bị thư mục dữ liệu và log khi chạy pipeline. Luồng tra cứu chỉ dùng hàm tính đường dẫn nên không tạo thư mục khi snapshot vắng mặt.

[Loader mẫu](../../scanner/demo/load_demo_fixture.py) yêu cầu thư mục riêng, lần đầu trống hoặc chưa tồn tại. Từ chối thư mục trong `<repo>/local`, thư mục chứa `secrets` và các đường dẫn data, DB hoặc logs bị chuyển hướng. Trước khi ghi lại DB có sẵn, loader kiểm tra `run_meta` ở chế độ chỉ đọc. Cả `source=fixture` và `snapshot_id=upgrade-fixture-v1` phải khớp. Hai ca mẫu dùng slot 424242, thời điểm 2026-12-12T00:00:00. `metrics.json` cung cấp các chỉ số đầu vào cho bước 5.

## 2. Phân giải quyền và tổng hợp

[Bước 5](../../scanner/demo/step5_report.py) đọc DuckDB trong một giao dịch. Với upgrade, nối `programs` với `programdata` theo địa chỉ ProgramData. Dùng `program_labels` mức `cao` hoặc `cao_mo_hinh` để nối với `protocols`. Giữ nguồn, mức tin cậy và bằng chứng của nhãn. ML gán dự án, còn công thức và luật cấu trúc quyết định điểm và hạng.

- Lần khóa qua `keys`, Squads, cấu hình DAO, Goki trong `multisig_other` và `pda_controllers`. Squads v4 chọn cấu trúc yếu hơn khi đọc được config authority. DAO cộng thời gian biểu quyết và hold-up. Ghi chuỗi đã đi để nhận diện vòng và tránh dùng lại kết quả của đường đi khác.
- Phân biệt controller vắng dữ liệu, authority null, PDA chưa hoạt động (`missing_active_controller`) và giới hạn độ sâu. Giữ `detail`, `chain`, `m`, `n` và `time_lock_seconds` khi có. Các dòng cần xác minh vẫn xuất ở cấp quyền nhưng bị loại khỏi tổng theo khóa và chỉ số hệ sinh thái.
- Xếp Risk giảm dần trước khi lấy một dòng cho mỗi dự án TVL hoặc mỗi mint. Tính riêng theo khóa và toàn hệ sinh thái. Tách stablecoin theo khoảng giá 0,97–1,03 USD. `risk_token` theo khóa bao gồm các quyền trên mint. Khi mọi điểm đều biết, `risk_sort` lấy giá trị lớn hơn giữa `risk_tvl` và `risk_token`. Khi thiếu điểm, để trống `risk_sort`.
- Dùng `has_missing`, `n_missing_parts` ở cấp khóa và `missing_reasons` để giải thích dữ liệu thiếu. Các tổng `known_*` chỉ phản ánh phần có số liệu. Mốc `defillama_time` được chuyển sang timestamp trước khi cộng `credit_log` từ mốc đó. Số đếm chỉ bao phủ DB đang đọc.

## 3. Công bố và đọc snapshot

Trong `LOCAL_DIR/data/`, bước 5 ghi `report.html`, `risk_scores.csv`, `key_scores.csv`, cập nhật `stats.json` rồi xuất `program_risk.json`. File JSON cuối được ghi tạm trong cùng thư mục rồi thay thế nguyên tử. Nếu xuất lỗi, bản JSON cũ có thể còn tồn tại. Đối chiếu metadata trước khi so sánh các file.

[Hợp đồng dữ liệu](../../docs/data-contract.md) mô tả các cột. JSON phiên bản 1 gồm `version`, `snapshot` và `programs` theo program ID. Snapshot mang nguồn, mã ảnh chụp, slot, thời điểm ProgramData, thời điểm TVL, thời điểm tạo báo cáo và commit khi có. Bằng chứng từng program gồm địa chỉ ProgramData, trạng thái quan sát, slot nâng cấp, thời điểm đọc và thông tin nhãn khi có.

[query_program_risk](../../scanner/demo/query_risk.py) kiểm tra ID trước khi mở file. CLI in JSON. Bên gọi đọc `assessment_status` ngay cả khi mã thoát là 0.

| Trạng thái | Điều kiện | Mã thoát CLI |
| --- | --- | ---: |
| `invalid_input` | Thiếu ID hoặc ID không hợp lệ | 2 |
| `missing_snapshot` | Chưa có file | 3 |
| `invalid_snapshot` | Lỗi đọc, giải mã, sai phiên bản hoặc sai cấu trúc cấp cao | 3 |
| `not_found` | ID hợp lệ ngoài danh sách, vẫn trả metadata snapshot | 0 |
| `assessed` | Có dòng được chấm và không có lý do thiếu | 0 |
| `insufficient_data` | Thiếu bằng chứng, thiếu V, cần xác minh hoặc chưa có dòng chấm | 0 |
| `revoked` | Đã quan sát ProgramData khớp với authority null | 0 |

Khi thiếu bản ghi dùng `missing_programdata`. Đã có authority nhưng chưa có dòng điểm dùng `missing_upgrade_assessment`. Ghi chú cần duyệt thêm `needs_verification`. CLI và [MCP stdio](../../scanner/demo/mcp_server.py) dùng chung hàm chỉ đọc, không gọi RPC. MCP cung cấp `check_program_risk(program_id)`.

## 4. HTTP x402 cho demo

[Server](../../scanner/demo/x402_server.py) lắng nghe tại `127.0.0.1:4021`. Với `GET /check_program_risk?program_id=...`, ID sai trả 422 và thiếu file trả 503 trước bước thanh toán. Với yêu cầu hợp lệ, server trả 402 kèm `PAYMENT-REQUIRED`.

[Client](../../scanner/demo/x402_client.py) đối chiếu x402 v2, URL tài nguyên, một lựa chọn duy nhất, cơ chế exact, Solana devnet, mint, số lượng nguyên theo đơn vị nhỏ nhất, người nhận và ví trả phí trước khi ký. Server kiểm tra người ký, người trả và kết quả xác minh. Client kiểm tra biên nhận `PAYMENT-RESPONSE` khi nhận HTTP 200.

[Cấu hình demo](../../scanner/demo/x402_settings.py) đọc biến môi trường. Ví trả token phải khác ví nhận và ví trả phí. Keypair demo phải khớp địa chỉ cấu hình và nằm ngoài thư mục bí mật của Scanner. Có thể dùng facilitator ngoài hoặc facilitator trong tiến trình. Test dùng khóa sinh tạm và RPC giả lập. Việc tra cứu snapshot không yêu cầu giao dịch thật qua CLI hay MCP.
