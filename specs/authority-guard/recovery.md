# Recovery: khi khoá operator bị lộ

Mô tả luồng phục hồi của Authority Guard và chỗ đã kiểm chứng. Luật gốc nằm ở `spec.md`; rủi ro còn lại ở `security-review.md`.

```mermaid
sequenceDiagram
    participant A as Kẻ tấn công (khoá operator bị lộ)
    participant W as Guard Watcher
    participant G as Guardian (Falcon-512 hoặc Ed25519)
    participant P as Authority Guard
    A->>P: propose chuyển mint/upgrade authority
    Note over P: Time lock (production: tối thiểu 24 giờ)
    P-->>W: Watcher đọc được đề xuất lạ
    W-->>G: Báo Telegram/Discord
    G->>P: lockdown (chỉ cần 1 guardian)
    Note over P: mode_epoch tăng, mọi đề xuất cũ mất hiệu lực
    A->>P: execute đề xuất cũ
    P-->>A: Từ chối (6006)
    G->>P: propose Unlock kèm operator mới (1 phiếu)
    G->>P: các guardian khác approve cho đủ threshold
    Note over P: Chờ guardian_delay
    G->>P: execute (ai gửi cũng được)
    Note over P: Normal, operator mới, mode_epoch tăng lần nữa
    A->>P: propose bằng khoá cũ
    P-->>A: Từ chối (6000)
```

Authority PDA giữ quyền suốt quá trình, nên program và mint không đổi chủ lúc nào.

| Tình huống | Xử lý |
|---|---|
| Lộ khoá operator | Luồng trên. Unlock phải kèm operator mới khác khoá cũ (6023 nếu không). |
| Mất khoá operator, không lộ | Như trên: lockdown rồi Unlock với operator mới. |
| Lộ một khoá guardian, threshold từ 2 | Kẻ tấn công lockdown được (gây gián đoạn) nhưng không đủ phiếu để chuyển quyền. Các guardian còn lại bỏ khoá đó bằng `UpdateConfig`, nếu họ vẫn đủ threshold. |
| Guard không còn đáng tin (ví dụ lỗi trong program) | Lockdown, rồi đủ threshold guardian chuyển hẳn quyền sang khoá mới: `falcon-guardian move-program`, `move-mint`, rồi `execute`. Sau đó không còn time lock. |
| Lộ từ threshold khoá guardian trở lên | Mất quyền sau `guardian_delay`. Rủi ro G10, chấp nhận. |
| Mất nhiều khoá guardian, không còn đủ threshold | Đang Normal: operator đổi guardian được bằng `UpdateConfig` sau time lock. Đang lockdown: không thoát được. |

## Đã kiểm chứng

| Ở đâu | Phần nào |
|---|---|
| LiteSVM, `.so` thật của Guard (bản devnet), Vector 2.0, verifier Falcon | Trọn vòng với guardian Falcon, tới khi khoá cũ bị từ chối (`web/console/test/drill.e2e.test.ts`, AC10) |
| Local validator, qua trình duyệt | Trọn vòng với guardian Falcon (`/drill/`), và với 2 guardian Ed25519, threshold 2 (`/recover/`) |
| Local validator, qua CLI `falcon-guardian` | 2 guardian Falcon khác nhau, threshold 2: cancel, lockdown, Unlock, approve, thực thi |
| Local validator, qua CLI `falcon-guardian` (30/12/2026) | 2 guardian Falcon chuyển hẳn mint authority khỏi Guard đang lockdown; file khoá có mật khẩu |
| Devnet | Trọn vòng ngày 29/12/2026, 2 guardian Falcon khác nhau (không phải khoá demo), threshold 2. Xem mục dưới. |

## Diễn tập trên devnet (29/12/2026)

