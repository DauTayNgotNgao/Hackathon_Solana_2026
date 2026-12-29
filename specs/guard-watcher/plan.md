# Guard Watcher: thiết kế kỹ thuật (plan)

## 1. Công nghệ

- **TypeScript (Node 20+)**, để dùng chung bộ giải mã account sinh từ IDL với Migration Console.
- `@solana/kit` cho RPC. Giải mã account bằng IDL của Authority Guard (Anchor `BorshCoder`) khi có;
  trước đó dùng bộ giải mã viết tay theo `specs/authority-guard/plan.md`, kèm test.
- SQLite (`better-sqlite3`) lưu trạng thái, đặt trong `LOCAL_DIR` (mặc định `./local/watcher/`).
- Telegram Bot API và Discord webhook (đều miễn phí). Gọi trực tiếp bằng `fetch`, không thêm thư viện lớn.
- Vitest cho test.

## 2. Vị trí trong repo

```
watcher/
  src/
    index.ts            # vòng lặp chính
    config.ts           # đọc watcher.config.yaml + biến môi trường
    rpc.ts              # bọc RPC, đếm credit, dừng ở 80%
    decode.ts           # giải mã Guard, Proposal, ProgramData, buffer, mint
    diff.ts             # so ảnh chụp cũ và mới -> danh sách sự kiện E1..E12
    expectations.ts     # nạp và khớp khai báo trước
    hash.ts             # mã băm code trong buffer và ProgramData
    alerts.ts           # định dạng tin, gửi, lịch báo lặp
    store.ts            # SQLite
    channels/telegram.ts, channels/discord.ts
  test/
    fixtures/           # dữ liệu account mẫu (base64) và đáp án mong đợi
  watcher.config.example.yaml
  README.md
specs/guard-watcher/    # spec.md, plan.md, tasks.md
```

## 3. Cấu hình

`watcher.config.yaml` (bản thật không commit; repo chỉ có file `.example`):

```yaml
cluster: devnet
rpc_url_env: WATCHER_RPC_URL          # biến môi trường chứa URL RPC
poll_seconds: 120
credit_budget_monthly: 1000000
credit_stop_ratio: 0.8
guards:
  - address: <Guard pubkey>
    name: ABC Lend
    watch_programs: [<program id>]
    watch_mints: [<mint>]
    contacts: [telegram:123456, discord:main]
expectations_file: ./expectations.yaml
allowed_expecters: [telegram:123456]
console_url: https://.../guard/{guard}?action=lockdown
```

Biến môi trường: `WATCHER_RPC_URL`, `TELEGRAM_BOT_TOKEN`, `DISCORD_WEBHOOK_URL`. Đặt trong `.env`,
không commit, AI không đọc (theo `CLAUDE.md`).

## 4. Vòng lặp chính

Mỗi `poll_seconds` giây:

1. `getMultipleAccounts` cho mọi Guard (lô 100) → giải mã → so với ảnh chụp trước trong SQLite.
2. Nếu `proposal_count` tăng: tính địa chỉ PDA của các Proposal mới
   (`["proposal", guard, index]`) và đọc bằng `getMultipleAccounts`.
3. Đọc lại các Proposal còn `Pending` (lô 100) để phát hiện phiếu duyệt, huỷ, thực thi.
4. Mỗi 10 vòng: đọc ProgramData của `watch_programs` với `dataSlice` (offset 0, length 45) để kiểm
   authority (E11) và slot nâng cấp (E12); đọc mint để kiểm authority.
5. `diff.ts` sinh sự kiện → `expectations.ts` gắn mức → `alerts.ts` gửi và lên lịch báo lặp.
6. Ghi ảnh chụp và ý định gửi trong cùng transaction. Worker lấy từng ý định có lease, chỉ đánh dấu đã gửi sau khi kênh xác nhận. Lease hết hạn cho phép phục hồi sau crash, có thể gửi trùng nếu kênh đã nhận trước khi DB ghi nhận (AC7, AC13).

Không dùng websocket ở v0.1: hỏi định kỳ 2 phút một lần đủ nhanh so với 48 giờ chờ, và dễ kiểm soát credit hơn.

## 5. Ước lượng credit (Helius Free, 1 credit cho mỗi lời gọi `getMultipleAccounts`)

| Việc | Tần suất | Credit/tháng |
| --- | --- | --- |
| Đọc 100 Guard | 2 phút/lần | khoảng 21.600 |
| Đọc Proposal đang chờ | 2 phút/lần, khi có | tối đa khoảng 21.600 |
| Đọc 100 ProgramData và 100 mint, hai lô riêng | mỗi 10 vòng | 4.320 |
| Proposal mới và buffer | mỗi ngày một lần mỗi loại | 60 |
| Retry sau một lỗi tạm thời | một lần mỗi ngày | 30 |
| **Tổng mô hình 30 ngày** | 21.600 vòng | **47.610 (4,761%)** |

