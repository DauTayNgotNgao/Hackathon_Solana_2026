# Đề xuất: ngưỡng riêng cho đường nhanh

Trạng thái: **Hưng duyệt ngày 30/12/2026; program, client, CLI, Console và Guard Watcher đã xong, đã lên devnet ngày 01/01/2027**. Luật đã nhập vào
`spec.md` mục 5.4, 5.5 và 6 (AC17–22). `docs/data-contract.md` và Guard Watcher (AC23 của `specs/guard-watcher/spec.md`) đã sửa theo mục 8.

## 1. Vấn đề

Đường nhanh (spec 5.5) cần phiếu của **mọi** guardian. Vắng một người là bản vá khẩn cấp phải chờ đủ `operator_delay`,
tối thiểu 24 giờ. Một đội protocol nhóm đã hỏi cũng nêu đúng điểm này: thêm người duyệt có thể gây chậm, tuỳ họ có
sẵn sàng hay không.

## 2. Đề xuất

Thêm trường `fast_track_threshold` (u8) vào Guard.

| Giá trị | Nghĩa |
|---|---|
| 0 (mặc định) | Mọi guardian, như hiện nay. Thêm guardian thì số phiếu cần cũng tăng theo. |
| k | k phiếu là đủ, với `max(2, guardian_threshold) ≤ k ≤ guardian_count` |

**Chỉ `UpgradeProgram` dùng ngưỡng k.** `SetProgramAuthority`, `SetTokenAuthority` và `UpdateConfig` muốn đi đường nhanh
vẫn cần mọi guardian.

Các điều kiện khác giữ nguyên: Guard ở Normal, có từ 2 guardian, đề xuất do operator tạo, cùng `mode_epoch`.
Chưa đủ k phiếu thì đề xuất vẫn thực thi được sau `eta` như cũ.

Ví dụ 3 guardian, `guardian_threshold` 2, k = 2: vắng một guardian vẫn vá được ngay. Với 2 guardian thì k chỉ có thể là 2,
tức không đổi gì. Muốn hưởng lợi phải có **từ 3 guardian**.

## 3. Vì sao chấp nhận được

- **Số khoá guardian phải chiếm không thấp hơn hiện nay.** `guardian_threshold` guardian bị lộ vốn đã bật lockdown rồi
  chuyển quyền đi được (G10). Vì k ≥ `guardian_threshold`, đường nhanh không mở lối nào cần ít khoá guardian hơn, và
  còn cần thêm khoá operator.
- **Cái giá:** kẻ có khoá operator và k khoá guardian cài được code xấu **ngay**, không còn khoảng chờ
  `guardian_delay` như ở lối lockdown. Code xấu có thể rút tiền trong vài giây. Trước đây hắn cần mọi khoá guardian.
- **Vì sao chỉ nới cho nâng cấp:** sau một lần nâng cấp, upgrade authority vẫn ở trong Guard, nên các guardian còn lại
  lockdown và cài lại code đúng được. Chuyển quyền ra ngoài thì không lấy lại được.
- **Không tự hạ ngưỡng nhanh được:** đổi `fast_track_threshold` là `UpdateConfig`, nên phải chờ time lock hoặc có phiếu
  của mọi guardian.

Phần chưa giải quyết: một khoá guardian bị lộ vẫn huỷ được bản vá hoặc bật lockdown. Khi đó phải vá qua lối lockdown,
cần đủ `guardian_threshold` và chờ `guardian_delay`. Đổi luật này sẽ làm yếu khả năng chặn, nên không đụng tới.

## 4. Thay đổi trong program

- `Guard`: thêm `fast_track_threshold: u8` ở **cuối**, offset 273. Account dài 274 byte (đang là 273).
- `InitGuardParams`: thêm `fast_track_threshold: u8` ở cuối.
- `ConfigChange`: thêm `fast_track_threshold: Option<u8>` ở cuối. `Action::MAX_SPACE` tăng 2, Proposal dài 334 byte
  (đang là 332).
