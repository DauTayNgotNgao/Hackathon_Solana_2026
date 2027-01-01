# Guard Watcher: danh sách việc (tasks)

Mỗi việc: viết code kèm test, chạy test, báo lại đã đổi gì, đã chạy lệnh gì, kết quả, credit đã dùng.
Không deploy, không push. Làm trên `dev/mcp-watcher`.

## Kiểm toán bàn giao ngoại tuyến trước P7

Node 24.20.0, npm 11.19.0, SAMPLE_LIMIT=100. [Lệnh tái hiện](../../watcher/README.md). Lint, typecheck, build và 47/47 test đạt. Chưa chạy dịch vụ thật. Không có credit thật.

| AC | Bằng chứng | Trạng thái |
| --- | --- | --- |
| AC1 | [guard-live.e2e.test.ts](../../watcher/test/guard-live.e2e.test.ts) trên local validator: E1 39 ms sau khi đề xuất được xác nhận, poll 2 giây. Devnet chưa chạy | Đạt local, chờ devnet |
| AC2–AC3 | [proposals.test.ts](../../watcher/test/proposals.test.ts) kiểm tra E1, E2 và hash sai hoặc thiếu | Đạt fixture |
| AC4–AC5 | Cùng file, kiểm tra ETA, ack, dừng nhắc, E7 tới mọi đích và kịch bản HTTP loopback | Đạt với clock và sender giả |
| AC6 | [accounts.test.ts](../../watcher/test/accounts.test.ts) kiểm tra đổi hoặc mất authority | Đạt tổng hợp |
| AC7 | [watcher.test.ts](../../watcher/test/watcher.test.ts) và vòng poll trong proposals.test.ts mở lại SQLite sau gửi, lỗi một kênh và lockdown | Đạt local sau khi ghi thành công |
| AC8 | accounts.test.ts kiểm tra E13, mốc 15 phút, phục hồi và quota | Đạt HTTP giả |
| AC9 | [budget.test.ts](../../watcher/test/budget.test.ts) kiểm tra 30 ngày, watcher.test.ts kiểm tra dừng tại 80% qua restart | Đạt mô phỏng theo giả định §5 |
| AC10 | Rà source, config example và AC14 trong watcher.test.ts, inject biến theo tên | Đạt kiểm tra tĩnh và fetch giả |
| AC11 | Rà mã watcher/src và các import, không phát hiện thao tác ký hoặc tạo giao dịch | Kiểm tra tĩnh |
| AC12–AC14 | watcher.test.ts kiểm tra budget, timeout, UTC, SQLite, lease, ack, config và adapter | Đạt local |
| AC15–AC16 | accounts.test.ts kiểm tra decoder, SHA-256, E11–E13, đối chiếu E5/E6 | Đạt fixture. W1.3, W1.4, W1.7 còn mở |
| AC17 | [guard-account.test.ts](../../watcher/test/guard-account.test.ts) giải mã 2 Guard và 9 Proposal do program thật ghi | Đạt |
| AC18–AC20 | proposals.test.ts kiểm tra E1–E10, YAML đã ghim digest, nội dung và định tuyến | Đạt fixture. Chờ lệnh qua kênh thật và route Console |

Mô hình AC9 đo 21.600 lô Guard + 21.600 lô Pending + 2.160 lô ProgramData + 2.160 lô mint + 30 Proposal mới + 30 buffer + 30 retry = 47.610 credit giả với giá 1 mỗi lần thử. Vòng demo riêng dùng 4 credit giả. Ngưỡng 80% có kiểm tra từ chối vượt trần và chặn gọi tiếp sau khi chạm trần. Tích hợp thật cần nguồn gom lô và số dùng chung đã loại phần local. Nếu tiến trình chết sau khi đích nhận tin và trước khi SQLite ghi thành công, worker có thể gửi lại sau khi lease hết hạn.

## Đợt 1: làm được ngay, chưa cần Authority Guard

