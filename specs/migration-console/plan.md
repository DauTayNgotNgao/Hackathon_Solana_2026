# Migration Console: thiết kế kỹ thuật (plan)

## 1. Công nghệ

- Next.js (App Router) + TypeScript, xuất trang tĩnh (`output: "export"`) để không cần máy chủ.
- `@solana/kit` cho RPC và giao dịch; Wallet Standard / wallet-adapter để kết nối ví.
- Client của Authority Guard sinh từ IDL: `programs/authority-guard/client` (task T4.1 của Guard), dùng qua `file:`.
- SDK `@blueshift-gg/vector` để tạo tài khoản guardian Vector.
- Không gọi API trả phí. Hai RPC tách nhau (mục 4a): tra cứu đọc mainnet công khai, giao dịch dùng devnet.

## 2. Vị trí trong repo

```
web/console/
  app/                 # các trang: / (tra cứu), /guard/new/, /protect/?target=&guard=, /drill/ (C9)
                       # trang tĩnh không có route động: tham số đi qua query string
  lib/rpc.ts           # bọc RPC, đếm credit, dừng ở 80%
  lib/authorities.ts   # đọc upgrade/mint/freeze authority trực tiếp từ chain
  lib/scanner.ts       # đọc program_risk.json của Scanner
  lib/guard.ts         # tạo lệnh Authority Guard
  public/data/         # program_risk.json chép từ LOCAL_DIR (gitignore, không commit)
  scripts/sync-data.mjs  # chép LOCAL_DIR/data/program_risk.json -> public/data/
```

## 3. Dữ liệu từ Scanner

Đổi ngày 18/12/2026: bỏ `export_console_data.py`. Scanner (bước 5, `dev/scanner`) đã xuất
`local/data/program_risk.json` phiên bản 1, cùng file MCP đọc (`docs/data-contract.md`). Console chép file này vào
`public/data/` khi build (`npm run sync-data`) và kiểm schema bằng zod giống MCP. Không đọc file thì trang tra cứu
vẫn chạy, chỉ đọc trực tiếp từ RPC.

- `snapshot`: nguồn, slot, `captured_at`, commit. Quá 24 giờ thì Console đọc lại authority từ RPC (spec luồng 1).
- `programs[id]`: `assessment_status`, `key`, `structure`, `v`, `risk`, `tier`, `missing_reasons`, `evidence.project`.
- Tra theo tên dự án: tìm trong `evidence.project`.

File chỉ có dữ liệu công khai on-chain và nhãn dự án.

## 4a. RPC và đếm credit

- Hai endpoint: `NEXT_PUBLIC_LOOKUP_RPC` (mặc định `https://api.mainnet-beta.solana.com`, chỉ đọc, vì dữ liệu Scanner
  là mainnet) và `NEXT_PUBLIC_ACTION_RPC` (mặc định devnet công khai, cho mọi giao dịch Guard).
- Trang tĩnh chạy trong trình duyệt nên không có chỗ giấu API key: Console không dùng URL Helius có key.
- `lib/rpc.ts` đếm mọi lời gọi theo bảng giá credit của Helius (thường 1; `getProgramAccounts` 10, bị chặn;
  `getProgramAccountsV2` 1). Mỗi endpoint có ngân sách; vượt 80% thì từ chối gọi tiếp. Bộ đếm lưu theo tháng
  trong `localStorage`.

## 4. Đọc authority trực tiếp

- Program: đọc account program → địa chỉ ProgramData → `dataSlice` offset 4, độ dài 41 (giống Scanner).
- Mint: đọc account mint (SPL Token / Token-2022), giải mã mint authority, freeze authority và extension PermanentDelegate.
- Mỗi trang tối đa vài lời gọi `getMultipleAccounts`.

## 4b. Vault Squads (C8)

