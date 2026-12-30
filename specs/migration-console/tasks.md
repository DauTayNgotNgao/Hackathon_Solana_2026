# Migration Console: danh sách việc (tasks)

Làm sau Đợt 0 và Đợt 1 của Authority Guard, vì Console cần IDL của program.
Riêng C1 đến C3 làm được ngay, không phụ thuộc program.

- [x] C1 (bỏ, 18/12/2026) Console đọc thẳng `program_risk.json` của Scanner; chỉ cần `scripts/sync-data.mjs` chép file.
- [x] C2 Khung Next.js ở `web/console`, `lib/rpc.ts` có đếm credit, kèm test.
- [x] C3 Trang tra cứu: đọc JSON Scanner và đọc authority trực tiếp (AC1, AC2).
  Kết quả 18/12/2026: 24/24 test Vitest (đếm credit, giải mã ProgramData/mint/Token-2022, schema `program_risk.json`,
  AC1, AC2). `next build` xuất trang tĩnh được. Thử thật trên RPC công khai mainnet: Jupiter và USDC đọc đúng, 3 lời gọi.
- [x] C4 Kết nối ví, kiểm tra quyền (AC3).
- [x] C5 Trang tạo Guard, dùng client sinh từ IDL.
- [x] C6 Trang chuyển quyền có xác nhận 4 ký tự (AC4, AC6).
- [x] C7 Trang xác minh (AC5).
  Kết quả 18/12/2026: 48/48 test Vitest (thêm kiểm tham số Guard, dựng lệnh bằng client IDL, AC3, AC4, AC5 với chain giả).
  `next build` xuất 4 trang. Chưa thử với ví thật trên devnet: cần program đã deploy (T4.3 của Guard).
  C7 nằm chung trang `/protect/` (đọc lại chain ngay sau khi gửi); trang xem Guard theo địa chỉ để làm cùng C9.
- [x] C8 Hỗ trợ vault Squads: tạo giao dịch dạng đề xuất cho Squads.
  Kết quả 18/12/2026: `@sqds/multisig-kit` 0.1.1; kiểm vault 0–3 khớp authority, member có Initiate; đề xuất gồm
  vaultTransactionCreate (adopt bên trong) + proposalCreate (+ proposalApprove nếu có Vote). 53/53 test. Chưa thử devnet.
- [x] C9 Trang diễn tập trên devnet (AC8). Kết quả 18/12/2026: trang `/drill/`; kịch bản chạy trọn trên LiteSVM
  với `.so` thật của Guard (build devnet), Vector và verifier Falcon: 3/3 (gồm đối chứng không lockdown thì mất quyền,
  và chữ ký trên nonce cũ bị từ chối). **Chưa chạy được trên devnet**: chờ Vector được deploy (plan mục 4c).
- [x] C10 E2E Playwright cho kịch bản diễn tập. Kết quả 18/12/2026: chạy trên local validator (WSL) với Guard
  build devnet, Vector và verifier Falcon thật, ví giả Wallet Standard; Chromium bấm đủ 5 bước, 1/1 đạt (1,1 phút).
  Chưa chạy trên devnet (chờ Vector).
- Cập nhật 28/12/2026, Vector 2.0 (`vector6ET…`, SDK `@blueshift-gg/vector` 0.2.0-rc.2): đổi địa chỉ program và địa
  chỉ tài khoản demo (`4x98yVJe…`, Rust `find_vector_pda` và script JS cho cùng kết quả), thêm `validUntil`. Test
  diễn tập LiteSVM chạy với `.so` dump từ devnet: 4/4 (thêm ca chữ ký quá hạn bị từ chối). E2E Playwright trên local
  validator: 1/1. Unit test 58/58. Còn chặn devnet: deploy Guard (T4.3) và tạo tài khoản Vector demo (cần giao dịch v1).
