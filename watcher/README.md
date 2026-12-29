# Guard Watcher (Phần 2b)

Bot theo dõi các Authority Guard, báo động qua Telegram/Discord khi có đề xuất lạ để guardian kịp bật lockdown.

Có bộ đếm RPC, SQLite, vòng poll gom lô và hai adapter gửi tin. Bộ giải mã Guard/Proposal đọc byte thật theo `docs/data-contract.md` §3 và đã đối chiếu với account do program Authority Guard ghi ra. `npm run watch` chạy bot thật; mỗi lần gọi RPC bị chặn nếu chưa biết số credit cả đội đã dùng trong tháng. Các test thường dùng RPC giả, đồng hồ điều khiển được và fetch giả.

## Kiểm tra từ gốc repo

Dùng Node 20.19+ và npm. Đã kiểm tra trên Node 24.20.0.

```powershell
$env:SAMPLE_LIMIT = '100'
$env:LOCAL_DIR = Join-Path (Get-Location) 'local/pr7/test-offline'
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
npm --prefix watcher test -- budget.test.ts watcher.test.ts -t AC9
npm --prefix watcher test -- budget.test.ts watcher.test.ts -t AC12
```

Sau khi cài theo lockfile, chạy cả ba kịch bản bằng một lệnh tại gốc repo với LOCAL_DIR thử riêng như trên. Không cần tài khoản, khóa hay kết nối blockchain.

```powershell
npm --prefix watcher test -- -t 'demo offline'
```

- A đọc nguồn gom lô và mô phỏng E1, một đích lỗi, retry, nhắc, ACK, E7 và restart. Có 8 tin thành công, 13 credit giả.
- B dùng hai Guard cùng index, E2, ACK mơ hồ, E10 và hủy. Có 7 tin, 9 credit giả.
- C chạy AccountMonitor riêng trên cùng loại ledger, E11, E12 chưa xác minh, E13, phục hồi và quota. Có 3 tin, 7 credit giả. Chưa có nguồn account thật nối lịch monitor với runCycle.

Log của A/B ghi thời gian ms, đích tổng hợp t (Telegram) hoặc d (Discord), sự kiện và số hàng snapshot/ack/outbox. C ghi mốc outage và đích guardian hoặc ops. Đồng hồ được điều khiển trong test. Các lệnh tự kết thúc, Ctrl+C để ngắt. Không có daemon live. Nếu nhúng runLoop, hủy AbortSignal sẽ ngăn vòng tiếp theo sau khi thao tác hoặc giấc ngủ hiện tại hoàn tất.

Demo HTTP ban đầu vẫn có thể chạy riêng. Vòng poll gọi HTTP loopback, lưu SQLite tạm và gửi qua sender giả. Hai đích chính nhận E1 và mốc +1h, bốn đích nhận E7. Mở lại DB, tạo lại RPC và poll tiếp không phát trùng. Bốn lần đọc tính 4 credit mô phỏng riêng cho demo. Mốc trước P7 có 47 test. Đợt P7 kiểm tra trên Node 24.20.0 và npm 11.19.0, xem kết quả trong tasks.

Mô hình AC9 giả định 100 Guard gom một lô, 100 Pending gom một lô mỗi 2 phút. Hai lô ProgramData và mint mỗi 20 phút, một Proposal mới, một buffer và một retry mỗi ngày. Tổng 47.610 credit giả trong 30 ngày, tương ứng 4,761% ngân sách 1 triệu. Chỉ còn 2.390 credit đến mốc 5%. Chỉ dùng thêm được 2.389 credit nguyên nếu vẫn dưới 5%. Với nguồn chung, bài thử 100 Guard và 100 Pending đo 2 request, 101 Pending đo 3. Duy trì 101 Pending suốt 30 ngày sẽ lên 69.210 credit theo cùng giả định. Nếu mỗi job tự gọi RPC riêng, 100 Guard × 21.600 vòng đã đòi 2.160.000 lượt đọc Guard trước khi áp dụng ngưỡng chặn. Xem [ma trận AC](../specs/guard-watcher/tasks.md).

## Giám sát account bằng fixture

Chạy `npm --prefix watcher test -- accounts.test.ts` từ gốc repo để kiểm tra decoder, hash và E11–E13. Bộ thử dùng tài khoản tổng hợp, HTTP trên 127.0.0.1 và sender giả. Cần thêm bằng chứng mainnet đã lưu, đối chiếu hash bằng solana-verify và demo devnet như [tasks](../specs/guard-watcher/tasks.md).

