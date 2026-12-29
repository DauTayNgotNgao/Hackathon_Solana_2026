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
| Lộ từ threshold khoá guardian trở lên | Mất quyền sau `guardian_delay`. Rủi ro G10, chấp nhận. |
| Mất nhiều khoá guardian, không còn đủ threshold | Đang Normal: operator đổi guardian được bằng `UpdateConfig` sau time lock. Đang lockdown: không thoát được. |

## Đã kiểm chứng

| Ở đâu | Phần nào |
|---|---|
| LiteSVM, `.so` thật của Guard (bản devnet), Vector 2.0, verifier Falcon | Trọn vòng với guardian Falcon, tới khi khoá cũ bị từ chối (`web/console/test/drill.e2e.test.ts`, AC10) |
| Local validator, qua trình duyệt | Trọn vòng với guardian Falcon (`/drill/`), và với 2 guardian Ed25519, threshold 2 (`/recover/`) |
| Devnet | Tới bước lockdown (28/12/2026). **Bước Unlock chưa chạy trên devnet.** |

## Còn thiếu

- **Guardian Falcon thật chưa có công cụ ký.** `falcon-keygen` chỉ tạo khoá và in phần công khai. Chữ ký Falcon hiện chỉ có
  trong test và trong trang diễn tập (khoá demo công khai). Cần một CLI chạy trên máy guardian để ký lockdown, approve, propose.