- [x] W1.1 Khung `watcher/` (TypeScript, Vitest, ESLint), `watcher.config.example.yaml`, `README.md`.
- [x] W1.2 `rpc.ts`: bọc RPC, đếm credit theo bảng cấu hình, dừng ở 80%, thử lại khi lỗi. Test với RPC giả.
- [ ] W1.3 `decode.ts` cho ProgramData, buffer và mint (SPL Token, Token-2022). Test bằng account mainnet thật đã lưu làm fixture.
- [ ] W1.4 `hash.ts`. Test so với kết quả `solana-verify get-executable-hash` trên một file `.so` mẫu.
- [x] W1.5 `store.ts` (SQLite trong `LOCAL_DIR`) và cơ chế không gửi trùng khi khởi động lại (AC7).
- [x] W1.6 `channels/telegram.ts`, `channels/discord.ts`, bộ gửi giả cho test.
- [ ] W1.7 Sự kiện E11, E12, E13 (không phụ thuộc Guard): theo dõi một program devnet bất kỳ.

- [x] AC12 kiểm tra ngưỡng 80%, giá, timeout, retry, phân lô và tháng UTC bằng RPC giả.
- [x] AC13 kiểm tra snapshot, ack, outbox, lease và restart trên SQLite thật tạm.
- [x] AC14 kiểm tra config và adapter bằng transport giả.

**Bằng chứng Đợt 1**. Node 24.20.0, npm ci từ lockfile module. ESLint, typecheck và build đạt. Với SAMPLE_LIMIT=100, Vitest chạy một file [watcher.test.ts](../../watcher/test/watcher.test.ts) và đạt 13/13 test. AC7 kiểm tra mở lại DB SQLite thật sau thành công một kênh và lỗi một kênh. AC12 kiểm tra ngưỡng, chặn lần gọi vượt ngân sách, phân lô 100/100/1, backoff, timeout, hai kết nối SQLite, restart và đổi tháng UTC khi retry. AC13 bao gồm rollback snapshot và outbox, khóa riêng theo Guard, epoch, mốc nhắc và đích, cùng phục hồi lease. AC14 dùng cấu hình tạm và transport giả. Chi phí thực 0 credit. Mọi giá và số sử dụng đều là dữ liệu mô phỏng.

AC9 đạt trong mô hình gom lô 30 ngày ở bảng kiểm toán. Tải thực tế chưa xác minh. Chưa có nguồn chi tiêu chung đáng tin cậy để chạy live. Bằng chứng AC4 và AC5 nằm ở Đợt 2.

- [x] AC15 fixture tổng hợp cho loader v3, hai loại mint, dữ liệu hỏng và SHA-256 có padding.
- [x] AC6/AC16 kiểm tra E11, baseline, đổi slot và tương quan E5/E6 theo Guard, program và slot.
- [x] AC8 giả lập HTTP và clock, kiểm tra đúng 15 phút, quá 15 phút, phục hồi và quota.

**Bằng chứng bổ sung W1.3, W1.4, W1.7**. Sau npm ci, lint, typecheck và build đạt. Với SAMPLE_LIMIT=100, Vitest đạt 22/22 test gồm 9 ca [accounts.test.ts](../../watcher/test/accounts.test.ts). AC15 dùng byte tổng hợp và vector SHA-256 của abc có padding. AC6, AC8, AC16 dùng HTTP loopback, đồng hồ giả, SQLite tạm và sender giả. Dữ liệu từ lệnh RPC giả đi qua MeteredRpc. Chi phí thực 0 USD và 0 credit.

- W1.3 còn thiếu fixture mainnet đã lưu kèm nguồn, owner, địa chỉ account, slot và kết quả dự kiến.
- W1.4 chưa xác minh với solana-verify get-executable-hash vì thiếu CLI trên PATH và file .so mẫu hợp lệ.
- W1.7 chưa có bằng chứng theo dõi devnet. Cần program, địa chỉ ProgramData, PDA dự kiến và nguồn đối chiếu execution theo slot từ nhóm.

## Đợt 2: theo dõi Guard (dùng bộ giải mã viết tay theo plan của Authority Guard)

- [x] W2.1 Bộ giải mã Guard và Proposal viết tay (`src/guard-account.ts`), fixture từ program thật.
- [x] W2.2 `diff.ts`: sinh E1–E10 từ hai ảnh chụp. Test bảng ca.
- [x] W2.3 `expectations.ts`: nạp YAML, khớp đủ tham số, quy tắc "chỉ hạ mức, không tắt". Test AC2, AC3.
- [x] AC17 đối chiếu decoder với account do program thật ghi (xem Đợt 3).
- [x] AC18 kiểm tra E1–E10, khoảng tăng, Pending thiếu, epoch và clock.
- [x] AC19 kiểm tra digest, danh tính, thời hạn và tham số bằng YAML giả.
**Bằng chứng W2.2 và W2.3**. Với SAMPLE_LIMIT=100, Vitest đạt 35/35 test trên ba file. ESLint, typecheck và build đạt. 13 ca [proposals.test.ts](../../watcher/test/proposals.test.ts) bao gồm AC2/AC3, AC18/AC19, E1–E10, fixture u64/i64, seed index LE, hai lô 100 và 1, thiếu account, restart, digest và phân phối qua outbox giả. AC17 đã kiểm tra phần fixture. 0 credit thật.

