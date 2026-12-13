# Hợp đồng dữ liệu giữa các phần

File này mô tả dữ liệu mà một phần tạo ra và phần khác đọc. Đổi định dạng thì sửa file này trong cùng PR.
Những dòng ghi "cần xác nhận" là mình đoán từ tên cột; người làm Scanner sửa lại cho đúng.

## 1. `local/data/risk_scores.csv` (Scanner tạo; MCP và Console đọc)

Mỗi dòng là một quyền trên một đối tượng (program hoặc mint).

| Cột | Ý nghĩa |
| --- | --- |
| `authority_type` | Loại quyền: `upgrade`, `mint`, `freeze`, `permanent_delegate`, quyền của stake pool… |
| `target` | Địa chỉ program, mint hoặc pool chịu quyền đó |
| `project` | Slug dự án (theo DefiLlama) |
| `confidence` | Mức tin cậy của nhãn dự án: `cao`, `cao_mo_hinh`, `vua`… |
| `key` | Khoá thực sự nắm quyền sau khi lần qua multisig, PDA (cần xác nhận) |
| `v` | Giá trị bị đe doạ (USD), là giới hạn trên |
| `pubkey` | Địa chỉ được ghi làm authority on-chain (cần xác nhận) |
| `key_type` | `wallet`, `squads_v3`, `squads_v4`, `spl_governance`, `pda_unknown`… |
| `owner_program` | Program sở hữu account của `pubkey` |
| `multisig` | Địa chỉ multisig, nếu có |
| `threshold`, `n_members` | Ngưỡng ký và số thành viên multisig |
| `time_lock_s` | Time lock tính bằng giây |
| `structure` | Mô tả cấu trúc khoá bằng lời |
| `k_pq`, `k_active`, `k_power` | Các hệ số trong công thức rủi ro |
| `risk` | Điểm rủi ro |
| `tier` | Hạng: `Đỏ`, `Vàng`, `Thấp` |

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
