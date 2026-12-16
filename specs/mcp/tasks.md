# Các mốc MCP Gateway

[Đặc tả](spec.md) và [thiết kế](plan.md). Trạng thái triển khai được ghi theo từng mốc. Dùng `SAMPLE_LIMIT=100` với fixture hoặc localnet. Đặt số AC trong tên test và giữ kết quả thực chạy. Bằng chứng demo devnet được ghi riêng với kết quả mô phỏng.

## Kiểm toán bàn giao offline

Node 24.20.0, npm 11.19.0, SAMPLE_LIMIT=100. Typecheck, build, 28/28 test và demo đạt. Module chưa có script lint. Credit thật 0. Các mốc sau dùng [lệnh trong README](../../mcp/README.md).

| AC | Bằng chứng và môi trường | Trạng thái |
| --- | --- | --- |
| AC1–AC3 | [program-risk.test.ts](../../mcp/test/program-risk.test.ts), 10 ca CSV tổng hợp, gồm hai dạng header, lỗi file và trường thiếu | Đạt CSV |
| AC4 | Chưa có JSON v1 sau migration, metadata và kỳ vọng Scanner để so sánh | Chặn tích hợp snapshot |
| AC5–AC6 | [stdio.test.ts](../../mcp/test/stdio.test.ts), 4 ca SDK stdio, process con chỉ đọc, mạng bị chặn | Đạt local |
| AC7–AC8 | [http.test.ts](../../mcp/test/http.test.ts), 14 ca HTTP loopback, verifier và biên nhận giả | Đạt mock |
| AC9 | Demo SDK stdio ở M4 | Đạt local |
| AC10 | Chưa có verifier và điều khoản đã duyệt, bằng chứng USDC devnet và JSON v1 | Chưa chạy |

CSV tại base thiếu các trường cấu trúc và PQ nêu trong README. Hợp đồng tại base chưa công bố `program_risk.json`. Nhóm cần xác nhận các trường sau migration và quyền sở hữu tool cùng tên trước khi tích hợp. Chưa thay đổi hợp đồng chung.

## M1 — Dữ liệu

- [x] **AC1** `ac1_filters_exact_program_and_upgrade_rows` và `ac1_paginates_filtered_records_stably`. Fixture CSV có BOM, hai dòng upgrade đúng target, một dòng quyền khác cùng target và một dòng upgrade của target khác. Test phân biệt ID hoa/thường, giữ thứ tự nguồn, đọc từ `LOCAL_DIR` và phân trang trên cùng kết quả.
- [x] **AC2 (CSV)** `ac2_distinguishes_assessment_and_snapshot_statuses` và `ac2_rejects_invalid_snapshot`. Kiểm tra hạng Thấp, thiếu bằng chứng, không tìm thấy, file vắng, thiếu cột bắt buộc, số không hữu hạn và cú pháp CSV hỏng. Kiểm tra phiên bản JSON nằm trong AC4.
- [x] **AC3** `ac3_preserves_zero_and_reports_unconfirmed_fields` và `ac3_maps_legacy_header_by_name_and_keeps_explicit_pubkey`. Fixture kiểm tra risk bằng 0, ô trống, `Chưa xác định`, thiếu PQ, m-of-n và time lock theo hai dạng header. Các ca cùng risk 0 và hạng Thấp vẫn trả PQ khác nhau theo giá trị nguồn. `key` và `pubkey` được kiểm tra riêng.
- [ ] **AC4** `ac4_matches_scanner_v1_reference`. Chạy bộ đối chiếu trong plan trên snapshot đã bàn giao. Có ca ProgramData khớp với authority null, ca thiếu bằng chứng quan sát và ca nhiều dòng upgrade trong CSV. Ghi sai khác theo program ID và trường.

**Chờ bàn giao** JSON v1, metadata lượt xuất, ánh xạ và kỳ vọng đã xác nhận. Cần CSV cùng lượt xuất cho ca tương thích nhiều dòng. Fixture cho phép kiểm chứng độc lập AC1–AC3.

- [x] **M1 smoke**. Reader đã build đọc 100 bản ghi từ `local/data/risk_scores.csv` có sẵn trên `dev/mcp-watcher`, một lần tại repo root và một lần tại `mcp/`. Hai lượt phân giải cùng đường dẫn và đều tra được quyền upgrade với trạng thái `insufficient_data` theo các trường thiếu của CSV cũ. Fixture `ac1_bounds_smoke_to_data_records` xác nhận dừng trước bản ghi ngoài giới hạn.

**Bằng chứng M1**. `SAMPLE_LIMIT=100 npm test` đạt 10/10 test. `npm run typecheck` và `npm run build` đạt. Chi phí thực 0 USD và 0 credit.

## M2 — MCP

