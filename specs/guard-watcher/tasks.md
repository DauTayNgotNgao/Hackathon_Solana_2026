# Guard Watcher: danh sách việc (tasks)

Mỗi việc: viết code kèm test, chạy test, báo lại đã đổi gì, đã chạy lệnh gì, kết quả, credit đã dùng.
Không deploy, không push. Làm trên branch riêng, ví dụ `feat/guard-watcher`.

## Đợt 1: làm được ngay, chưa cần Authority Guard

- [ ] W1.1 Khung `watcher/` (TypeScript, Vitest, ESLint), `watcher.config.example.yaml`, `README.md`.
- [ ] W1.2 `rpc.ts`: bọc RPC, đếm credit theo bảng cấu hình, dừng ở 80%, thử lại khi lỗi. Test với RPC giả.
- [ ] W1.3 `decode.ts` cho ProgramData, buffer và mint (SPL Token, Token-2022). Test bằng account mainnet thật đã lưu làm fixture.
- [ ] W1.4 `hash.ts`. Test so với kết quả `solana-verify get-executable-hash` trên một file `.so` mẫu.
- [ ] W1.5 `store.ts` (SQLite trong `LOCAL_DIR`) và cơ chế không gửi trùng khi khởi động lại (AC7).
- [ ] W1.6 `channels/telegram.ts`, `channels/discord.ts`, bộ gửi giả cho test.
- [ ] W1.7 Sự kiện E11, E12, E13 (không phụ thuộc Guard): theo dõi một program devnet bất kỳ.

## Đợt 2: theo dõi Guard (dùng bộ giải mã viết tay theo plan của Authority Guard)

- [ ] W2.1 Bộ giải mã Guard và Proposal viết tay + fixture tự tạo theo `specs/authority-guard/plan.md`.
- [ ] W2.2 `diff.ts`: sinh E1–E10 từ hai ảnh chụp. Test bảng ca.
- [ ] W2.3 `expectations.ts`: nạp YAML, khớp đủ tham số, quy tắc "chỉ hạ mức, không tắt". Test AC2, AC3.
- [ ] W2.4 `alerts.ts`: định dạng tin, lịch báo lặp, `/ack`. Test AC4, AC5 với đồng hồ giả.
- [ ] W2.5 Test tích hợp với RPC giả cho cả kịch bản tấn công.

## Đợt 3: khi Authority Guard đã có IDL và chạy trên devnet

- [ ] W3.1 Thay bộ giải mã viết tay bằng bộ sinh từ IDL; giữ test cũ để chắc kết quả giống nhau.
- [ ] W3.2 Chạy thật trên devnet: tạo đề xuất lạ, đo thời gian tới khi nhận tin (AC1).
- [ ] W3.3 Lệnh `/expect` trên Telegram (phụ), chỉ nhận từ `allowed_expecters`.
- [ ] W3.4 Gắn link lockdown của Migration Console vào tin báo.

## Đợt 4: sau demo

- [ ] W4.1 Chế độ công khai: tìm mọi Guard trên chain, xuất `alerts.json` cho Console.
- [ ] W4.2 Hướng dẫn chạy bot miễn phí lâu dài.

## Câu hỏi cần trả lời trước khi bắt đầu Đợt 2

- Authority Guard có phát sự kiện (Anchor `emit!`) không? Nếu có, bot đọc log giao dịch được, nhưng tốn credit hơn. Bản nháp: không cần, bot so trạng thái account.
- Trường `fast_track` trong Proposal đã chốt chưa (xem `specs/authority-guard/spec.md`)?
