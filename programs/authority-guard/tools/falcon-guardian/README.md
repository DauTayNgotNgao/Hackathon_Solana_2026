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
# Khi đang lockdown: đưa hẳn quyền sang khoá khác, không qua Unlock
cargo run --release -- move-program guardian-1 --guard <GUARD> --payer <keypair.json> --program <PROGRAM> --new-authority <ĐỊA CHỈ>
cargo run --release -- move-mint    guardian-1 --guard <GUARD> --payer <keypair.json> --mint <MINT> --authority MintTokens --new-authority <ĐỊA CHỈ>
# Đề xuất đã đủ phiếu và hết giờ chờ: ai cũng thực thi được, không cần khoá guardian
cargo run --release -- execute --guard <GUARD> --payer <keypair.json> --proposal <SỐ>
```

- **Chuẩn bị một lần:** tạo khoá bằng `falcon-keygen new` (hỏi mật khẩu để mã hoá file khoá), rồi tạo tài khoản Vector ở trang Tạo Guard của Console bằng file
  `.pub.json`. `--payer` là một ví Ed25519 có ít SOL, chỉ trả phí và rent của đề xuất, không có quyền gì với Guard.
- **Trước khi ký**, CLI đọc Guard và đề xuất từ chain, in nội dung ra và bắt gõ lại 4 ký tự cuối của địa chỉ quan trọng nhất
  (operator mới, chủ mới…). `--dry-run` ký và mô phỏng, không gửi.
- **Sau khi gửi**, CLI đọc lại chain. Thực thi Unlock thì ai cũng làm được, ở trang `/recover/` của Console hoặc bằng lệnh `execute`.
- **RPC:** mặc định devnet công khai. Đổi bằng `--rpc` hoặc `FALCON_GUARDIAN_RPC` (nên dùng biến môi trường nếu URL có api-key).
  Mainnet bị từ chối vì chưa audit.

## Giới hạn

- Nội dung đề xuất lấy từ RPC. RPC gian lận có thể hiện sai nội dung; hãy so `status` qua một RPC khác và hỏi lại người
  đề xuất qua kênh riêng trước khi duyệt.
- File khoá được mã hoá bằng mật khẩu (Argon2id, XChaCha20-Poly1305). Khoá cũ chưa mã hoá vẫn dùng được; đặt mật khẩu bằng
  `falcon-keygen encrypt <tên>`. Quên mật khẩu là mất khoá. Máy đang bị chiếm lúc guardian gõ mật khẩu thì vẫn lộ khoá.
- Script đặt mật khẩu qua biến môi trường `FALCON_PASSPHRASE`; đừng dùng cách này trên máy guardian thật.
- Giao dịch của ví trả phí vẫn dùng Ed25519. Lộ khoá ví này không cho ai quyền với Guard, nhưng có thể mất SOL phí.
- CLI không tạo được đề xuất đổi cấu hình hay bỏ quyền vĩnh viễn; duyệt được nếu guardian khác tạo.
- Đề xuất chuyển quyền gần sát giới hạn 1.232 byte của giao dịch, nên CLI có thể ký lại vài lần để lấy chữ ký ngắn hơn.

## Test

`cargo test --release` (không cần mạng). E2E trên local validator: `e2e.sh`.