`AccountMonitor.poll` nhận Guard, target, địa chỉ ProgramData cho quyền upgrade, PDA dự kiến và đích cảnh báo. Mỗi đợt lỗi RPC liên tiếp quá 15 phút tạo một E13 cho người vận hành. Transport báo quota bằng `RpcQuota` để dừng thử lại. Slot tăng khi thiếu E5/E6 đã xác minh đúng Guard, target, UpgradeProgram và slot sẽ tạo E12 chưa xác minh. Nguồn execution do bên tích hợp cung cấp. Header 45 byte chỉ đủ kiểm tra slot và authority. Hash yêu cầu payload đầy đủ sau header.

## Guard và Proposal trong Đợt 2

`pollFixture` nhận snapshot đã chuẩn hóa theo plan dev, danh sách guardian đang hoạt động theo thứ tự bitmap, index đầu do fixture chỉ định và tùy chọn `initialPending` để khởi tạo. Thời gian trong proposal tính theo giây, clock theo mili giây. Các trường 64 bit dùng bigint. Lần đọc tiếp theo lấy lại Pending và index chưa đọc được. SQLite giữ lô kết thúc gần nhất gồm cả fast_track và executed_at để kiểm tra fixture. Thời gian thực thi chưa đủ để xác minh slot cho E12.

Nguồn `idl` (`src/live.ts`) đọc account thật: `decodeGuard`/`decodeProposal` trong `src/guard-account.ts` kiểm owner, discriminator, kích thước, ô guardian trống, tag Action và phần đệm. Index đề xuất bắt đầu từ 0, PDA `["proposal", guard, index u64 LE]`. Lần đầu theo dõi một Guard, `pendingAtStart` đọc mọi Proposal đã có và chỉ giữ Pending, nên đề xuất tạo trước khi bot chạy vẫn được theo dõi (không phát E1 cho chúng).

Tên tham số Action theo khai báo trước: `UpdateConfig` dùng `threshold` cho `guardian_threshold`, `fast_track_threshold` là số nguyên (0 hoặc từ 2), và chỉ có trường thực sự đổi. `SetTokenAuthority` có `authority_type` là `MintTokens`, `FreezeAccount` hoặc `PermanentDelegate`; `new_authority` là `null` khi bỏ quyền. `Noop` và `Unlock` không khai báo trước được, luôn giữ mức Cảnh báo.

## Chạy với Guard thật

`test/fixtures/guard-accounts.json` là account do program Authority Guard ghi trên local validator (9 Proposal: mọi loại Action, đường nhanh, huỷ, một phiếu, đề xuất của guardian khi lockdown; Guard trước và sau lockdown). `test/guard-account.test.ts` giải mã chúng mà không cần mạng.

Tạo lại fixture và chạy vòng poll thật trên local validator (WSL/Linux, cần Solana CLI và bản build `devnet` của Guard; không tốn credit):

```bash
bash watcher/test/e2e/start-validator.sh <đường dẫn>/authority_guard.so   # để chạy nền
WATCHER_E2E_RPC=http://127.0.0.1:8899 WATCHER_WRITE_FIXTURES=1 npm --prefix watcher test -- guard-live.e2e.test.ts
```

Ca thứ hai tạo Guard, một đề xuất có sẵn trước khi bot chạy, rồi poll mỗi 2 giây: E10 cho đề xuất cũ (ETA còn 60 giây), E1 cho đề xuất mới, E4 khi guardian huỷ, E7 tới cả 4 đích khi lockdown, E2 khi guardian đề xuất Unlock. Code ký giao dịch chỉ nằm trong `test/guard-chain.ts`; bot không ký.

Chạy bot: điền `guard_program`, `poll_seconds` (10–3600, mặc định 120) và `external_usage_file` trong `LOCAL_DIR/watcher/watcher.config.yaml`, đặt biến môi trường RPC và kênh, rồi `npm --prefix watcher run watch`. File `LOCAL_DIR/watcher/<external_usage_file>` ghi credit cả đội đã dùng ngoài bot theo tháng UTC, ví dụ `{"2026-12": 12345}`; thiếu tháng hoặc thiếu file thì bot không gọi RPC.

### Program và mint của Guard (E11, E12)