AC9 dùng một lô tối đa 100 Guard và một lô tối đa 100 Pending mỗi vòng. Đọc riêng ProgramData với dataSlice 45 byte và mint đầy đủ. Test dùng MeteredRpc, transport giả và sổ đếm trong bộ nhớ. Kiểm tra riêng ngưỡng 80% và restart với SQLite. Vòng fixture hiện gọi readGuard theo từng job. Cần nguồn gom lô liên Guard trước khi áp dụng chi phí này cho live.

Cách tính credit của từng phương thức phải kiểm tra lại với bảng giá Helius trước khi chạy thật;
`rpc.ts` đếm theo bảng cấu hình được, không viết cứng.

## 6. Mã băm code

- Buffer của loader v3: 4 byte tag, 1 byte Option, 32 byte authority, sau đó là bytecode (từ offset 37).
- ProgramData: header 45 byte, sau đó là bytecode.
- Cắt các byte 0 ở cuối rồi tính SHA-256, theo cách của `solana-verify get-executable-hash`.
  **Phải viết test so với kết quả của chính lệnh `solana-verify`** trên một file `.so` mẫu trước khi tin cách tính này.
- Đọc buffer tốn băng thông (có thể vài trăm KB), nhưng chỉ đọc khi có đề xuất `UpgradeProgram`, nên rất hiếm.

## 7. Bảng SQLite

Đợt 1 dùng snapshot theo Guard và mã đối tượng, ack theo Guard và proposal, outbox theo khóa AC13 và credit theo tháng UTC. Transaction SQLite IMMEDIATE kiểm tra hạn mức và đặt trước từng lần thử, giữ nguyên chi phí khi timeout. Số chung đầu vào chỉ gồm các nguồn ngoài DB này, lấy mức cao nhất đã thấy trong tháng. Chưa có cơ chế phối hợp liên máy nên chỉ chạy fixture. Clock, transport RPC, store và sender được truyền vào khi khởi tạo.

Các bảng dự kiến cho bước giải mã đầy đủ:

- `guard_snapshot(guard, slot, data_b64, updated_at)`
- `proposal_snapshot(guard, index, data_b64, status, updated_at)`
- `alert(id, guard, proposal_index, event, severity, sent_at, channel)`
- `ack(guard, proposal_index, by, at)`
- `credit_usage(month, used)`

## Đối chiếu account và execution

