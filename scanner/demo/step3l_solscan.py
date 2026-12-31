"""Bước 3l: đối chiếu số dư vault đo bằng RPC (step3m) với Solscan, và lấy nhãn Solscan làm nguồn phụ.

Solscan không ghi slot, nên chỉ dùng để đối chiếu và tìm chỗ lệch; số cuối cùng vẫn là số RPC có slot.
- Với các chủ vault giữ nhiều tiền nhất của từng program case study: account/portfolio -> giá trị theo token,
  so với tổng RPC cùng (owner, token). Lệch hơn 5% và hơn 10.000 USD -> `lech`.
- account/metadata (nhãn địa chỉ) cho program và authority: nguồn phụ khi gán program -> dự án.
Ghi bảng vault_crosscheck, program_solscan_label và file local/data/vault_crosscheck.csv. 100 CU mỗi lượt.
"""
import os
from datetime import datetime

import pandas as pd

from . import config
from .cases import case_programs
from .db import connect
from .solscan import Solscan, SolscanUnavailable

MAX_OWNERS = int(os.getenv("CROSSCHECK_MAX_OWNERS", "40"))
TOL_PCT, TOL_USD = 5.0, 10_000


def compare(rpc_usd, solscan_usd):
    """-> (diff_pct, status). status: khop / lech / solscan_thieu."""
    if solscan_usd is None:
        return None, "solscan_thieu"
    base = max(rpc_usd, 1e-9)
    diff = (solscan_usd - rpc_usd) / base * 100
    status = "lech" if abs(diff) > TOL_PCT and abs(solscan_usd - rpc_usd) > TOL_USD else "khop"
    return diff, status


def main():
    con = connect()
    try:
        sc = Solscan(con)
    except SolscanUnavailable as e:
        print(f"[Solscan] {e}: bỏ qua bước đối chiếu")
        return
    now = datetime.now()
    progs = case_programs()
    rows = []
    for program in progs:
        owners = con.execute("""select owner, sum(value_usd) v from vaults where program_id = ? and owner is not null
                                group by 1 order by v desc limit ?""", [program, MAX_OWNERS]).fetchall()
        for owner, _ in owners:
            rpc = dict(con.execute("""select mint, sum(value_usd) from vaults where program_id = ? and owner = ?
                                      group by 1""", [program, owner]).fetchall())
            try:
                port = sc.portfolio(owner)
            except SolscanUnavailable as e:
                raise SystemExit(f"[Solscan] {e}")
            sol = {t["token_address"]: float(t.get("value") or 0) for t in (port.get("tokens") or [])
                   if t.get("token_address")}
            for mint, v in rpc.items():
                diff, status = compare(v, sol.get(mint))
                rows.append((program, owner, mint, v, sol.get(mint), diff, status, now))
    if rows:
        con.executemany("insert or replace into vault_crosscheck values (?, ?, ?, ?, ?, ?, ?, ?)", rows)
    labels = []
    for program in progs:
        lab = sc.account_label(program)
        if lab:
            labels.append((program, lab))
    if labels:
        con.executemany("insert or replace into program_solscan_label values (?, ?)", labels)
    df = pd.DataFrame(rows, columns=["program_id", "owner", "mint", "rpc_usd", "solscan_usd", "diff_pct", "status",
                                     "checked_at"])
    df.to_csv(config.DATA_DIR / "vault_crosscheck.csv", index=False, encoding="utf-8-sig")
    print(df.status.value_counts().to_string() if len(df) else "chưa có vault để đối chiếu (chạy step3m_vaults trước)")
    for r in df[df.status == "lech"].head(20).itertuples():
        print(f"  lệch {r.diff_pct:+.1f}%: program {r.program_id[:8]}… owner {r.owner[:8]}… mint {r.mint[:6]}… "
              f"RPC ${r.rpc_usd:,.0f} / Solscan ${r.solscan_usd:,.0f}")
    print(f"nhãn Solscan cho program: {len(labels)} / {len(progs)}; CU Solscan tháng này: {sc.used:,}")


if __name__ == "__main__":
    main()
