# Scanner: khoá nào điều khiển program, và bao nhiêu tiền thực sự bị ảnh hưởng

[Thiết kế](plan.md) · [Tiến độ và kiểm tra](tasks.md) · [Hợp đồng dữ liệu](../../docs/data-contract.md)

Trạng thái: viết lại 31/12/2026 theo kế hoạch sau góp ý mentor. Authority Guard là sản phẩm chính; Scanner là bằng chứng
cho thấy ai cần Guard và vì sao.

## 1. Phạm vi

- Đo sâu hai protocol: **Raydium** (AMM v4, CPMM, CLMM, Stable AMM) và **Orca** (Whirlpools, Token Swap V2, Aquafarm).
  Danh sách program và cách tìm vault nằm trong `scanner/demo/cases.py`.
- Dừng mở rộng số program, model và nguồn dữ liệu mới. LightGBM chỉ còn vai trò gợi ý nhãn.
- Không làm: model mới, quét thêm program ngoài case, công cụ MCP mới, x402.

## 2. Lỗi của bản cũ

Mỗi program nhận toàn bộ TVL của dự án. Snapshot 12/12: 725 dòng upgrade của 173 dự án cộng ra 34,9 tỷ USD, trong khi
TVL không trùng chỉ khoảng 4,4 tỷ USD. Orca bị báo 198 triệu USD sau một ví đơn (hạng Đỏ), nhưng ví đó giữ Token Swap V2
của SDK cũ; Whirlpool (program chính) dùng Squads 5/12, time lock 24 giờ. Mint dùng cả vốn hoá làm thiệt hại.

## 3. Hai kết quả riêng cho mỗi quyền

Không nhân thành một điểm. Hạng chỉ suy ra khi cả hai có bằng chứng.

**Khoá khó chiếm đến đâu** (`control`), đọc bằng luật cố định từ chain:
- số chữ ký Ed25519 phải giả (`q_keys`) và các khoá đó; time lock / thời gian chờ (`delay_s`); `config_authority`;
  có người ký hậu lượng tử (guardian hoặc thành viên Falcon qua Vector) hay không (`pq_signer`).
- Multisig không loại bỏ rủi ro lượng tử, chỉ tăng số khoá phải phá. Time lock chỉ có ích khi có người phát hiện và chặn.
- `status`: `resolved`, `no_key` (program bất biến), `pq_blocked` (mọi đường bị người ký Falcon chặn), `unknown`.

**Chiếm được thì ảnh hưởng gì** (`impact`):

| Quyền | Kẻ tấn công làm được gì | Số tiền ghi vào báo cáo |
| --- | --- | --- |
| Upgrade | Thay code, dùng PDA của program để rút tài sản | `v_direct`: tài sản trong các vault do PDA của chính program ký |
| Mint | In thêm token | Vốn hoá chỉ là bối cảnh (`v_context`), không ghi là thiệt hại |
| Freeze | Đóng băng tài khoản | Không quy ra tiền |
| Stake pool manager, staker | Đổi cấu hình / phân bổ stake | Ghi theo quyền, không gán cả pool |

**Ba mức tin cậy của số tiền** (`v_status`), theo độ phủ = tổng `v_direct` các program của dự án / TVL DefiLlama:
- `measured`: độ phủ 80–110%. Cộng từ các vault tìm được, kèm địa chỉ và slot.
- `partial`: dưới 80%. Hiển thị "ít nhất X USD".
- `upper_bound`: chỉ biết TVL dự án (`v_upper`). Hiển thị "chưa đo", **không bao giờ xếp Đỏ**.
- `needs_review`: trên 110%, có thể gán nhầm vault.

**Hạng**:
- Đỏ: `v_direct` từ 1 triệu USD **và** khoá là ví đơn hoặc multisig có thời gian chờ dưới 24 giờ.
- Vàng: từ 1 triệu USD sau thời gian chờ từ 24 giờ, hoặc từ 10.000 USD với thời gian chờ dưới 24 giờ.
- Thấp: còn lại; quyền không quy ra tiền; `no_key`; `pq_blocked`.
- Chưa xác định: `control = unknown`, hoặc `v_status` là `upper_bound` / `needs_review`.