Bot tự dò program và mint mà mỗi Guard giữ bằng `getProgramAccountsV2` (1 credit/trang) khi khởi động và mỗi ngày một lần, cộng danh sách `protected` của Guard trong cấu hình. Quyền trong extension Token-2022 (ví dụ `CloseMint`, `Pause`) phải khai báo tay vì không lọc được theo byte cố định. Mỗi `account_poll_seconds` (mặc định 1200) bot kiểm mọi target trong tối đa 2 lời gọi: quyền rời Authority PDA mà không có đề xuất đã thực thi tương ứng thì báo E11, program bị nâng cấp không qua Guard thì báo E12. Tắt tự dò bằng `discover_protected: false`. Ca thứ ba của e2e kiểm hai program nạp sẵn trong validator: một ở PDA (không báo), một ở khoá lạ (E11). Ca thứ tư deploy một program nhỏ (`WATCHER_E2E_SMALL_SO`, mặc định `target/vendor/vector/target/deploy/vector_program.so`; thiếu file thì bỏ qua), adopt vào Guard, nâng cấp rồi trả quyền qua đề xuất Guard: không có E11/E12.

### Surfpool (fork mainnet)

`test/guard-fork.e2e.test.ts` diễn tập trên fork mainnet với bản production của Guard và program Jupiter v6 thật,
tua đồng hồ qua time lock 24 giờ. Cài Surfpool trong WSL (`curl -sL https://run.surfpool.run/ | bash`, không dùng
`cargo install surfpool`), build Guard không có feature `devnet`, rồi:

```bash
surfpool start -n mainnet -p 8899 --no-tui --no-studio --no-deploy --ci -y   # trong WSL, để chạy nền
WATCHER_FORK_RPC=http://127.0.0.1:8899 WATCHER_FORK_GUARD_SO=<authority_guard.so production> npm --prefix watcher test -- guard-fork.e2e.test.ts
```

Fork đọc mainnet qua RPC công khai, không tốn credit Helius. Mỗi lần chạy nên khởi động fork mới.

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

Chỉ được hạ mức nếu giây UTC phê duyệt nhỏ hơn giây tạo Proposal. Hạn dùng là số giây Unix, tối đa 7 ngày từ thời điểm duyệt. Hash payload lấy từ nguồn bằng chứng độc lập cho đúng buffer. Tên người khai trong file bị từ chối. Gọi lại bộ đọc khi thay cấu hình. Chạy test riêng bằng `npm --prefix watcher test -- proposals.test.ts`.

## Cấu hình và dữ liệu

`LOCAL_DIR` mặc định là `local/`, đường dẫn tương đối tính từ gốc repo. Cấu hình thật đặt tại `LOCAL_DIR/watcher/watcher.config.yaml` theo [mẫu](watcher.config.example.yaml). Thay placeholder bằng số nguyên. Giới hạn tháng từ 1 đến 1.000.000, giá mỗi lần gọi dương, tối đa 5 lần thử lại, timeout 1–120.000 ms, backoff ban đầu 1–30.000 ms. Chỉ khai báo tên biến môi trường cho RPC và kênh. Khi cấu hình sender, truyền hàm tra biến theo tên và transport giả. configuredSenders từ chối fetch mặc định khi live tắt. Discord dùng đích logic `main` và Telegram dùng chat ID. Test tự tạo cấu hình giả và DB trong thư mục tạm riêng.

## Đếm credit

Mọi lần gọi đi qua `MeteredRpc.getMultipleAccounts`. Chia lô tối đa 100 địa chỉ, chuyển tiếp dataSlice khi có. Mỗi lần thử giữ chỗ trước trong SQLite, kể cả retry và timeout. Cho phép tổng sau đặt chỗ bằng 80% rồi dừng. Backoff nhân đôi, tối đa 30 giây. Timeout gửi tín hiệu hủy và giới hạn thời gian chờ kể cả khi transport bỏ qua tín hiệu.

Hàm externalUsage nhận tháng UTC và trả số credit của các nguồn **ngoài DB Watcher này**. Nếu nhóm báo tổng gồm Watcher, cần số đã tính cho Watcher tại cùng mốc để loại phần giao nhau. Khi chưa tách được hoặc thiếu dữ liệu, trả undefined để chặn. SQLite giữ mức ngoài DB cao nhất đã thấy theo tháng và tổng đặt chỗ local qua restart. Cần cơ chế phối hợp với các máy khác trước khi bật live vì chúng có thể sử dụng credit sau thời điểm đo.

## Lưu trạng thái và gửi lại

`watcher.sqlite` nằm cạnh cấu hình. Gọi `save` với snapshot và các ý định gửi trong cùng transaction. Khóa duy nhất gồm Guard, subject, event, mốc nhắc, kênh và đích. Dùng `proposal:<index>` cho đề xuất, `epoch:<mode_epoch>` cho E7 và `transition:<id>` ổn định cho các lần chuyển trạng thái khác. Mỗi lần chạy dispatch thử từng đích đang chờ một lần. Đích thành công được đánh dấu riêng. Ack lưu theo Guard và proposal. Mốc nhắc và ledger gửi được giữ qua restart.

