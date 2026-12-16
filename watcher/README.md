# Guard Watcher (Phần 2b)

Bot theo dõi các Authority Guard, báo động qua Telegram/Discord khi có đề xuất lạ để guardian kịp bật lockdown.

Đợt 1 đã có bộ đếm RPC, SQLite và hai adapter gửi tin. Phát triển trên `dev/mcp-watcher`. Live tắt vì chưa có nguồn ngân sách chung đáng tin cậy. Các test dùng RPC giả, đồng hồ điều khiển được và fetch giả.

## Kiểm tra từ gốc repo

Dùng Node 20.19+ và npm. Đã kiểm tra trên Node 24.20.0.

```powershell
$env:SAMPLE_LIMIT = '100'
npm --prefix watcher ci
npm --prefix watcher run lint
npm --prefix watcher run typecheck
npm --prefix watcher run build
npm --prefix watcher test
```

## Demo và kiểm toán ngoại tuyến

Sau bước cài đặt, tại gốc repo chạy với `SAMPLE_LIMIT=100` như trên.

```powershell
npm --prefix watcher test -- proposals.test.ts -t 'loop with metered fake RPC'
npm --prefix watcher test -- budget.test.ts watcher.test.ts -t 'AC9|AC12'
```

Demo là bài thử tích hợp. Vòng poll gọi HTTP loopback, lưu SQLite tạm và gửi qua sender giả. Hai đích chính nhận E1 và mốc +1h, bốn đích nhận E7. Mở lại DB, tạo lại RPC và poll tiếp không phát trùng. Bốn lần đọc tính 4 credit mô phỏng riêng cho demo. Đã chạy lại 47/47 test với lint, typecheck và build đạt trên Node 24.20.0.

Mô hình AC9 giả định 100 Guard gom một lô, 100 Pending gom một lô mỗi 2 phút. Hai lô ProgramData và mint mỗi 20 phút, một Proposal mới, một buffer và một retry mỗi ngày. Tổng 47.610 credit giả trong 30 ngày, tương ứng 4,761% ngân sách 1 triệu. Chỉ còn 2.390 credit đến mốc 5%. Vòng fixture đọc từng job nên cần nguồn gom lô liên Guard trước khi bật live. Nếu mỗi job tự gọi RPC riêng, 100 Guard × 21.600 vòng đã đòi 2.160.000 lượt đọc Guard trước khi áp dụng ngưỡng chặn. Xem [ma trận AC](../specs/guard-watcher/tasks.md).

## Giám sát account bằng fixture

Chạy `npm --prefix watcher test -- accounts.test.ts` từ gốc repo để kiểm tra decoder, hash và E11–E13. Bộ thử dùng tài khoản tổng hợp, HTTP trên 127.0.0.1 và sender giả. Cần thêm bằng chứng mainnet đã lưu, đối chiếu hash bằng solana-verify và demo devnet như [tasks](../specs/guard-watcher/tasks.md).

`AccountMonitor.poll` nhận Guard, target, địa chỉ ProgramData cho quyền upgrade, PDA dự kiến và đích cảnh báo. Mỗi đợt lỗi RPC liên tiếp quá 15 phút tạo một E13 cho người vận hành. Transport báo quota bằng `RpcQuota` để dừng thử lại. Slot tăng khi thiếu E5/E6 đã xác minh đúng Guard, target, UpgradeProgram và slot sẽ tạo E12 chưa xác minh. Nguồn execution do bên tích hợp cung cấp. Header 45 byte chỉ đủ kiểm tra slot và authority. Hash yêu cầu payload đầy đủ sau header.

## Guard và Proposal trong Đợt 2

`pollFixture` nhận snapshot đã chuẩn hóa theo plan dev, danh sách guardian đang hoạt động theo thứ tự bitmap, index đầu do fixture chỉ định và tùy chọn `initialPending` để khởi tạo. Thời gian trong proposal tính theo giây, clock theo mili giây. Các trường 64 bit dùng bigint. Lần đọc tiếp theo lấy lại Pending và index chưa đọc được. SQLite giữ lô kết thúc gần nhất gồm cả fast_track và executed_at để kiểm tra fixture. Thời gian thực thi chưa đủ để xác minh slot cho E12.

Chưa có IDL. Adapter chỉ nhận fixture. Cần owner Guard cung cấp IDL, discriminator, layout Action, quy tắc index và account mẫu đi kèm để so với fixture hiện có trước khi bật decoder live.

## Khai báo trước

Nguồn tin cậy do người vận hành quản lý là `LOCAL_DIR/watcher/watcher.config.yaml`. Sau khi xác thực người khai bằng quy trình của nhóm, người vận hành ghi `allowed_expecters` và `expectation_approval` gồm actor đã xác thực, approved_at dạng chuỗi giây UTC và sha256 của toàn bộ byte file đã duyệt. Mỗi file thuộc một người khai. Giữ quyền sửa cấu hình riêng với quyền gửi YAML. `loadExpectations(loadConfig())` đọc đúng `LOCAL_DIR/watcher/expectations.yaml`. File đổi dù một byte cần duyệt lại. Sai digest, hết hạn hoặc lỗi đọc giữ nguyên mức cảnh báo.

Ví dụ cấu trúc YAML với placeholder cần thay trước khi duyệt

```yaml
- guard: "<guard>"
  action: UpgradeProgram
  params:
    program: "<program>"
    buffer: "<buffer>"
    spill: "<spill>"
  sha256: "<hash_payload>"
  valid_until: 1700000000
  reason: "<release>"
```