Đọc ProgramData theo lát 45 byte, buffer theo header 37 byte của [loader v3](https://docs.rs/solana-loader-v3-interface/latest/solana_loader_v3_interface/state/enum.UpgradeableLoaderState.html). Kiểm tra owner, tag, Option và độ dài trước khi giải mã. Với [mint Token-2022](https://github.com/solana-program/token-2022/blob/main/clients/js/src/generated/accounts/mint.ts), kiểm tra vùng đệm, loại mint và TLV khi có extension. Dùng bigint cho slot và supply.

Lưu baseline theo Guard, target và loại quyền. Chỉ so slot ProgramData với slot giao dịch thực thi do nguồn đã xác minh cung cấp. Trường executed_at trong plan Guard là thời gian, không thay cho slot. E12 thiếu dữ kiện đối chiếu mang trạng thái unverified. E13 dựa trên đồng hồ inject và lỗi transport sau retry. Ghi lỗi và ý định gửi về đích vận hành qua outbox. Test HTTP loopback dùng transport giả đi qua MeteredRpc.

## Đợt 2 — snapshot và khai báo offline

Adapter fixture là nguồn dữ liệu dev, tách khỏi decoder account. Mỗi Guard có snapshot riêng, lưu số lớn dưới dạng chuỗi thập phân khi qua JSON. Dùng index đầu được nguồn xác nhận cộng số thứ tự đã quan sát. Chia lô tối đa 100. Baseline nhận danh sách Pending được fixture chỉ rõ. Giữ Pending khi dữ liệu rỗng và lô kết thúc gần nhất để đối chiếu các trường execution. E10 dùng clock độc lập thay đổi byte account. Outbox phân biệt mốc, bitmap và từng lần đổi cấu hình. Lúc có IDL, kiểm tra discriminator, enum, payload và index khởi đầu bằng cách so kết quả decoder mới với bộ fixture dev trước khi cho phép live.

YAML tại LOCAL_DIR/watcher/expectations.yaml là danh sách khai báo. Nguồn cấu hình riêng xác nhận danh tính, thời điểm và digest của đúng file. Ánh xạ action ở mức nghiệp vụ theo §5.3, kiểm tra đủ tham số và kiểu. Chỉ khớp khi hash SHA-256 khai báo trùng bằng chứng độc lập cho đúng buffer. Không dùng trường tên trong YAML làm danh tính. Thiếu dữ liệu, digest sai hay YAML hỏng đều giữ cảnh báo.

## Vòng lặp W2.4

Mỗi vòng đọc snapshot fixture của các Guard, tính nhắc với clock, lưu cùng outbox rồi dispatch qua sender inject. Lấy mốc đầu từ sent_at của outbox, lưu mốc đã xử lý trong snapshot. Loại ý định nhắc chưa gửi khi dừng. Ack có khóa Guard và index, chỉ nhận từ handler local với danh tính do adapter tin cậy cung cấp. Chưa mở đường nhận tin thật. Template Console thay {guard} và {index}. Khi chưa có route, dùng miền demo .invalid.

## 8. Mẫu tin báo

```
[CẢNH BÁO] ABC Lend: có đề xuất nâng cấp LẠ
Người đề xuất: operator 7xKp…9fQ
Hành động: UpgradeProgram, buffer Bf3…2aa
Mã băm code: KHÔNG KHỚP bản đã khai báo
Thực thi lúc: 02:00 CN 20/12 (UTC+7) = 19:00 T7 19/12 UTC, còn 47 giờ 52 phút
Nếu không phải đội bạn: bật lockdown ngay -> <link Console>
Explorer: <link>
Trả lời /ack 12 khi đã xem.
```

## 9. Kiểm thử

- **Đơn vị:** giải mã từng loại account từ fixture; `diff.ts` với bảng ca (mỗi sự kiện E1–E12 có ít nhất một ca);
  khớp khai báo (gồm ca đúng buffer sai mã băm); lịch báo lặp với đồng hồ giả; đếm và chặn credit.
- **Tích hợp:** một RPC giả (HTTP server nhỏ trả fixture theo kịch bản) chạy qua chuỗi:
  đề xuất lạ → báo → báo lặp → lockdown → dừng báo. Không tốn credit.
- **Devnet:** sau khi Authority Guard được đội deploy lên devnet. Chạy với `SAMPLE_LIMIT=100` Guard tối đa.
- Kênh báo trong test dùng bộ gửi giả ghi ra mảng, không gửi Telegram thật.

## 10. Vận hành

- Demo: chạy trên máy của đội bằng `npm run watch`.
- Chế độ công khai (sau v0.1): `getProgramAccountsV2` lọc theo discriminator của account Guard, `dataSlice` chỉ lấy phần đầu,
  10 phút một lần, để tìm Guard mới; xuất `public/alerts.json` cho Console.
- AI không chạy lệnh deploy hay chạy bot trên máy chủ (theo `CLAUDE.md`).

## Kế hoạch tích hợp offline

Một worker cho mỗi DB. Tách tiến độ đọc Proposal khỏi trạng thái quyền trong snapshot JSON. Giữ bảng SQLite và khóa cũ. Đọc bản cũ với con trỏ mặc định theo count đã xử lý. Ghi Guard, dừng nhắc cũ và ý định chuyển trạng thái trước khi chờ Proposal. Kiểm tra phiên bản trong giao dịch ACK. Khi lỗi lưu, dừng dùng quyền không chắc chắn. Không hạ phiên bản trên DB đã có tiến độ dở dang. Dừng worker, đối soát outbox và khôi phục bản sao nhất quán trước nâng cấp nếu cần quay lại.

Nguồn fixture gom theo đối tượng RPC cùng ngữ cảnh, kiểu và slice. Đọc Guard rồi gom Pending và chỉ số mới theo Guard/index. Không suy ra PDA, slot hay layout chưa được xác nhận. Chia tối đa 100, đặt trước từng attempt qua MeteredRpc. Đếm outage trên tài nguyên theo định danh ổn định, phân biệt lỗi cục bộ. Monitor và vòng Guard có thể chia sẻ phạm vi khi cùng tài nguyên. Live tiếp tục tắt.

Đầu vòng, tạm ngưng ACK và retry E1–E10 cho các Guard đã lưu tới khi quan sát được quyền trong vòng mới. Guard không còn trong danh sách sẽ giữ nguyên hàng chờ. Proposal tạm vắng vẫn được đọc lại, chưa đủ căn cứ để ACK đến khi thấy lại. Không tự phát E4 vì thiếu dữ liệu.

## 11. Đợt 3 — đọc Guard thật (19/12/2026)

- `src/guard-account.ts` giải mã byte theo `docs/data-contract.md` §3, viết tay (không dùng `BorshCoder`) để không thêm thư viện Anchor; đối chiếu bằng fixture từ program thật thay cho so với bộ sinh từ IDL.
- `src/live.ts`: transport JSON-RPC `getMultipleAccounts` (base64, `confirmed`, 429 → `RpcQuota`), `liveBatch` gom Guard và Proposal qua `MeteredRpc`, nguồn `kind: "idl"`, `pendingAtStart` cho lần chạy đầu.
- `src/main.ts` (`npm run watch`): đọc cấu hình, `guard_program`, `poll_seconds`, `external_usage_file`. Credit ngoài bot đọc từ file trong `LOCAL_DIR/watcher`; thiếu số thì chặn gọi RPC (AC12 giữ nguyên).
- `liveEnabled = true`: sender thật được phép khi chạy `npm run watch`; test vẫn dùng sender giả.
- Kiểm thử chạy thật trên `solana-test-validator` với bản build `devnet` của Guard (`test/guard-live.e2e.test.ts`), bỏ qua khi không đặt `WATCHER_E2E_RPC`.
