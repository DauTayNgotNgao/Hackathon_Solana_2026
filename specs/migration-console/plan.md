# Migration Console: thiết kế kỹ thuật (plan)

## 1. Công nghệ

- Next.js (App Router) + TypeScript, xuất trang tĩnh (`output: "export"`) để không cần máy chủ.
- `@solana/kit` cho RPC và giao dịch; Wallet Standard / wallet-adapter để kết nối ví.
- Client của Authority Guard sinh từ IDL (task T4.1 của Guard).
- SDK `@blueshift-gg/vector` để tạo tài khoản guardian Vector.
- Không gọi API trả phí. RPC: devnet công khai, hoặc Helius Free có đếm credit.

## 2. Vị trí trong repo

```
web/console/
  app/                 # các trang: /, /project/[id], /guard/new, /guard/[address], /drill
  lib/rpc.ts           # bọc RPC, đếm credit, dừng ở 80%
  lib/authorities.ts   # đọc upgrade/mint/freeze authority trực tiếp từ chain
  lib/scanner.ts       # đọc dữ liệu Scanner
  lib/guard.ts         # tạo lệnh Authority Guard
  public/data/         # JSON do script xuất từ Scanner
scripts/export_console_data.py  # risk_scores.csv + stats.json -> web/console/public/data/*.json
```

## 3. Dữ liệu từ Scanner

`export_console_data.py` sinh:
- `snapshot.json`: slot, thời điểm, giá SOL, commit (B5 của Phần 1).
- `projects.json`: mỗi dự án gồm tên, V, hạng rủi ro và danh sách quyền.
- `authorities/<key>.json`: chia nhỏ theo khoá để trang tải nhanh.

Chỉ xuất dữ liệu công khai on-chain và nhãn dự án. Không xuất ghi chú nội bộ.

## 4. Đọc authority trực tiếp

- Program: đọc account program → địa chỉ ProgramData → `dataSlice` offset 4, độ dài 41 (giống Scanner).
- Mint: đọc account mint (SPL Token / Token-2022), giải mã mint authority, freeze authority và extension PermanentDelegate.
- Mỗi trang tối đa vài lời gọi `getMultipleAccounts`.

## 5. Kiểm thử

- Đơn vị (Vitest): giải mã ProgramData, mint, Token-2022 extension; kiểm tra 4 ký tự xác nhận; đếm credit.
- Tích hợp: chạy với LiteSVM hoặc local validator cho luồng tạo Guard và chuyển quyền.
- E2E (Playwright) cho kịch bản diễn tập, dùng ví thử trên devnet do người trong đội cấp.
