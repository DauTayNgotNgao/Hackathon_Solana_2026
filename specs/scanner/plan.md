# Scanner: thiết kế

[Đặc tả](spec.md) · [Tiến độ](tasks.md) · [Cách chạy](../../scanner/README.md)

## 1. Luồng (`scanner/scripts/run_v2.bat`)

```
test
step3f_bytecode   MinHash + security.txt (luôn đọc program case)        ~1 credit / 10 program
step3m_vaults     vault theo program cho case, RPC + slot                 1 credit / trang GPA, 1 credit / 100 vault
step3c_keys       phân loại khoá, thành viên multisig (Vote/Execute), Guard, Falcon
step3j_pda        PDA -> program điều khiển, DAO, Goki                    ~6 credit / PDA
step3c_keys, step3j_pda (lượt hai: multisig lồng nhau, vault Squads index lớn)
step3n_dao        số ví cần để DAO thông qua                               1 credit / trang
step3m_vaults     lượt hai: vault adapter có chủ vừa được step3j xác nhận
step3l_solscan    đối chiếu số dư với Solscan, nhãn Solscan                100 CU / lượt
validate_case     authority qua hai RPC (cập nhật DB nếu đổi), độ phủ, nguồn gán dự án
step5_report      hai kết quả control / impact, hạng, file xuất
validate_case     lượt hai: kiểm lỗi cũ không quay lại trên kết quả step5
case_report       một trang cho mỗi protocol
stats_report
```

`CASES=raydium` chỉ chạy Raydium (khi thiếu credit: làm trọn Raydium trước, không bỏ kiểm chứng).

## 2. Bảng mới

| Bảng | Nội dung |
| --- | --- |
| `vaults` | vault, program, case, owner, mint, số dư thô, decimals (đọc từ mint), giá, giá trị, cách tìm, bằng chứng chủ, slot |
| `vault_runs` | mỗi program: cách tìm, số pool, số vault, số token thanh khoản, tổng, số vault bị loại (kém thanh khoản / sai chủ), slot đầu–cuối |
| `vault_crosscheck` | (owner, mint): RPC và Solscan, % lệch, `khop` / `lech` / `solscan_thieu` |
| `program_security` | security.txt: name, project_url, contacts, source_code, dự án khớp theo tên miền |
| `program_solscan_label` | nhãn Solscan của program |
| `ms_members`, `guards`, `dao_power`, `prices`, `solscan_log`, `solscan_cache`, `custody`, `owner_info` | như bản trước |

## 3. Cách tìm vault (`cases.py`)

| Program | Cách | Chi tiết |
| --- | --- | --- |
| Raydium AMM v4 | authority | PDA `["amm authority"]` (= `5Q544f…`); GPA Token Program lọc mint + owner cho từng token thanh khoản |
| Raydium CPMM | authority | PDA `["vault_and_lp_mint_auth_seed"]` |
| Raydium CLMM | pool | PoolState 1544 byte: (mint0 @73, vault0 @137), (mint1 @105, vault1 @169); chủ vault = pool |
| Orca Whirlpools | pool | Whirlpool 653 byte: (mint_a @101, vault_a @133), (mint_b @181, vault_b @213); chủ vault = pool |
| Orca Token Swap V2 | pool | SwapV1 324 byte: (mint_a @131, token_a @35), (mint_b @163, token_b @67); chủ = PDA([swap]) |
| Raydium Stable AMM, Orca Aquafarm | adapter | Token account trong adapter; chủ phải do program điều khiển |

Token để đo: MAJOR_MINTS (USDC, USDT, wSOL, LST, RAY, ORCA…) + token Solscan thấy trong vault (≥ 10.000 USD) + token xuất
hiện ở ≥ 3 pool; chỉ cộng token có giá DefiLlama confidence ≥ 0,9.

## 4. Module

- `keygraph.py`: cây yêu cầu khoá, `cost`, `has_pq`, `exposure_curve`, `single_key_values`.
- `resolver.py`: dựng cây từ DuckDB (Guard → Falcon → Squads → Goki → DAO → ví → PDA), mô tả bằng lời, config authority.
- `step5_report.py`: `Assets` (vault theo program), `score_rows` (control + impact + hạng), `protocol_exposure`,
  `key_scores`, `program_risk_snapshot` (v2), `publish_snapshot` (thay nguyên tử, thử lại khi Windows khoá file).
- `validate_case.py`, `case_report.py`, `step3l_solscan.py`, `security_txt.py`, `custody_all.py` (tuỳ chọn, đo toàn hệ
  sinh thái qua Solscan; không nằm trong luồng case study).

## 5. Đầu ra

| File | Người đọc |
| --- | --- |
| `program_risk.json` (phiên bản 2) | MCP, Console: phải lên v2 cùng đợt (người phụ trách MCP/Console) |
| `protocol_exposure.json` (phiên bản 2) | Console, báo cáo |
| `cases/raydium.html`, `cases/orca.html` | Gửi developer của protocol (trước khi đăng X) |
| `validation.csv/json`, `vault_crosscheck.csv` | Đội, technical report |
| `risk_scores.csv`, `key_scores.csv`, `report.html`, `stats.json` | Đội |

## 6. Nối với Authority Guard

Scanner cho: khoá nào, điều khiển program nào, bao nhiêu tiền đã đo, thời gian chờ. Test `case-study.fork.test.ts` của Guard
(phần Guard) cho: không có Guard thì code bị thay sau bao lâu (Whirlpool phải cộng time lock 24 giờ của Squads), có Guard thì
lockdown chặn đề xuất. Cần ít nhất một case có guardian Falcon thật. Authority PDA của Guard được Scanner xếp `pda_program`.