**W2.1 và AC17 còn mở**. Chưa thấy IDL trong worktree. Cần owner Guard bàn giao layout đã xác nhận gồm discriminator, enum Action và payload, index đầu, program ID, cùng account có kết quả chuẩn. Khi có IDL, giải mã cùng mẫu, so từng trường với fixture dev, đối chiếu PDA và bitmap trước khi bật live. Đường nhận lệnh từ kênh thật còn chờ tích hợp.

- [x] W2.4 `alerts.ts`: định dạng tin, lịch báo lặp, `/ack`. Test AC4, AC5 với đồng hồ giả.
- [x] AC20 kiểm tra nội dung tin, giờ Việt Nam và UTC, hash và liên kết demo hoặc cấu hình.
- [x] W2.5 Test tích hợp với RPC giả cho cả kịch bản tấn công.

**Bằng chứng W2.4–W2.5**. Với SAMPLE_LIMIT=100, lint, typecheck, build và 46/46 test đạt. [Test proposal](../../watcher/test/proposals.test.ts) dùng SQLite tạm, clock giả và sender giả. AC4 kiểm tra mốc đúng biên, bỏ qua mốc, trùng E10, hạn ETA, ack theo kênh và Guard, hủy và thực thi. AC5 kiểm tra E7 qua tất cả đích, kể cả sau ack. AC7 kiểm tra restart giữa hai mốc và retry lỗi, AC20 kiểm tra giờ, hash và link demo. Vòng lặp gọi HTTP giả qua MeteredRpc bốn lần, ghi 4 credit mô phỏng trong riêng ca đó. Kiểm tra E1 → nhắc → E7 → restart → dừng nhắc. Chi phí thực 0 credit.

Handler /ack chỉ nhận đầu vào local đã xác thực giả lập. Chưa có luồng nhận lệnh từ mạng hoặc route Console thật được chủ module xác nhận.

## Đợt 3: khi Authority Guard đã có IDL và chạy trên devnet

- [x] W3.1 (đổi cách làm, 19/12) Giữ bộ giải mã viết tay, đối chiếu với account thật thay cho bộ sinh từ IDL: không cần thêm thư viện Anchor.
- [ ] W3.2 Chạy thật trên devnet: tạo đề xuất lạ, đo thời gian tới khi nhận tin (AC1). Đã chạy trên local validator; devnet chờ đội deploy Guard.
- [ ] W3.3 Lệnh `/expect` trên Telegram (phụ), chỉ nhận từ `allowed_expecters`.
- [x] W3.4 Gắn link lockdown của Migration Console vào tin báo (30/12/2026): `console_url` trỏ tới
  `/recover/?guard={guard}`, trang mở sẵn đúng Guard. Không cấu hình thì tin không có dòng này.

## Đợt 4: sau demo

- [ ] W4.1 Chế độ công khai: tìm mọi Guard trên chain, xuất `alerts.json` cho Console.
- [ ] W4.2 Hướng dẫn chạy bot miễn phí lâu dài.

## Câu hỏi cần trả lời trước khi bắt đầu Đợt 2

- Authority Guard có phát sự kiện (Anchor `emit!`) không? Nếu có, bot đọc log giao dịch được, nhưng tốn credit hơn. Bản nháp: không cần, bot so trạng thái account.
- Trường `fast_track` trong Proposal đã chốt chưa (xem `specs/authority-guard/spec.md`)?

## Kế hoạch hồi quy sau W2.5

- Kiểm tra E7, thay guardian, thiếu đích, sự cố đọc Proposal, giao dịch ACK, lease và restart bằng SQLite tạm.
- Kiểm tra phê duyệt cùng giây, outage qua vòng chính, sau đó đo lô và ngân sách tại transport giả.
- Kiểm tra kênh, lịch, decoder, nội dung và demo xuyên suốt. Giữ mở W1.3, W1.4, W1.7, W2.1 và W3.1–W3.4 khi chưa có bằng chứng riêng.

## Kết quả tích hợp offline P7

