# Migration Console: đặc tả (spec)

Trạng thái: đã làm xong, chạy trên devnet, chưa audit (cập nhật 30/12/2026; bản đầu 13/12/2026). Người phụ trách: Hưng.
Phụ thuộc: kết quả Scanner (Phần 1) và program Authority Guard.

## 1. Vấn đề

Scanner chỉ ra quyền nào đang gặp rủi ro, nhưng chủ dự án vẫn cần một cách dễ, ít sai để đưa
quyền đó vào Authority Guard. Đổi authority bằng dòng lệnh rất dễ nhầm: chỉ cần gõ sai một địa chỉ là mất quyền vĩnh viễn.

## 2. Người dùng

- **Chủ dự án hoặc kỹ sư của dự án:** người đang giữ upgrade authority hoặc mint authority.
- **Người xem (giám khảo, nhà đầu tư):** chỉ xem rủi ro của một dự án, không ký gì.

## 3. Luồng chính

1. **Tra cứu:** nhập địa chỉ program, mint hoặc tên dự án. Console hiện các quyền, khoá đang giữ,
   loại khoá (ví thường, Squads, PDA…), hạng rủi ro và V từ Scanner. Có kèm thời điểm chụp dữ liệu
   (slot, ngày). Nếu dữ liệu Scanner cũ hơn 24 giờ, đọc lại trực tiếp từ RPC.
2. **Kết nối ví:** Console kiểm tra ví đang kết nối có đúng là authority hiện tại không. Nếu là vault
   Squads, Console tạo giao dịch dạng đề xuất để đưa vào Squads thay vì ký trực tiếp.
3. **Tạo Guard:** chọn operator (mặc định là ví hoặc vault hiện tại), nhập địa chỉ guardian Vector,
   threshold, delay. Có giải thích từng tham số bằng lời dễ hiểu.
4. **Đăng ký guardian Falcon:** hướng dẫn chạy `falcon-keygen` trên máy của người dùng. Console
   **không bao giờ** nhận khoá riêng Falcon. Console chỉ nhận khoá công khai rồi tạo giao dịch khởi tạo tài khoản Vector.
5. **Chuyển quyền:** tạo giao dịch `adopt_program` hoặc `adopt_mint`. Trước khi ký, hiện bảng
   so sánh trước và sau, và yêu cầu người dùng gõ lại 4 ký tự cuối của địa chỉ program.
6. **Xác minh:** đọc lại từ chuỗi, hiện "Đã bảo vệ" kèm link explorer. Scanner lần sau sẽ xếp quyền này vào loại `pda_program` thuộc Authority Guard.
7. **Diễn tập (chỉ trên devnet):** mô phỏng operator bị lộ khoá, guardian bật lockdown, xem đề xuất của kẻ tấn công thất bại.
8. **Phục hồi (`/recover/`, thêm 29/12/2026):** khi khoá operator bị lộ, guardian bật lockdown, đề xuất Unlock kèm
   operator mới, các guardian khác duyệt, hết thời gian chờ thì ai cũng thực thi được. Trang này ký bằng ví, nên chỉ dùng
   được cho guardian là ví Ed25519. Guardian Falcon phải ký ngoài Console (Console không nhận khoá riêng).

## 4. Ngoài phạm vi (v0.1)

- Mainnet. Console mặc định dùng devnet; bật mainnet cần cờ rõ ràng và cảnh báo "chưa audit".
- Ký Falcon trong trình duyệt, trừ trang diễn tập với khoá demo công khai (câu hỏi mở 1, chốt ngày 18/12/2026).
- Tài khoản người dùng, đăng nhập, lưu dữ liệu riêng.

## 5. Tiêu chí chấp nhận

1. Tra một program đã có trong Scanner thì hiện đúng authority và hạng rủi ro như `program_risk.json` (trước đây ghi `risk_scores.csv`; đổi ngày 18/12/2026).
2. Tra một program không có trong Scanner thì đọc được authority trực tiếp từ RPC.
3. Ví không phải authority hiện tại thì không bấm được bước chuyển quyền.
4. Sai 4 ký tự xác nhận thì không tạo giao dịch.
5. Sau khi chuyển quyền trên devnet, bước xác minh đọc ra authority bằng authority PDA của Guard.
6. Không có chỗ nào trong Console nhận hay lưu khoá riêng.
7. Mọi lời gọi RPC đều có đếm credit; khi dùng Helius, dừng ở 80% hạn mức (theo `CLAUDE.md`).
8. Kịch bản diễn tập chạy hết trên devnet chỉ bằng nút bấm, không cần dòng lệnh (bước ký Falcon dùng khoá demo công khai).
9. Đề xuất Unlock bắt buộc có operator mới, khác operator hiện tại, không phải guardian (luật AC15 của Guard). Người đề
   xuất và người duyệt đều phải gõ lại 4 ký tự cuối của địa chỉ operator mới; sai thì không tạo giao dịch.
10. Diễn tập chạy hết vòng phục hồi: sau Unlock, chain cho thấy Guard ở Normal với operator mới, khoá operator cũ không
    đề xuất được nữa, đề xuất cũ của kẻ tấn công vẫn không thực thi được.

## 6. Câu hỏi còn mở

1. ~~Bước ký Falcon trong diễn tập: CLI hay khoá demo công khai?~~ **Chốt 18/12/2026: khoá demo công khai, chỉ devnet**, ghi rõ trên giao diện;
   form tạo Guard thật từ chối khoá này làm guardian.
2. Dữ liệu Scanner đưa vào Console bằng file JSON tĩnh hay qua MCP gateway (Phần 2)? Bản nháp dùng JSON tĩnh trước.