- `validate_config`: nhận 0 hoặc giá trị trong khoảng ở mục 2; sai thì trả lỗi mới `InvalidFastTrackThreshold` (6024,
  thêm vào cuối). Bớt guardian hoặc tăng `guardian_threshold` làm k ra ngoài khoảng thì phải đổi k trong cùng đề xuất.
- `UpdateConfig` đổi k thì tăng `mode_epoch`, để phiếu bỏ theo luật cũ không được tính theo luật mới.
- `execute`: số phiếu cần là k nếu hành động là `UpgradeProgram` và k khác 0; còn lại là `guardian_count`.

**Guard cũ trên devnet:** account 273 byte không đọc được bằng bản mới. Đó là các Guard diễn tập, giữ mint thử không có giá
trị. Đề xuất không viết lệnh chuyển đổi: tạo Guard mới và chạy lại diễn tập. Link giao dịch cũ trên explorer vẫn xem
được. Mainnet chưa có Guard nào.

## 5. Tiêu chí chấp nhận

17. Ba guardian, k = 2: `UpgradeProgram` có 2 phiếu thực thi được trước `eta`, ghi `fast_track = true`. Có 1 phiếu thì
    bị từ chối (6007).
18. Cùng Guard đó, `SetProgramAuthority`, `SetTokenAuthority`, `UpdateConfig` có 2 phiếu đều bị từ chối trước `eta`;
    đủ 3 phiếu thì được.
19. k = 0 giữ nguyên hành vi của AC12 và AC13.
20. `init_guard` và `UpdateConfig` từ chối k = 1, k nhỏ hơn `guardian_threshold`, k lớn hơn số guardian, kể cả khi k
    thành sai do đổi danh sách guardian (6024).
21. Hạ k không có hiệu lực trước `eta` nếu thiếu dù một phiếu; đổi k làm mọi đề xuất cũ mất hiệu lực (6006).
22. Có đủ k phiếu nhưng một guardian đã lockdown hoặc huỷ trước khi `execute` thì bản vá không chạy.

Mỗi luật trong AC17, 18, 20, 21 phải thử đảo code để thấy test đỏ. Case study trên fork (T3.5) thêm cấu hình 3 guardian.

## 6. Phần phải sửa theo

| Phần | Việc |
|---|---|
| Program và test LiteSVM, Falcon | Mục 4 và 5 |
| IDL, client TypeScript | Sinh lại; `GUARD_OFFSETS`; `proposalState` trả `fast_track_ready` theo loại hành động |
| CLI `falcon-guardian` | Đọc Guard 274 byte; khi duyệt, báo "phiếu này đủ để cài code ngay" |
| Migration Console | Ô chọn k khi tạo Guard, giải thích đánh đổi; cảnh báo khi k nhỏ hơn số guardian |
| Guard Watcher | Đọc 274 byte; đề xuất nâng cấp còn thiếu 1 phiếu là đủ k thì báo khẩn cấp |
| `docs/data-contract.md` | Kích thước Guard, Proposal, offset 273, lỗi 6024, luật tăng `mode_epoch` |
| Devnet | Deploy bản mới, diễn tập lại. **Hỏi Hưng trước khi deploy.** |

## 7. Đã chốt (Hưng, 30/12/2026: đồng ý cả ba đề xuất)

1. **Chỉ nới cho `UpgradeProgram`?** Đề xuất: có.
2. **Mặc định là 0 (mọi guardian)?** Đề xuất: có, đội nào muốn nhanh hơn thì tự chọn.
3. **Bỏ các Guard diễn tập cũ trên devnet, không viết lệnh chuyển đổi?** Đề xuất: có.

## 8. Nội dung đã đưa vào `docs/data-contract.md` (30/12/2026)

- Guard dài **274 byte** (đang ghi 273). Thêm dòng: offset 273, `fast_track_threshold`, u8, 0 = mọi guardian.
- Proposal dài **334 byte** (đang ghi 332). Offset các trường không đổi. `UpdateConfig` có thêm trường cuối
  `fast_track_threshold: Option<u8>`.
