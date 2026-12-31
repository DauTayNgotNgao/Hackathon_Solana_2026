"""Kiểm chứng tự động cho case study (Raydium, Orca). Không cần người dán nhãn: mỗi kết luận phải tra lại được.

| Kiểm tra | Cách làm | Đạt khi |
| Authority | Đọc ProgramData qua Helius và một RPC thứ hai (mặc định RPC công khai của Solana) | Hai nguồn khớp nhau. Lệch với snapshot thì ghi lại bản mới vào DuckDB và báo chạy lại step5 |
| Số tiền | Tổng v_direct các program / TVL DefiLlama của dự án | 80–110%: measured; dưới 80%: partial; trên 110%: lỗi cần xem lại |
| Program thuộc dự án | Đếm nguồn độc lập: adapter DefiLlama, OtterSec verified build, tài liệu chính thức, security.txt, nhãn Solscan | Từ 2 nguồn. Một nguồn chỉ là dự đoán |
| Lỗi cũ không quay lại | Đọc risk_scores.csv của step5 | Không quyền nào chỉ có cận trên (upper_bound) mà xếp Đỏ; program không giữ vault không nhận TVL dự án |
| Tác động là thật | Test fork của Guard (web/console/test/case-study.fork.test.ts), do phần Guard chạy | Ghi "ngoài Scanner" |

Ghi local/data/validation.json và validation.csv. Credit: 2 lượt / program (Helius + RPC thứ hai).
"""
import base64
import json
import os
from datetime import datetime

import httpx
import pandas as pd
from solders.pubkey import Pubkey

from . import config
from .cases import CASES
from .db import connect
from .rpc import Helius
from .solana_layout import LOADER
from .security_txt import domain

SECOND_RPC = os.getenv("SECOND_RPC_URL", "https://api.mainnet-beta.solana.com")
LO, HI = 0.8, 1.1


def programdata_of(program):
    return str(Pubkey.find_program_address([bytes(Pubkey.from_string(program))], Pubkey.from_string(LOADER))[0])


def decode_authority(raw: bytes):
    """ProgramData từ offset 0: tag u32, slot u64, Option tag u8, pubkey. -> (observed, authority | None)."""
    if len(raw) < 13:
        return False, None
    if raw[12] == 0:
        return True, None
    return True, str(Pubkey.from_bytes(raw[13:45]))


def read_second(pd_addr, client):
    r = client.post(SECOND_RPC, json={"jsonrpc": "2.0", "id": 1, "method": "getAccountInfo", "params": [
        pd_addr, {"encoding": "base64", "dataSlice": {"offset": 0, "length": 45}}]})
    r.raise_for_status()
    v = r.json().get("result", {}).get("value")
    return decode_authority(base64.b64decode(v["data"][0])) if v else (False, None)


def coverage_status(total, tvl):
    if not tvl:
        return None, "khong_co_tvl"
    cov = total / tvl
    return cov, ("measured" if LO <= cov <= HI else "partial" if cov < LO else "loi_tren_110")


def attribution_sources(con, program, slugs, url):
    src = set()
    for s, source in con.execute("select slug, source from seed_programs where program_id = ?", [program]).fetchall():
        if s in slugs:
            src.add({"adapter": "adapter_defillama", "osec_verify": "ottersec_verified"}.get(source, source))
    try:
        sec = con.execute("select project_url, matched_slug from program_security where program_id = ?",
                          [program]).fetchone()
    except Exception:
        sec = None
    if sec and (sec[1] in slugs or (sec[0] and domain(sec[0]) == domain(url))):
        src.add("security_txt")
    try:
        lab = con.execute("select label from program_solscan_label where program_id = ?", [program]).fetchone()
    except Exception:
        lab = None
    return sorted(src), (lab[0] if lab else None)