Hạn dùng là số giây Unix, tối đa 7 ngày từ thời điểm duyệt. Hash payload lấy từ nguồn bằng chứng độc lập cho đúng buffer. Tên người khai trong file bị từ chối. Gọi lại bộ đọc khi thay cấu hình. Chạy test riêng bằng `npm --prefix watcher test -- proposals.test.ts`.

## Cấu hình và dữ liệu

`LOCAL_DIR` mặc định là `local/`, đường dẫn tương đối tính từ gốc repo. Cấu hình thật đặt tại `LOCAL_DIR/watcher/watcher.config.yaml` theo [mẫu](watcher.config.example.yaml). Thay placeholder bằng số nguyên. Giới hạn tháng từ 1 đến 1.000.000, giá mỗi lần gọi dương, tối đa 5 lần thử lại, timeout 1–120.000 ms, backoff ban đầu 1–30.000 ms. Chỉ khai báo tên biến môi trường cho RPC và kênh. Khi cấu hình sender, truyền hàm tra biến theo tên. Discord dùng đích logic `main` và Telegram dùng chat ID. Test tự tạo cấu hình giả và DB trong thư mục tạm riêng.

## Đếm credit

Mọi lần gọi đi qua `MeteredRpc.getMultipleAccounts`. Chia lô tối đa 100 địa chỉ, chuyển tiếp dataSlice khi có. Mỗi lần thử giữ chỗ trước trong SQLite, kể cả retry và timeout. Cho phép tổng sau đặt chỗ bằng 80% rồi dừng. Backoff nhân đôi, tối đa 30 giây. Timeout gửi tín hiệu hủy và giới hạn thời gian chờ kể cả khi transport bỏ qua tín hiệu.

Hàm externalUsage nhận tháng UTC và trả số credit của các nguồn **ngoài DB Watcher này**. Nếu nhóm báo tổng gồm Watcher, cần số đã tính cho Watcher tại cùng mốc để loại phần giao nhau. Khi chưa tách được hoặc thiếu dữ liệu, trả undefined để chặn. SQLite giữ mức ngoài DB cao nhất đã thấy theo tháng và tổng đặt chỗ local qua restart. Cần cơ chế phối hợp với các máy khác trước khi bật live vì chúng có thể sử dụng credit sau thời điểm đo.

## Lưu trạng thái và gửi lại

`watcher.sqlite` nằm cạnh cấu hình. Gọi `save` với snapshot và các ý định gửi trong cùng transaction. Khóa duy nhất gồm Guard, subject, event, mốc nhắc, kênh và đích. Dùng `proposal:<index>` cho đề xuất, `epoch:<mode_epoch>` cho E7 và `transition:<id>` ổn định cho các lần chuyển trạng thái khác. Mỗi lần chạy dispatch thử từng đích đang chờ một lần. Đích thành công được đánh dấu riêng. Ack lưu theo Guard và proposal. Mốc nhắc và ledger gửi được giữ qua restart.

## Cảnh báo và /ack trong vòng lặp fixture

`runLoop` trong `src/loop.ts` nhận danh sách job dev, clock, SQLite, sender và AbortSignal. Một vòng chạy tuần tự qua các Guard rồi dispatch outbox. Dùng `guardRouting` cho từng mục guards trong cấu hình đã đọc. `primary` và `additional` là nơi nhận tin. `identities` là cặp kênh và userId đã xác thực của từng guardian, có thể khác với ID cuộc trò chuyện. Template HTTPS Explorer và Console nhận {guard} và {index}. Khi thiếu Console, tin hiển thị liên kết có nhãn demo. Liên kết chỉ dùng để người nhận mở trang.

E1 lạ và E2 nhắc lúc +1h và +6h tính từ lần gửi thành công đầu tiên. Các mốc còn dưới 12h và 1h dùng E10. Nếu nhiều mốc cùng đến hạn, ưu tiên E10, sau đó là mốc tương đối gần nhất. Mỗi mốc được ghi trong snapshot. Sau ack, hủy, kết thúc, lockdown hoặc hết hạn, ý định nhắc chưa gửi bị loại. Tin đã chuyển cho transport có thể đang trên đường tới kênh.

Handler local `handleAck` nhận danh tính từ adapter tin cậy cùng nội dung `/ack <index>` hoặc `/ack <index> <Guard>`. Phải chỉ rõ Guard nếu index xuất hiện ở nhiều Guard. Tên tự ghi trong tin nhắn không được dùng để cấp quyền. Lệnh chỉ ghi SQLite. Chưa có adapter nhận lệnh thật từ Telegram hoặc Discord. Test chạy bằng `npm --prefix watcher test -- proposals.test.ts`.

Worker giữ quyền xử lý một bản ghi trong 60 giây. Worker cũ không thể ghi đè kết quả sau khi worker khác nhận lại bản ghi. Nếu kênh đã nhận nhưng tiến trình chết trước khi SQLite ghi thành công, lần gửi sau có thể trùng. Cơ chế này không bảo đảm exactly-once qua mạng.

- Spec: `specs/guard-watcher/spec.md`, `plan.md`, `tasks.md`. Bắt đầu từ Đợt 1 trong `tasks.md` (không phụ thuộc Authority Guard).
- Công nghệ: TypeScript, Node 20+, SQLite, Vitest.
- Quy tắc cho AI: `watcher/CLAUDE.md`.
