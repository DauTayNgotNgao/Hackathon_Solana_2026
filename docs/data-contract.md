# Hợp đồng dữ liệu giữa các phần

File này mô tả dữ liệu mà một phần tạo ra và phần khác đọc. Đổi định dạng thì sửa file này trong cùng PR.
Những dòng ghi "cần xác nhận" là mình đoán từ tên cột; người làm Scanner sửa lại cho đúng.

## 1. `local/data/risk_scores.csv` (Scanner tạo)

Mỗi dòng là một quyền trên một đối tượng (program hoặc mint).

| Cột | Ý nghĩa |
| --- | --- |
| `authority_type` | Loại quyền: `upgrade`, `mint`, `freeze`, `permanent_delegate`, quyền của stake pool… |
| `target` | Địa chỉ program, mint hoặc pool chịu quyền đó |
| `project` | Slug dự án (theo DefiLlama) |
| `confidence` | Mức tin cậy của nhãn dự án: `cao`, `cao_mo_hinh`, `vua`… |
| `key` | Địa chỉ authority ghi nhận trên chain |
| `v` | Cận trên theo USD. Ô trống là chưa biết, số 0 là giá trị đã biết |
| `source`, `listed_by` | Nguồn nhãn và dự án liệt kê mint (nếu có) |
| `bucket`, `price` | Nhóm giá trị và giá token khi có dữ liệu |
| `m`, `n`, `time_lock_seconds` | Ngưỡng ký, số thành viên và thời gian chờ khi xác định được |
| `detail`, `chain`, `note` | Bằng chứng về cấu trúc, chuỗi controller và ghi chú cần xác minh |
| `structure` | Mô tả cấu trúc khoá bằng lời |
| `k_pq`, `k_active`, `k_power` | Các hệ số trong công thức rủi ro |
| `risk` | Điểm rủi ro |
| `tier` | Đỏ, Vàng, Thấp hoặc Chưa xác định |
| `pq_status` | `unverified` khi chưa có chứng thực PQ và đang giả định k_pq = 1 |
| `has_missing`, `missing_reasons` | Cờ thiếu dữ liệu và các mã lý do phân cách bằng dấu chấm phẩy |

Khi thiếu V, ô `risk` để trống. Nếu thiếu bằng chứng về controller, điểm tính được vẫn có thể đi kèm hạng Chưa xác định.
Trong `key_scores.csv`, cột `known_*` chỉ cộng phần đã biết. Tổng của nhóm giá trị chưa đủ dữ liệu để trống.

### Tra cứu upgrade authority

Bước 5 ghi `local/data/program_risk.json` phiên bản 1. Trường `snapshot` lưu nguồn, slot và thời điểm.
Trường `programs` ánh xạ program ID sang kết quả kèm `evidence` và `missing_reasons`.
MCP và Console đọc file này. CLI cũng tra cứu trực tiếp theo program ID, phân biệt hoa thường. Trạng thái `revoked` đòi hỏi bản ghi ProgramData khớp có authority null.
Thiếu bản ghi trả về `insufficient_data`. Program ngoài snapshot trả về `not_found`.

## 2. JSON cho Console và MCP (chưa có; Scanner sẽ tạo)

Theo `specs/migration-console/plan.md` mục 3:

- `snapshot.json`: slot, thời điểm, giá SOL, commit của lần chạy.
- `projects.json`: mỗi dự án gồm slug, tên, V, hạng và danh sách quyền.
- `authorities/<key>.json`: quyền theo từng khoá.

Cần chốt giữa người làm Scanner và người làm Console trước khi viết code.

## 3. Account của Authority Guard (Guard program tạo; Console và Watcher đọc)

Định nghĩa trong `specs/authority-guard/plan.md` mục 2. Khi đã có code, IDL do Anchor sinh ra là nguồn chuẩn.
Đổi thứ tự hoặc kiểu trường là thay đổi phá vỡ: báo người làm Watcher và Console.

## 4. Scanner nhận diện Guard

Khi một authority là Authority PDA của Authority Guard, Scanner xếp `key_type = pda_program`,
`owner_program = <program ID của Authority Guard>`. Cần thêm vào Scanner sau khi Guard có program ID trên devnet.