- `mode_epoch` cũng tăng khi `UpdateConfig` đổi `fast_track_threshold`.
- `fast_track`: true khi thực thi trước `eta` nhờ đủ phiếu đường nhanh (không nhất thiết là mọi guardian).
- Mã lỗi mới: 6024 `InvalidFastTrackThreshold`.

Watcher bản mới chỉ đọc Guard 274 byte, nên phải merge cùng lúc với lần deploy tới.

## 9. Kết quả (30/12/2026)

- LiteSVM 51/51 (thêm 9 test ở `tests/authority-guard/tests/fast_track.rs`). Đảo 8 luật, cả 8 lần test đều đỏ.
- Falcon trên Mollusk 8/8; client TypeScript 6/6; CLI 11/11; Console 91/91; diễn tập LiteSVM với bản devnet 5/5.
- Local validator với bản devnet: hai kịch bản Falcon dùng CLI 2/2; Playwright 2/2.
- Fork mainnet với bản production: 3/3 program, cấu hình 3 guardian và ngưỡng 2, guardian thứ ba vắng suốt kịch bản.

## Diễn tập trên devnet (01/01/2027)

Time lock 24 giờ, ba guardian Falcon-512, vá khẩn cấp cần 2 phiếu, guardian thứ ba vắng mặt. Program thử là một bản sao của
Vector, nâng cấp bằng đúng bytecode đó. Kết quả: 1/3 phiếu thì vẫn phải chờ (mô phỏng, mã 6007); đủ 2/3 thì bản vá chạy 6 giây
sau khi operator đề xuất, và upgrade authority vẫn do Guard giữ. Guardian ở đây do script ký liên tiếp, nên 6 giây chưa gồm
thời gian người thật kiểm tra và ký.

| Bước | Giao dịch |
|---|---|
| Tạo Guard và giao upgrade authority | [`3VCyGTU8…`](https://explorer.solana.com/tx/3VCyGTU85vy1GU1YbcjTXsGGTiY6x4VLWGjj1MoDiUdACdy8kFZdpWe7ZK13ktYsPY8wV1Ygf9UyPHynhd5MiyTM?cluster=devnet) |
| Operator đề xuất bản vá | [`3Ztg4WT7…`](https://explorer.solana.com/tx/3Ztg4WT76FYPn1iZY8YXnybG4dx1rtokUoVezNafEuoV3ZiP5rkhhjCb4AbVfX2K5h5p76avViTEweHgjSCujDic?cluster=devnet) |
| Guardian 1 duyệt (169.874 CU) | [`2PtBmg7y…`](https://explorer.solana.com/tx/2PtBmg7yZpPVzuJsd4Je8HY38hipPdytXn3EkaP4LkH7JhDVjAC45RBcoAcBHxrDHPZiR9XfJMEkmmL5QbLbLJWS?cluster=devnet) |
| Guardian 2 duyệt (179.173 CU) | [`3bqdFdM1…`](https://explorer.solana.com/tx/3bqdFdM1bCj3kBn3aosyYAXEVv7qKX3AgGuvixQrFHQ8dApSFiMRN1We8AQpfSyXgZTUTrxqZDAybhUMvBSDZFWV?cluster=devnet) |
| Thực thi bản vá | [`ZqcQQ5WA…`](https://explorer.solana.com/tx/ZqcQQ5WAa1rmV5AXfV3o7m6itEUavrHq1Pjw9SYR3spABPsPhBSuhfvuTQm8RQ9AY74ssXHKdnmXMm5SAFyQFGQ?cluster=devnet) |

Guard `CoLNkfzYMiBLsziq3rQeVSzBLD3SxtBxzMT4XrJkKX48`, program thử `JE1JTAe5LBtzWjuN8FUsfHWSaNUNYkUGDUrPwWVBX7Gq`.
Chạy lại: `web/console/test/falcon-hotfix.e2e.test.ts`.
