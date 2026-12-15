# Scanner — tiến độ và cách kiểm tra

[Tiêu chí chấp nhận](spec.md) · [Thiết kế](plan.md)

## Đối chiếu với test

Mỗi dòng dẫn tới một test trong `scanner/tests/`. Dấu chọn ghi nhận ca đã chạy đạt trên dữ liệu tách biệt.

### [Thư mục và fixture](../../scanner/tests/test_load_demo_fixture.py)

- [x] AC1 — `test_monorepo_paths`
- [x] AC2 — `test_loads_the_same_two_upgrade_authorities_twice`
- [x] AC2 — `test_refuses_an_existing_non_fixture_db_without_writing`

### [Tính điểm, phân giải và xuất báo cáo](../../scanner/tests/test_fixes.py)

- [x] AC3 — `test_missing_value_remains_blank_in_both_csvs`
- [x] AC4 — `test_zero_value_remains_a_number_in_both_csvs`
- [x] AC5 — `test_shared_upgrade_key_counts_project_tvl_once_in_csv`
- [x] AC6 — `test_missing_project_value_makes_shared_key_total_unknown`
- [x] AC7 — `test_controller_without_programdata_keeps_known_value`
- [x] AC8 — `test_controller_with_null_authority_is_verified_immutable`
- [x] AC10 — `test_resolver_chain`
- [x] AC11 — `test_self_upgrading_program`
- [x] AC12 — `test_goki_controls_authority`
- [x] AC13 — `test_time_lock_boundary_changes_tier_without_changing_score`
- [x] AC14 — `test_report_header_shows_source_from_snapshot_metadata`
- [x] AC15 — `test_credits_require_a_valid_snapshot_time`

### [CLI và MCP](../../scanner/tests/test_query_risk.py)

- [x] AC9 — `test_revoked_requires_a_matching_observed_programdata_row`
- [x] AC16 — `test_cli_and_shared_function_agree_with_fixture_csv`
- [x] AC17 — `test_invalid_id_missing_snapshot_and_outside_program`
- [x] AC18 — `test_mcp_stdio_returns_same_snapshot_results_as_cli`

### [HTTP x402](../../scanner/tests/test_x402.py)

- [x] AC19 — `test_payment_required_then_verify_settle_and_return_risk`
- [x] AC20 — `test_wrong_payer_and_failed_settlement_do_not_return_risk`
- [x] AC21 — `test_client_does_not_sign_when_terms_differ`
- [x] AC22 — `test_loopback_with_sdk_facilitator_and_stub_devnet_rpc`

## Chạy lại trên Windows

Dùng Python 3.12. Mở PowerShell tại `scanner/`. Chuẩn bị môi trường ở gốc repo theo [README](../../scanner/README.md), sau đó cài [MCP và Scanner](../../scanner/requirements-mcp.txt). Cài [x402](../../scanner/requirements-x402.txt) vào môi trường riêng vì yêu cầu phiên bản `httpx` khác nhau. Chỉ bước cài đặt cần truy cập kho thư viện.

```powershell
$py = '..\.venv\Scripts\python.exe'
& $py -m pip install -r requirements-mcp.txt
$xenv = Join-Path $env:TEMP ('qe-x402-' + [guid]::NewGuid())
& $py -m venv $xenv
$xp = Join-Path $xenv 'Scripts\python.exe'
& $xp -m pip install -r requirements-x402.txt
```

Chạy test và demo trong cùng phiên PowerShell. Chọn thư mục mới trước khi nạp mẫu vì các module cấu hình có thể tạo thư mục dữ liệu ngay khi import.

```powershell
$env:PYTHONUTF8 = '1'
$env:SAMPLE_LIMIT = '100'
$env:LOCAL_DIR = Join-Path $env:TEMP ('qe-test-' + [guid]::NewGuid())
& $py -m unittest discover -s tests -v
& $xp -m unittest tests.test_x402 -v
$env:LOCAL_DIR = Join-Path $env:TEMP ('qe-fixture-' + [guid]::NewGuid())
& $py -m demo.load_demo_fixture
if ($LASTEXITCODE) { throw 'Không nạp được fixture' }
& $py -m demo.step5_report
if ($LASTEXITCODE) { throw 'Không xuất được báo cáo' }
& $py -m demo.query_risk 4vJ9JU1bJJE96FWSJKvHsmmFADCg4gpZQff4P3bkLKi
& $py -m demo.query_risk 8qbHbw2BbbTHBW1sbeqakYXVKRQM8Ne7pLK7m6CVfeR
```

| Ca trong `upgrade-fixture-v1` | Risk (USD) | Hạng | Kết quả |
| --- | ---: | --- | --- |
| A | 5.000.000 | Vàng | `assessed` |
| B | `null` | Chưa xác định | `insufficient_data`, lý do `missing_value` |

Trong PR #2, môi trường Scanner và MCP chạy đạt 38 test và bỏ qua 4 test x402. Môi trường x402 chạy đạt riêng cả 4 test này. Tổng cộng 42 test khác nhau, 0 credit Helius. Kết quả chỉ bao phủ dữ liệu mẫu, RPC mô phỏng và HTTP loopback. Chưa kiểm chứng giao dịch thật hoặc dữ liệu live.
