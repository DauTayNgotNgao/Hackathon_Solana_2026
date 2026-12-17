# Scanner và AI — báo cáo và tra cứu rủi ro

[Thiết kế](plan.md) · [Kiểm thử và tiến độ](tasks.md) · [Hợp đồng dữ liệu](../../docs/data-contract.md)

## Mục tiêu và phạm vi

Scanner hỗ trợ Python 3.14 trên Windows x64. Khi nâng thư viện, đối chiếu kết quả theo program ID trên cùng đầu vào.

Người duyệt cần lần từ program tới quyền, khóa kiểm soát và giá trị dự án tại một thời điểm cụ thể. CLI tra cứu từng program trong ảnh chụp do bước 5 xuất.

Báo cáo bao gồm quyền nâng cấp, mint, freeze, permanent delegate và quyền trên stake pool. Tra cứu theo program ID chỉ trả quyền nâng cấp. Gateway, xuất JSON riêng cho Console, theo dõi Guard và chuyển quyền on-chain nằm ngoài phạm vi này.

## Cách đọc điểm

**Risk = V × k_power × k_pq × k_active** theo §6.2 proposal. V là cận trên theo USD. Các hệ số sau là giả định của Scanner.

| Quyền | k_power |
| --- | ---: |
| Upgrade, upgrade program chung của pool, mint, permanent delegate | 1 |
| Freeze, quản lý stake pool | 0,5 |
| Staker của stake pool | 0,1 |

Bước 5 dùng `k_active = 1` cho các quyền được chấm và `k_pq = 1` với `pq_status = unverified`. Chưa có chứng thực PQ. Khi xác minh quyền nâng cấp đã thu hồi, kết quả tra cứu ghi `k_active = 0` và không tạo điểm giả bằng 0.

| Khi đã biết Risk | Dưới 10.000 USD | Từ 10.000 đến dưới 1 triệu USD | Từ 1 triệu USD |
| --- | --- | --- | --- |
| Multisig nhiều chữ ký hoặc DAO chờ từ 24 giờ | Thấp | Thấp | Vàng |
| PDA của program đã xác minh bất biến | Thấp | Thấp | Thấp |
| Các cấu trúc còn lại có thể xếp hạng, kể cả PDA tự quản | Thấp | Vàng | Đỏ |

Nếu thiếu điểm, PDA chưa từng hoạt động hoặc chưa xác minh được controller, hạng là **Chưa xác định**. PDA chưa tìm được program vẫn được xếp bảo thủ như khóa đơn. Phân biệt trường hợp này với việc đã biết controller nhưng thiếu ProgramData.

## Tiêu chí chấp nhận

| Mã | Tình huống và kết quả quan sát được |
| --- | --- |
| AC1 | Đường dẫn tương đối tính từ gốc monorepo. Loader fixture đòi đường dẫn tuyệt đối riêng và từ chối thư mục vận hành. |
| AC2 | Nạp hai lần cùng fixture vẫn cho hai program mẫu, đúng nguồn, slot và thời điểm. DB khác giữ nguyên khi bị từ chối. |
| AC3 | Thiếu V để trống V và Risk trong CSV, trả `null` trong JSON với `missing_value`. |
| AC4 | V bằng 0 cho điểm 0 và vẫn tham gia tổng theo khóa. |
| AC5 | Khi nhiều program cùng dự án dùng chung khóa, TVL chỉ tính một lần. |
| AC6 | Khi một dự án thiếu V, tổng TVL đầy đủ của khóa để trống. Phần đã biết và vốn hóa token vẫn đọc riêng được. |
| AC7 | Thiếu ProgramData của controller giữ điểm tính được nhưng hạng Chưa xác định, lý do `missing_controller_programdata`. |
| AC8 | Controller có ProgramData với authority null cho cấu trúc PDA bất biến. Quyền của program được tra cứu vẫn có thể tồn tại. |
| AC9 | Chỉ trả `revoked` cho chính program có bản ghi ProgramData khớp và authority null. Thiếu bản ghi trả `insufficient_data`. |
| AC10 | Lần chuỗi controller đến giới hạn ba tầng trả `controller_depth_limit` nếu còn phải lần tiếp. Squads xét cả config authority. |
| AC11 | Program tự nâng cấp qua PDA của mình được nhận diện là tự quản, không lặp vô hạn. |
| AC12 | Goki 3/5 chờ 86.400 giây giữ đúng ngưỡng, số thành viên và thời gian chờ trong kết quả phân giải. |
| AC13 | Với fixture A, tăng thời gian chờ từ 86.399 lên 86.400 giây đổi Đỏ sang Vàng, Risk vẫn là 5 triệu USD. |
| AC14 | Tiêu đề HTML phản ánh nguồn và mã snapshot trong metadata, kể cả khi nguồn thay đổi. |
| AC15 | Chỉ tính credit của lượt chạy khi có mốc DefiLlama hợp lệ. Mốc thiếu hoặc sai trả giá trị chưa biết. |
| AC16 | CLI tra đúng ID phân biệt hoa thường, khớp JSON và CSV của fixture, giữ bằng chứng và không sửa file dữ liệu. |
| AC17 | CLI phân biệt ID sai, thiếu snapshot và program ngoài snapshot bằng trạng thái và mã thoát. |

### Kiểm tra phiên bản tra cứu

CLI chấp nhận số JSON có giá trị 1, kể cả 1.0 và 1e0. Boolean, chuỗi, null, thiếu version hoặc số khác trả invalid_snapshot và mã thoát 3. Giữ nguyên điểm 0, null và thứ tự lý do.

### Công bố JSON bước 5 trên Windows

Một writer ghi file tạm cùng thư mục rồi đóng trước khi thay đích. Thử tối đa 4 lần với lỗi chia sẻ hoặc khóa Windows, kể cả lỗi 5 nếu có bản trước. Chờ 50, 100 và 200 ms. Không chạy lại scoring. Nếu nhận thấy đích đổi trong lúc chờ thì dừng. Không bảo đảm loại trừ nhiều writer đồng thời. Khi thất bại báo lỗi và tình trạng bản trước, không xóa đích. Các file CSV và HTML được ghi riêng.
