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
6. Ghi ảnh chụp mới và các tin đã gửi vào SQLite trong **một transaction**, để khởi động lại không gửi trùng (AC7).

Không dùng websocket ở v0.1: hỏi định kỳ 2 phút một lần đủ nhanh so với 48 giờ chờ, và dễ kiểm soát credit hơn.

## 5. Ước lượng credit (Helius Free, 1 credit cho mỗi lời gọi `getMultipleAccounts`)

| Việc | Tần suất | Credit/tháng |
| --- | --- | --- |
| Đọc 100 Guard | 2 phút/lần | khoảng 21.600 |
| Đọc Proposal đang chờ | 2 phút/lần, khi có | tối đa khoảng 21.600 |
| Đọc ProgramData và mint | 20 phút/lần | khoảng 2.200 |
| **Tổng** | | **dưới 46.000 (khoảng 4,6%)** |

Cách tính credit của từng phương thức phải kiểm tra lại với bảng giá Helius trước khi chạy thật;
`rpc.ts` đếm theo bảng cấu hình được, không viết cứng.

## 6. Mã băm code

- Buffer của loader v3: 4 byte tag, 1 byte Option, 32 byte authority, sau đó là bytecode (từ offset 37).
- ProgramData: header 45 byte, sau đó là bytecode.
- Cắt các byte 0 ở cuối rồi tính SHA-256, theo cách của `solana-verify get-executable-hash`.
  **Phải viết test so với kết quả của chính lệnh `solana-verify`** trên một file `.so` mẫu trước khi tin cách tính này.
- Đọc buffer tốn băng thông (có thể vài trăm KB), nhưng chỉ đọc khi có đề xuất `UpgradeProgram`, nên rất hiếm.

## 7. Bảng SQLite

- `guard_snapshot(guard, slot, data_b64, updated_at)`
- `proposal_snapshot(guard, index, data_b64, status, updated_at)`
- `alert(id, guard, proposal_index, event, severity, sent_at, channel)`
- `ack(guard, proposal_index, by, at)`
- `credit_usage(month, used)`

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