Trên Node 24.20.0, npm 11.19.0 và SAMPLE_LIMIT=100, lint, typecheck và build đạt, Vitest 101/101 trên sáu file. Các lần lọc là tập con. [Hướng dẫn và lệnh demo](../../watcher/README.md). Dùng fixture tổng hợp, SQLite đĩa tạm, clock điều khiển được, loopback và hai sender giả. Không phát sinh RPC blockchain, tin ngoài hay credit thật.

| Phạm vi | Bằng chứng mới | Giới hạn |
|---|---|---|
| AC4–5, AC7, AC13, AC18 | [Proposal](../../watcher/test/proposals.test.ts), [store](../../watcher/test/watcher.test.ts), [batch](../../watcher/test/batch.test.ts). Lưu E7 dù Proposal lỗi, giữ bằng chứng thiếu route, chặn quyền cũ, ACK cạnh tranh, retry theo đích, phục hồi lease 60 giây, DB khóa, rollback và restart | Thiếu route chưa thể giao đủ. Có thể trùng sau khi nhận trước khi lưu thành công |
| AC2–3, AC19 | Giây tạo 1200, chỉ 1199 được duyệt trong bảng 1199/1200/1201. E2 luôn Cảnh báo | Chưa có nguồn phê duyệt vận hành |
| AC8, AC16 | E13 trong runCycle và monitor, một sự kiện sau 900001 ms mỗi đợt trên nguồn đã cấu hình | Monitor còn chạy riêng, execution là fixture |
| AC1, AC9, AC12 | Đo 1 lô Guard, 2 lô tổng khi có 100 Pending, 3 khi 101 Pending. Độ trễ giả 120,050 và 122 giây. Mô hình chuẩn 47.610 credit giả/30 ngày | Đòi hỏi cùng nguồn gom. Chưa có chứng cứ AC1 thật hay tổng credit ngoài DB |
| AC10–11, AC14, AC20 | [Kênh](../../watcher/test/channels.test.ts), demo A/B, adapter giả, liên kết demo. Không giữ khóa hoặc ký | Chưa có inbound xác thực thật hay route Console đã duyệt |
| AC6, AC15, AC17 | [Account](../../watcher/test/accounts.test.ts), demo C và fixture Guard | Chưa có mẫu account độc lập, CLI cùng .so, IDL và Program ID |

Chưa đóng W1.3, W1.4, W1.7, W2.1, W3.1–W3.4. Hai mốc 5 phút cho Proposal và lịch 20 phút cho ProgramData/mint cần được đối chiếu riêng trước khi vận hành.

## Kết quả Đợt 3 (19/12/2026)

Node 24.20.0, SAMPLE_LIMIT=100. Lint, typecheck, build đạt. Vitest 116/116 trên Windows (2 ca local validator bỏ qua), và 2/2 ca `guard-live.e2e.test.ts` trên `solana-test-validator` với bản build `devnet` của Authority Guard.

- AC17: 2 Guard (Normal, Lockdown) và 9 Proposal (Noop, UpgradeProgram có buffer đã giao cho Authority PDA, SetTokenAuthority bỏ quyền, SetProgramAuthority, UpdateConfig, đường nhanh đã thực thi, đã huỷ, một phiếu, Unlock của guardian). Đảo hai trường `approvals`/`status` trong decoder thì 4 test hỏng.
- Vòng poll thật: đề xuất có trước khi bot chạy được theo dõi (E10, không E1), E1 mới, E4, E7 tới 4 đích, E2. Đo 10 credit giả trên validator local, 0 credit Helius.
- `npm run watch` chưa chạy với kênh thật: cần token Telegram/Discord và Guard trên devnet.
- Còn mở: W3.2 trên devnet, W3.3, W3.4 (Console chưa có trang lockdown cho guardian), W1.3, W1.4, W1.7.

## E14: program phụ thuộc (28/12/2026)

- [x] W4.1 Báo khi Vector 2.0 hoặc verifier Falcon-512 bị nâng cấp hoặc đổi upgrade authority (AC21, G9 của Authority Guard).
  `src/dependencies.ts`, `AccountMonitor.pollDependencies`, nối vào `npm run watch` qua `beforeCycle`. Mặc định 10 phút
  một lần, 1 credit mỗi lần (khoảng 4.320 credit/tháng); tắt bằng `watch_dependencies: false`.
