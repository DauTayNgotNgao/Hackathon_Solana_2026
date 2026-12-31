"""Bước 1: quét header toàn bộ program upgradeable (một lần), lưu program -> ProgramData -> authority.

Chạy: .venv\\Scripts\\python -m demo.step1_programdata
"""
from datetime import datetime

import pandas as pd

from . import config
from .db import connect
from .guards import check_disk
from .rpc import Helius
from .solana_layout import (
    LOADER, PROGRAM_SIZE, TAG_PROGRAMDATA,
    decode_program_slice, decode_programdata_slice, tag_filter,
)

PAGE = 1000


def scan(rpc, filters, data_slice):
    key, n = None, 0
    while True:
        cfg = {"encoding": "base64", "filters": filters, "dataSlice": data_slice, "limit": PAGE}
        if key:
            cfg["paginationKey"] = key
        res = rpc.call("getProgramAccountsV2", [LOADER, cfg])
        accounts = res.get("accounts", []) if isinstance(res, dict) else res
        for a in accounts:
            yield a["pubkey"], a["account"]["data"][0]
            n += 1
            if config.SAMPLE_LIMIT and n >= config.SAMPLE_LIMIT:
                return
        key = res.get("paginationKey") if isinstance(res, dict) else None
        if not key or not accounts:
            return


def main():
    check_disk()
    con = connect()
    rpc = Helius(con)
    # B5: ghi slot và thời điểm quét để lần chạy sau truy được vì sao số khác
    slot = rpc.call("getSlot", [{"commitment": "finalized"}])
    con.executemany("insert or replace into run_meta values (?, ?)",
                    [("programdata_slot", str(slot)), ("programdata_time", datetime.now().isoformat(timespec="seconds"))])

    rows = [(pid, decode_program_slice(d))
            for pid, d in scan(rpc, [{"dataSize": PROGRAM_SIZE}], {"offset": 4, "length": 32})]
    df = pd.DataFrame(rows, columns=["program_id", "programdata"])
    con.execute("insert or replace into programs select program_id, programdata, now() from df")
    print(f"program: {len(df)}")

    rows = []
    for pd_addr, d in scan(rpc, [tag_filter(TAG_PROGRAMDATA)], {"offset": 4, "length": 41}):
        slot, auth = decode_programdata_slice(d)
        rows.append((pd_addr, slot, auth))
    df2 = pd.DataFrame(rows, columns=["programdata", "last_upgrade_slot", "upgrade_authority"])
    con.execute("insert or replace into programdata "
                "select programdata, last_upgrade_slot, upgrade_authority, now() from df2")
    print(f"programdata: {len(df2)}")

    joined = con.execute("select count(*) from programs p join programdata d using (programdata)").fetchone()[0]
    immutable = con.execute("select count(*) from programdata where upgrade_authority is null").fetchone()[0]
    print(f"khớp program-programdata: {joined}; đã immutable: {immutable}")
    print(f"credit đã dùng tháng này: {rpc.meter.used}")
    check_disk()


if __name__ == "__main__":
    main()
