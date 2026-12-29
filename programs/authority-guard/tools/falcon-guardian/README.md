# falcon-guardian

CLI cho guardian Falcon-512 của Authority Guard. Chạy trên máy của guardian (Linux/WSL), ký bằng khoá do `falcon-keygen` tạo.
Khoá riêng chỉ được đọc để ký tại chỗ: không in ra, không gửi đi.

```bash
cd programs/authority-guard/tools/falcon-guardian
cargo run --release -- status   --guard <GUARD>
cargo run --release -- lockdown guardian-1 --guard <GUARD> --payer <keypair.json>
cargo run --release -- unlock   guardian-1 --guard <GUARD> --payer <keypair.json> --new-operator <ĐỊA CHỈ>
cargo run --release -- approve  guardian-2 --guard <GUARD> --payer <keypair.json> --proposal <SỐ>
cargo run --release -- cancel   guardian-1 --guard <GUARD> --payer <keypair.json> --proposal <SỐ>
```

- **Chuẩn bị một lần:** tạo khoá bằng `falcon-keygen new`, rồi tạo tài khoản Vector ở trang Tạo Guard của Console bằng file
  `.pub.json`. `--payer` là một ví Ed25519 có ít SOL, chỉ trả phí và rent của đề xuất, không có quyền gì với Guard.
- **Trước khi ký**, CLI đọc Guard và đề xuất từ chain, in nội dung ra và bắt gõ lại 4 ký tự cuối của địa chỉ quan trọng nhất
  (operator mới, chủ mới…). `--dry-run` ký và mô phỏng, không gửi.
- **Sau khi gửi**, CLI đọc lại chain. Thực thi Unlock thì ai cũng làm được, ở trang `/recover/` của Console.
- **RPC:** mặc định devnet công khai. Đổi bằng `--rpc` hoặc `FALCON_GUARDIAN_RPC` (nên dùng biến môi trường nếu URL có api-key).
  Mainnet bị từ chối vì chưa audit.

## Giới hạn

- Nội dung đề xuất lấy từ RPC. RPC gian lận có thể hiện sai nội dung; hãy so `status` qua một RPC khác và hỏi lại người
  đề xuất qua kênh riêng trước khi duyệt.
- File khoá chưa mã hoá bằng mật khẩu (quyền 600). Máy guardian bị chiếm là lộ khoá.
- Giao dịch của ví trả phí vẫn dùng Ed25519. Lộ khoá ví này không cho ai quyền với Guard, nhưng có thể mất SOL phí.
- Chỉ đề xuất được Unlock. Chuyển quyền khẩn cấp (`SetProgramAuthority`…) thì duyệt được, chưa tạo được đề xuất từ CLI.

## Test

`cargo test --release` (không cần mạng). E2E trên local validator: `e2e.sh`.