- Ghi chú (đã xử lý ở W4.3): E11 và E12 trước đây có trong `AccountMonitor` và test nhưng `npm run watch` chưa gọi.
- [x] W4.2 Giải mã 12 kiểu quyền Token-2022 mới của `SetTokenAuthority` (G7 của Authority Guard, 28/12/2026); kiểu lạ
  vẫn bị từ chối. Ca e2e Unlock kèm operator mới theo luật G2. Vitest 121 đạt; e2e local validator 2/2 với bản build
  devnet mới.

## E11/E12 chạy thật (28/12/2026)

- [x] W4.3 Nối E11/E12 vào `npm run watch` (AC22, AC16 sửa). `src/discovery.ts` tự dò target bằng `getProgramAccountsV2`
  và đọc danh sách `protected`; `AccountMonitor.pollAll` kiểm theo lô; nhật ký thực thi trong snapshot của Guard giải
  thích lần chuyển quyền hoặc nâng cấp hợp lệ. Bộ giải mã mint đọc 12 quyền extension mà Guard giữ được. Chính program
  Guard vào danh sách E14.
- Credit ước tính: tự dò 7 truy vấn mỗi Guard mỗi ngày (khoảng 210/tháng nếu mỗi truy vấn một trang); kiểm 20 phút một
  lần tối đa 2 credit (khoảng 4.320/tháng).
- Test: vitest 126 đạt (có `test/discovery.test.ts`); thử ngược bỏ luật "thực thi hợp lệ" thì 2 test đỏ. E2e local
  validator 3/3: program giữ ở PDA không báo, program ở khoá lạ báo E11.
- Còn mở: local validator không có `getProgramAccountsV2` nên phần tự dò mới thử với RPC giả; cần thử trên Helius devnet.
- [x] W4.4 E2e nâng cấp hợp lệ qua Guard (28/12/2026): test deploy một program nhỏ lên local validator, adopt vào Guard,
  nâng cấp bằng đề xuất UpgradeProgram (đường nhanh, hai guardian đồng ý), rồi trả quyền bằng SetProgramAuthority. Bot
  ra "matched" rồi "released", không E11/E12. Thử ngược bỏ phần khớp nâng cấp thì test đỏ ("unverified"). E2e 4/4.
- [x] W4.5 Surfpool (29/12/2026). `test/guard-fork.e2e.test.ts` chạy trên `surfpool start -n mainnet`: nạp bản production
  của Guard (time lock tối thiểu 24 giờ), đưa upgrade authority của Jupiter v6 (program mainnet thật, trên fork) vào
  Guard bằng cheatcode `surfnet_setProgramAuthority`, kẻ tấn công có khoá operator đề xuất chiếm quyền, guardian
  lockdown, tua đồng hồ qua 24 giờ (`surfnet_timeTravel`): đề xuất không thực thi được. Rồi hai guardian Unlock với
  operator mới và trả quyền về authority cũ sau 24 giờ. Watcher báo E1, E7; không E11/E12. Thử ngược bỏ lockdown thì
  kẻ tấn công lấy được upgrade authority của Jupiter trên fork và test đỏ.
- Bộ e2e local validator (`guard-live.e2e.test.ts`) cũng chạy đạt trên `surfpool start -n devnet` với bản Guard đang
  deploy trên devnet (3 ca; ca program nạp sẵn chỉ có ở `start-validator.sh`).
- Surfpool 1.12 không có `getProgramAccountsV2` ("Method not found"): phần tự dò vẫn phải thử trên Helius.

## Ngưỡng đường nhanh (30/12/2026)

- [x] W4.6 Đọc layout Guard 274 byte và Proposal 334 byte, `fast_track_threshold` trong Guard và `UpdateConfig`, E9 khi
  đổi ngưỡng, E3 khẩn cấp khi bản nâng cấp sắp đủ phiếu (AC23). Fixture tạo lại từ bản Guard mới.
- Test "100 Guards" có giới hạn 20 giây, vì WSL cần hơn 5 giây khi chạy cả bộ.
- Bản này không đọc được Guard 273 byte cũ. Devnet đã nâng cấp program ngày 01/01/2027, Guard tạo sau đó đọc được.
- [x] W4.7 Đọc mint có Pausable (26) và PermissionedBurn (28): thư viện token-2022 0.4.1 chưa biết hai loại này nên trước
  đây báo lỗi cả mint. Thêm ba quyền mới của Guard: PermissionedBurn, TokenMetadata, TokenGroup (30/12/2026).