def main():
    con = connect()
    rpc = Helius(con)
    client = httpx.Client(timeout=30)
    now = datetime.now()
    checks, refreshed = [], 0
    scores = config.DATA_DIR / "risk_scores.csv"
    rs = pd.read_csv(scores, encoding="utf-8-sig") if scores.exists() else None
    for key, case in CASES.items():
        name, slugs = case["name"], case["slugs"]
        url = (con.execute("select url from protocols where slug = ?", [slugs[0]]).fetchone() or [None])[0]
        for program, cfg in case["programs"].items():
            pd_addr = (con.execute("select programdata from programs where program_id = ?", [program]).fetchone()
                       or [programdata_of(program)])[0]
            acc = rpc.call("getAccountInfo", [pd_addr, {"encoding": "base64",
                                                        "dataSlice": {"offset": 0, "length": 45}}])["value"]
            raw = base64.b64decode(acc["data"][0]) if acc else b""
            a1 = decode_authority(raw)
            slot = int.from_bytes(raw[4:12], "little") if len(raw) >= 12 else None
            try:
                a2 = read_second(pd_addr, client)
            except (httpx.HTTPError, KeyError, ValueError) as e:
                a2 = None
                print(f"  RPC thứ hai lỗi ({e}); chỉ có một nguồn")
            old = con.execute("select upgrade_authority from programdata where programdata = ?", [pd_addr]).fetchone()
            ok = a2 is not None and a1 == a2
            note = f"Helius {a1[1]}; RPC thứ hai {a2[1] if a2 else '–'}"
            if a1[0] and (old is None or old[0] != a1[1]):
                con.execute("insert or replace into programs values (?, ?, now())", [program, pd_addr])
                con.execute("""insert or replace into programdata (programdata, last_upgrade_slot, upgrade_authority,
                               fetched_at) values (?, ?, ?, now())""", [pd_addr, slot, a1[1]])
                refreshed += 1
                note += f"; snapshot cũ ghi {old[0] if old else 'chưa có'} -> đã cập nhật"
            checks.append((name, program, cfg["name"], "authority", "dat" if ok else "khong_dat", note))

            srcs, label = attribution_sources(con, program, slugs, url)
            n = len(srcs) + (1 if label else 0)
            checks.append((name, program, cfg["name"], "thuoc_du_an", "dat" if n >= 2 else "du_doan",
                           ", ".join(srcs + ([f"Solscan: {label}"] if label else [])) or "không có nguồn"))

            if rs is not None:
                row = rs[(rs.target == program) & (rs.authority_type == "upgrade")]
                if len(row):
                    r = row.iloc[0]
                    bad = r.tier == "Đỏ" and r.v_status not in ("measured", "partial")
                    checks.append((name, program, cfg["name"], "khong_do_do_khi_chi_co_tvl",
                                   "khong_dat" if bad else "dat", f"v_status {r.v_status}, hạng {r.tier}"))

        total = con.execute("select coalesce(sum(value_usd), 0) from vaults where case_key = ?", [key]).fetchone()[0]
        tvl = con.execute("select sum(tvl_solana) from protocols where slug in (select unnest(?))", [slugs]).fetchone()[0]
        cov, status = coverage_status(total, tvl)
        checks.append((name, None, None, "so_tien", status,
                       f"đo ${total:,.0f} / TVL ${tvl or 0:,.0f}" + (f" = {cov:.0%}" if cov is not None else "")))
        mism = con.execute("""select count(*) filter (where status = 'lech'), count(*) from vault_crosscheck
                              where program_id in (select unnest(?))""", [list(case["programs"])]).fetchone()
        if mism[1]:
            checks.append((name, None, None, "doi_chieu_solscan", "dat" if mism[0] == 0 else "co_cho_lech",
                           f"{mism[0]} / {mism[1]} cặp (owner, token) lệch > 5%"))
        checks.append((name, None, None, "guard_fork", "ngoai_scanner",
                       "web/console/test/case-study.fork.test.ts (phần Guard chạy)"))

    df = pd.DataFrame(checks, columns=["case", "program_id", "program", "check", "result", "detail"])
    df.to_csv(config.DATA_DIR / "validation.csv", index=False, encoding="utf-8-sig")
    (config.DATA_DIR / "validation.json").write_text(json.dumps(
        {"checked_at": now.isoformat(timespec="seconds"), "checks": df.to_dict("records")},
        ensure_ascii=False, indent=1, default=str), encoding="utf-8")
    for r in df.itertuples():
        print(f"[{r.result:>14}] {r.case} {r.program or ''} {r.check}: {r.detail}")
    if refreshed:
        print(f"Đã cập nhật authority của {refreshed} program từ chain: chạy lại step5_report.")
    print(f"credit Helius tháng này: {rpc.meter.used}")


if __name__ == "__main__":
    main()