- [x] C11 Tạo tài khoản Vector cho guardian bằng giao dịch v1 (plan mục 4d): đọc `pub.json`, kiểm địa chỉ, dựng
  `Initialize`, gửi v1 khi ví hỗ trợ; nút tạo tài khoản demo ở trang diễn tập. Test: đơn vị (parse, địa chỉ, cỡ
  giao dịch v1), LiteSVM tạo tài khoản demo bằng giao dịch v1 thật thay cho tài khoản dựng sẵn.
  Kết quả 28/12/2026: `lib/vector-account.ts` (đọc `pub.json`, tính lại địa chỉ, từ chối file có trường khoá riêng,
  dựng `Initialize`); `lib/send.ts` gửi v1 với hạn mức ước lượng bằng một lần mô phỏng; `useWalletSupportsV1` đọc
  `supportedTransactionVersions` của ví. Trang Tạo Guard có mục tài khoản Vector của guardian; trang diễn tập có nút tạo
  tài khoản demo. `Initialize` của khoá Falcon: hơn 1.232 byte ở v0, 1.309 byte ở v1. Unit test 65/65; LiteSVM với
  `.so` từ devnet 4/4, tài khoản demo tạo bằng giao dịch v1 thật; E2E Playwright 1/1: validator không bơm sẵn tài
  khoản demo, ví giả (hỗ trợ v1) bấm nút tạo rồi chạy trọn diễn tập. Chưa thử ví thật (Phantom, Solflare) với v1.
- [x] C12 Phục hồi sau lockdown (AC9, AC10): trang `/recover/` cho guardian ký bằng ví; diễn tập thêm bước Unlock.
  Kết quả 29/12/2026: `lib/recover.ts`, trang `/recover/?guard=<địa chỉ>` (Watcher gắn link được), diễn tập thêm bước 6 và 7.
  Unit test 86/86; LiteSVM với `.so` thật 5/5 (Unlock dùng lại khoá cũ bị từ chối, mã 6023; `propose` Unlock qua Vector
  1.173 byte); E2E Playwright trên local validator 2/2. Chưa chạy bước Unlock trên devnet, chưa thử ví thật.
- [x] C13 Diễn tập chạy được với Phantom (30/12/2026). Lần thử ví thật đầu tiên hỏng ở bước lockdown: Phantom tự thêm hai
  lệnh ComputeBudget trước khi ký, còn chữ ký Falcon phủ cả giao dịch nên Vector từ chối. Giao dịch của guardian Falcon
  giờ gửi bằng ví tạm sinh trong trang (WebCrypto, không xuất được, chỉ nằm trong bộ nhớ), nạp 0,005 SOL devnet ở bước
  Chuẩn bị. Ví giả của E2E nay thêm ComputeBudget như Phantom. CLI `falcon-guardian` và trang `/recover/` không dính lỗi
  này: CLI tự ký và gửi, `/recover/` dùng guardian Ed25519 ký thẳng bằng ví.
- [x] C14 Làm lại giao diện để demo (30/12/2026): đen chủ đạo, trắng và đỏ làm điểm nhấn, thanh trên cùng vải carbon
  (vải dệt là SVG tự vẽ trong `public/`, không dùng hình hay logo của bên khác); trang diễn tập thành một sân khấu, mỗi bước
  một nút, đồng hồ đếm ngược lớn, nhật ký giao dịch có link explorer. Chuyển trang không còn làm mất kết nối ví. Chỉ liệt kê
  ví hỗ trợ mạng đang dùng. `E2E_SHOTS=<thư mục> npm run e2e -- drill.spec.ts` chụp từng cảnh.
- [x] C15 Trang giới thiệu dự án ở `/` (30/12/2026), trang tra cứu chuyển sang `/lookup/`. Bố cục theo các đội thắng hackathon của
  Colosseum: một câu nói sản phẩm, vấn đề, bản ghi chạy thật, cách hoạt động, chi phí, công cụ, giới hạn, mời dùng thử. Bản ghi
  dùng 5 giao dịch devnet thật, mỗi bước có link explorer. Trang viết bằng tiếng Anh. Test: `e2e/landing.spec.ts`.
- [x] C16 Toàn bộ chữ trên Console bằng tiếng Anh (30/12/2026). Hạng rủi ro trong dữ liệu Scanner vẫn là `Đỏ`, `Vàng`, `Thấp` theo
  `docs/data-contract.md`; Console hiển thị High, Medium, Low.
- [x] C17 Logo và hiệu ứng (30/12/2026): logo chữ A (`app/logo.tsx`, `app/icon.svg`); hình động canvas ở đầu trang giới thiệu
  (`app/assault.tsx`, dừng được, tĩnh khi hệ điều hành bật giảm chuyển động, nghỉ khi cuộn khuất); lưỡi cắt quét khi đổi cảnh ở
  bản ghi và trang diễn tập; nút phát bản ghi. Tự viết, không thêm thư viện.