- [x] **AC5** `ac5_discovers_and_calls_the_stdio_tool`. Dùng client SDK khởi chạy server, kiểm tra initialize, metadata thiếu, lỗi file an toàn và đóng process sạch. Qua stdio, chạy `tools/list` và `tools/call`, đối chiếu đầu ra với query trên cùng fixture và kiểm tra luồng local không yêu cầu thanh toán.
- [x] **AC6** `ac6_rejects_extra_input_and_keeps_query_read_only`. Gửi ID sai và tham số đường dẫn. Instrument fixture để phát hiện mọi lần ghi, gọi RPC hoặc thanh toán từ query.

**Bằng chứng M2**. Sau `npm ci`, Node 24.20.0 và SDK 1.32.2 chạy `npm test` với `SAMPLE_LIMIT=100` đạt 14/14 test, gồm bốn ca stdio trong `mcp/test/stdio.test.ts`. Server con chạy với quyền đọc, chặn ghi bằng Node permissions và chặn fetch/socket bằng `test/offline.mjs`. Client đối chiếu query M1, kiểm tra ID ngoài snapshot, tham số thừa, metadata null và file thiếu/hỏng. Sau đóng kết nối, PID con đã kết thúc. Typecheck, build và `npm run demo` đạt. Demo trả hai dòng upgrade cùng ID và lý do thiếu dữ liệu. Phạm vi dùng lại tool Scanner cùng tên chờ xác nhận sau migration.

## M3 — x402

- [x] **AC7** `ac7_advertises_devnet_usdc_payment_over_mcp_http`. Client MCP HTTP gọi tool trên loopback và kiểm tra HTTP 402, network devnet, mint USDC, số tiền và người nhận theo fixture.
- [x] **AC8** `ac8_releases_result_only_after_payment_verification`. Dùng facilitator giả để kiểm tra thành công, sai điều khoản, bằng chứng không hợp lệ, xác minh thất bại và snapshot thiếu hoặc hỏng trước bước thanh toán. Đối chiếu payload thành công với query đọc cùng snapshot. Kiểm tra replay, batch và verifier lỗi. Chạy lại AC5–AC6.

**M3 sau khi tách settle**. 14/14 test HTTP đạt trong 28/28 test MCP với SAMPLE_LIMIT=100, typecheck, build và demo stdio đạt. AC7 dùng SDK Streamable HTTP và codec @x402/core 2.34.0. AC8 kiểm tra hạn giả, sai điều khoản, transport lỗi, replay, hai request cùng proof chỉ settle một lần, settle lỗi, timeout hoặc không xác định đều không trả dữ liệu. Test stdio chặn cả listen và connect. 0 credit, 0 USDC. Phạm vi chống trùng và điều kiện AC10 ở [README](../../mcp/README.md).

**Bằng chứng M3 trước khi tách settle**. Với `SAMPLE_LIMIT=100`, `npm --prefix mcp test` đạt 18/18 test trong ba file, gồm bốn test HTTP. Client SDK nhận 402, gửi lại bằng chứng giả và nhận biên nhận mô phỏng cùng kết quả khớp M1. Khi gửi đồng thời hai yêu cầu cùng bằng chứng, verifier giả chỉ chấp nhận một lượt. Test từ chối sai điều khoản, sai program, lỗi verifier, batch, nguồn lỗi và thiếu verifier. Typecheck và build đạt. Demo stdio miễn phí trả dòng 1 và 3 của fixture. Chi phí thực 0 USD, 0 credit, không có giao dịch.

**Chờ nhóm chốt** giá, tài khoản nhận, client và facilitator cho AC10. Test dùng mint [USDC Solana Devnet](https://developers.circle.com/stablecoins/usdc-contract-addresses) và [network x402](https://github.com/x402-foundation/x402/blob/main/docs/core-concepts/network-and-token-support.mdx).

## M4 — Demo

- [x] **AC9 — Demo local**. `npm --prefix mcp run demo` chạy [client SDK](../../mcp/src/demo.ts), khám phá tool qua stdio và tra CSV fixture miễn phí. Kết quả `insufficient_data` gồm dòng 1 hạng Thấp, risk 0, và dòng 3 hạng Chưa xác định, risk null kèm lý do thiếu. Bằng chứng là đầu ra demo.
- [ ] **AC10 — Demo devnet theo proposal §9.1**. Ghi lại agent khám phá và gọi tool qua MCP HTTP, nhận 402, hoàn tất x402 USDC devnet và nhận đánh giá từ JSON v1 cùng metadata đã đối chiếu. Owner demo cung cấp bằng chứng devnet. Kết quả loopback với facilitator giả kiểm chứng AC7–AC8.

**Chờ bàn giao** snapshot đã đối chiếu, cấu hình devnet được nhóm chốt và bằng chứng demo từ người phụ trách.