## Cảnh báo và /ack trong vòng lặp fixture

`runLoop` trong `src/loop.ts` nhận danh sách job dev, clock, SQLite, sender và AbortSignal. Các job tương thích phải chia sẻ cùng đối tượng FixtureBatch (xem test/batch.test.ts). Tách đối tượng khi khác nguồn, mạng, commitment, schema hoặc slice. Callback đơn cũ vẫn đọc riêng. Hai pha đọc Guard và gom Pending/chỉ số mới dùng MeteredRpc theo lô tối đa 100, tuần tự. Giao E7 trước khi chờ Proposal. Mỗi Guard có checkpoint riêng, giữ con trỏ xử lý khi Proposal lỗi. Không suy ra nhất quán cùng slot giữa hai lần đọc.

Để nhận E13, cấu hình health gồm resource (mã cục bộ ổn định, không chứa URL) và operator. Có thể đặt proposalHealth riêng. Monitor dùng cùng quy tắc, mặc định resource là default. Thành công hoặc quota kết thúc chuỗi của cùng resource. Tách resource khi cần theo dõi lỗi độc lập. Không có health thì callback tương thích cũ không tạo E13.

Đầu vòng, giữ lại E1–E10 chờ xác minh Guard. Thiếu route lưu bằng chứng blocked theo từng sự kiện trong snapshot, không tự gửi lịch sử khi thêm route. Đích đã gỡ và chuyển mode cũ chưa gửi được giữ ở held để đối soát. Theo dõi số blocked và failures, không xem đây là giao thành công. Dùng một worker trên DB. Trước thay phiên bản, dừng worker và giữ bản sao nhất quán của DB. Không dùng code cũ trên checkpoint đang xử lý dở.

Dùng `guardRouting` cho từng mục guards trong cấu hình đã đọc. `primary` và `additional` là nơi nhận tin. `identities` là cặp kênh và userId đã xác thực của từng guardian, có thể khác với ID cuộc trò chuyện. Template HTTPS Explorer và Console nhận {guard} và {index}. Chỉ truyền mẫu điều hướng từ cấu hình tin cậy, không ghép bí mật vào URL. Khi thiếu Console, tin hiển thị liên kết có nhãn demo. Liên kết chỉ dùng để người nhận mở trang.

E1 lạ và E2 nhắc lúc +1h và +6h tính từ lần gửi thành công đầu tiên. Các mốc còn dưới 12h và 1h dùng E10. Nếu nhiều mốc cùng đến hạn, ưu tiên E10, sau đó là mốc tương đối gần nhất. Mỗi mốc được ghi trong snapshot. Sau ack, hủy, kết thúc, lockdown hoặc hết hạn, ý định nhắc chưa gửi bị loại. Tin đã chuyển cho transport có thể đang trên đường tới kênh.

Khi tới mốc mới, chỉ thay nhắc cũ đã thử gửi và báo lỗi. Không hủy E10 bằng nhắc thường. ACK cần Pending đọc được, đúng epoch và snapshot quyền còn hợp lệ trong giao dịch ghi. Không ACK khi Guard hoặc Proposal chưa được xác minh lại.

Handler local `handleAck` nhận danh tính từ adapter tin cậy cùng nội dung `/ack <index>` hoặc `/ack <index> <Guard>`. Phải chỉ rõ Guard nếu index xuất hiện ở nhiều Guard. Tên tự ghi trong tin nhắn không được dùng để cấp quyền. Lệnh chỉ ghi SQLite. Chưa có adapter nhận lệnh thật từ Telegram hoặc Discord. Test chạy bằng `npm --prefix watcher test -- proposals.test.ts`.

Worker giữ quyền xử lý một bản ghi trong 60 giây. Worker cũ không thể ghi đè kết quả sau khi worker khác nhận lại bản ghi. Nếu kênh đã nhận nhưng tiến trình chết trước khi SQLite ghi thành công, lần gửi sau có thể trùng. Cơ chế này không bảo đảm exactly-once qua mạng.

- Spec: `specs/guard-watcher/spec.md`, `plan.md`, `tasks.md`. Bắt đầu từ Đợt 1 trong `tasks.md` (không phụ thuộc Authority Guard).
- Công nghệ: TypeScript, Node 20+, SQLite, Vitest.
- Quy tắc cho AI: `watcher/CLAUDE.md`.