Guard [`3keTZ7Bh…`](https://explorer.solana.com/address/3keTZ7Bh41sQE2hhXfME6znyyggby2p1qc7RjdWPJ6F9?cluster=devnet), mint [`34NfYjx2…`](https://explorer.solana.com/address/34NfYjx2xKdhyt9qBDo9LvJUUZ4Attco1DUrAUzDNibB?cluster=devnet), mint authority là Authority PDA `2jPD1Jkw8pAqXjj6AQE2XoZLrsf5hhASupWcRgsbUMSc`.

| # | Bước | CU | Giao dịch |
|---:|---|---:|---|
| 1 | Tạo tài khoản Vector guardian-1 | 6.988 | [3t19CRFh…](https://explorer.solana.com/tx/3t19CRFh341gcZ1ZiYL1TLFMqmHxPEBtTkaNdJAqtq1bNKXZfdnpwY9e2s3ofviyrL4ShxPWn24um7rph2eFLxA3?cluster=devnet) |
| 2 | Tạo tài khoản Vector guardian-2 | 11.488 | [2smXDd8R…](https://explorer.solana.com/tx/2smXDd8R71nTMzLGvRa2TcfNSoyT3YjcCNpG7GWV1aGKsgQBzxqmZ3ztXpS7WW8LkvTT3PUyJoEpArdEFK2ZTAW1?cluster=devnet) |
| 3 | Tạo mint, tạo Guard, đưa mint authority vào Guard | 21.029 | [3X3ZnQMe…](https://explorer.solana.com/tx/3X3ZnQMefJLK1RMh5axxCFd6kuzn9b8mRvnuEDFuUvayGhp2M4VQMAFmD55WPvETj7B5CPbgqh6CgDwaDP7xsvcY?cluster=devnet) |
| 4 | Khoá operator bị lộ đề xuất chiếm mint authority | 9.350 | [5ZiA5rhn…](https://explorer.solana.com/tx/5ZiA5rhnm8C42h5meSCBb4fw61DzS6aGpRoiuJX5Kgy8iFdoUqWfmFR2VXJiYgD1YB393xmeDdaGv2SzuhtWaSaj?cluster=devnet) |
| 5 | Guardian 1 (Falcon) lockdown | 178.633 | [4p5F12yw…](https://explorer.solana.com/tx/4p5F12ywdAt16QNv3ttxQwKVRmJgH2tHffTTrsHs29cMt8s3iWYxQE4kQ3iYngmTCa3rkwVS7zA9tZhbXz9y1Rys?cluster=devnet) |
| 6 | Guardian 1 (Falcon) đề xuất Unlock | 188.800 | [fuxm7aZd…](https://explorer.solana.com/tx/fuxm7aZdZ81BZA8zQmBAcdaT2fcCyEqZgcExz6ZnSLK7f8y1Bo9kuximrTTrPeAFW3WKJQnVoPiNma9sZZssiFn?cluster=devnet) |
| 7 | Guardian 2 (Falcon) duyệt | 169.268 | [5huxXjGj…](https://explorer.solana.com/tx/5huxXjGjn2C666jnVNu7MceLVozpwthgZFMXeQGGe6A1QYKcydcXXNzBRAo3tQ8VrEhMX1kJ67eAce5GJ6W1dwz1?cluster=devnet) |
| 8 | Thực thi Unlock | 5.613 | [5SKbxDZu…](https://explorer.solana.com/tx/5SKbxDZu8rCufQUS9kJ2rRb9W14LDjEbp9uuD9TudLy3gXUxXsH9VbT91dbiKMxRGEQsDmzYm6rXbWzgrByYddLY?cluster=devnet) |

Kiểm bằng mô phỏng trên devnet (không gửi, nên không có giao dịch): sau time lock, đề xuất của kẻ tấn công bị từ chối (6006);
Unlock mới có 1/2 phiếu bị từ chối (6008); sau Unlock, khoá operator cũ đề xuất lại bị từ chối (6000). Đọc lại chain: Guard ở
Normal với operator mới, mint authority không đổi.

Time lock ở đây là 60 giây (bản build devnet); bản production tối thiểu 24 giờ. Chạy lại: `web/console/test/falcon-drill.e2e.test.ts`.

## Công cụ cho guardian Falcon

`programs/authority-guard/tools/falcon-guardian` chạy trên máy guardian: lockdown, đề xuất Unlock, approve, cancel. Khoá riêng
không rời máy đó. Giới hạn ghi trong README của công cụ.

## Còn thiếu

- Chạy với ví thật (Phantom, Solflare) và với guardian ở hai máy khác nhau; đến giờ mọi khoá đều nằm trên một máy.
- CLI chưa tạo được đề xuất chuyển quyền khẩn cấp (chỉ duyệt được).