- Dùng `@sqds/multisig-kit` (SDK `@solana/kit` chính thức của Squads v4, `SQDS4ep65T869zMMBKyuUq6aD6EgTu8psMjkvj52pCf`).
- Từ authority không suy ngược ra multisig được, nên người dùng nhập địa chỉ multisig. Console kiểm vault index 0–3:
  vault PDA phải đúng bằng authority hiện tại, và ví đang kết nối phải là member có quyền Initiate.
- Console tạo một giao dịch gồm `vaultTransactionCreate` (bên trong là `adopt_program`/`adopt_mint` với vault làm
  `current_authority` và payer), `proposalCreate`, và `proposalApprove` nếu member có quyền Vote. Các member còn lại
  duyệt và thực thi trong app Squads. Sau đó người dùng bấm "Kiểm tra lại" để đọc chain (AC5).
- Vẫn bắt buộc gõ lại 4 ký tự trước khi tạo đề xuất.

## 4c. Diễn tập (C9)

- Tài sản diễn tập là một **mint SPL mới** (tạo bằng `createAccountWithSeed` từ ví, không cần khoá phụ), không phải
  program: deploy program từ trình duyệt quá nặng. Kịch bản giống T3.3 của Guard, chỉ đổi loại quyền.
- Ví người dùng là operator (coi như khoá đã lộ) và trả phí. Guardian duy nhất là tài khoản Vector của khoá Falcon demo
  (`lib/drill-key.ts`): khoá riêng sinh lại từ một nhãn công khai bằng `@noble/post-quantum`, ký trong trình duyệt,
  gửi qua Vector bằng `@blueshift-gg/vector` (Verify → Advance → Passthrough). Giao dịch lockdown 1.071 byte.
- Cần bản build `--features devnet` của Guard (time lock 60 giây).
- Lệnh thực thi của kẻ tấn công chỉ **mô phỏng** (`simulateTransaction`, `sigVerify: false`), không bắt ví ký lệnh hỏng.
- Điều kiện trên devnet (trang tự kiểm, 1 credit): program Guard, program Vector 2.0 `vector6ET…`, verifier
  `Fa1con512…` và tài khoản Vector demo (`4x98yVJe…`). Ngày 28/12/2026: Vector 2.0 và verifier đã có trên devnet lẫn
  mainnet; bản dump từ hai cụm trùng từng byte với `vector.so` của crate `vector-testing` 0.2.0-rc.2 và với verifier
  build từ tag `v0.1.0-rc.2`. Bản cũ `vectorcLB…` (18/12) không bao giờ được deploy; đã bỏ.
- Vector 2.0 bắt buộc mỗi chữ ký có hạn (`validUntil`). Console lấy slot của chính lần đọc nonce (không tốn thêm
  credit) cộng `DEFAULT_VALID_SLOTS` (300 slot, khoảng 2 phút).
- Tài khoản Vector demo phải tạo trước một lần: lệnh `Initialize` với identity 1.024 byte nặng khoảng 1.297 byte, vượt
  giới hạn giao dịch thường (1.232), nên cần giao dịch V1 (SIMD-0385), ví chưa hỗ trợ.

## 5. Kiểm thử

- E2E (C10): `e2e/start-validator.sh` chạy `solana-test-validator` nạp ba program và tài khoản Vector demo
  (`e2e/demo-vector-account.mjs`); `npm run e2e` build trang với `NEXT_PUBLIC_ACTION_RPC` trỏ vào validator rồi chạy
  Playwright. Ví giả (`e2e/fake-wallet.ts`) theo Wallet Standard, khoá Ed25519 do test sinh ra, ký bằng WebCrypto.


- Đơn vị (Vitest): giải mã ProgramData, mint, Token-2022 extension; kiểm tra 4 ký tự xác nhận; đếm credit.
- Tích hợp: chạy với LiteSVM hoặc local validator cho luồng tạo Guard và chuyển quyền.
- E2E (Playwright) cho kịch bản diễn tập, dùng ví thử trên devnet do người trong đội cấp.