## 4. Đo tiền và kiểm chứng

Cách tính `v_direct` (step3m_vaults):
1. Vault lấy từ account pool của program (CLMM, Whirlpools, Token Swap) hoặc PDA authority cố định (AMM v4, CPMM), và từ
   adapter DefiLlama (Stable AMM, Aquafarm).
2. Đọc từng token account qua RPC: số dư, chủ sở hữu, slot.
3. Chủ phải là PDA của program (chính account pool, PDA([pool]), PDA có seeds đã biết, hoặc step3j xác nhận).
4. Chỉ cộng token có giá DefiLlama tin cậy (confidence ≥ 0,9); mỗi vault một lần.
5. So tổng với TVL để biết độ phủ.

Chưa gồm: SOL gốc, tài sản đang stake, tiền gửi sang program khác, token kém thanh khoản. Báo cáo ghi rõ.

Solscan (gói Complimentary, 150 triệu CU): tìm token trong vault (portfolio) và đối chiếu số dư. Solscan không ghi slot nên
số cuối cùng luôn là số RPC.

| Kiểm tra | Cách làm | Đạt khi |
| --- | --- | --- |
| Authority | Đọc ProgramData qua Helius và RPC thứ hai | Khớp 100%; lệch snapshot thì đọc lại và chấm lại |
| Số tiền | Tổng `v_direct` / TVL DefiLlama | 80–110% measured; dưới 80% partial; trên 110% lỗi cần xem |
| Program thuộc dự án | Nguồn độc lập: adapter, OtterSec, tài liệu, security.txt, nhãn Solscan | Từ 2 nguồn |
| Lỗi cũ không quay lại | Test Orca | Program cũ không nhận TVL của cả dự án |
| Tác động là thật | Test fork của Guard (phần Guard) | Ngoài Scanner |

Mốc 80–110% là đề xuất, chốt lại sau khi đo protocol đầu tiên.

## 5. Tiêu chí chấp nhận

| Mã | Tình huống và kết quả |
| --- | --- |
| AC1, AC2 | Loader fixture: đường dẫn tuyệt đối riêng, nạp lại không đổi |
| AC9 | `revoked` chỉ khi ProgramData khớp có authority null |
| AC13 | Thời gian chờ 86.399 → 86.400 giây đổi ngưỡng "yếu" sang "mạnh" |
| AC16, AC17 | CLI tra cứu đọc `program_risk.json` phiên bản 2 |
| AC20–AC24 | q: ví 1, Squads m/n là m (chỉ Vote, cần Execute), config authority là đường thay thế, Falcon chặn |
| AC25, AC26, AC39 | Đường cong S(k) trên `v_direct`; mỗi vault tính một lần |
| AC30 | Dự án đo đủ: program không giữ vault có `v_direct = 0`, Thấp |
| AC31 | Đo 30%: program có vault là partial ("ít nhất"); program không đo là upper_bound, Chưa xác định |
| AC32 | `v_direct` chỉ gồm vault của PDA chính program; program con do PDA nắm chỉ là bằng chứng |
| AC35, AC44 | Guardian / thành viên Falcon: `pq_signer`, mọi đường bị chặn thì `pq_blocked`, Thấp |
| AC36, AC37 | Program tự quản: Chưa xác định; PDA của program bất biến: `no_key`, Thấp |
| AC38 | DAO: số ví nạp nhiều nhất đủ ngưỡng, chờ biểu quyết + hold-up |
| AC40 | `program_risk.json` phiên bản 2 có `control`, `impact`, `tier` |
| AC41 | Độ phủ trên 110%: `needs_review`, Chưa xác định |
| AC42 | Mint, freeze: `not_monetary`, vốn hoá chỉ ở `v_context` |
| AC43 | Orca: Token Swap V2 không còn Đỏ với 198 triệu USD; chỉ có TVL thì Chưa xác định |
| AC45 | PDA "amm authority" của Raydium AMM v4 suy ra đúng `5Q544f…`; vault Whirlpool phải do chính pool ký |
