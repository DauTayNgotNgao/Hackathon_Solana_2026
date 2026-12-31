"""Bước 3b: chọn tập program xử lý sâu, tìm ví deploy và đọc IDL Anchor.

Ví deploy: chữ ký cũ nhất trên account ProgramData (ít giao dịch), rồi đọc người trả phí.
Khoảng 2 credit mỗi program cho ví deploy, cộng 1 credit mỗi 100 program cho IDL.
"""
import json
import os
import struct
import zlib
from datetime import datetime, timezone

import pandas as pd
from solders.pubkey import Pubkey

from . import config
from .db import connect
from .fetch import get_multiple
from .guards import check_disk
from .rpc import Helius

# Mặc định bằng cỡ lần chạy lớn: chạy lại step3b không được làm tập xử lý sâu nhỏ đi
MAX_DEEP = int(os.getenv("MAX_DEEP", "8000"))
N_RANDOM = int(os.getenv("N_RANDOM", "5000"))
# Program lớn có hàng chục nghìn giao dịch trên ProgramData: dừng sau MAX_SIG_PAGES trang để giữ credit
MAX_SIG_PAGES = int(os.getenv("MAX_SIG_PAGES", "5"))


def choose_deep(con):
    con.execute("delete from deep_programs")
    con.execute("""
        insert into deep_programs
        select distinct program_id, 'seed' from seed_programs""")
    con.execute("""
        insert or ignore into deep_programs
        select p.program_id, 'shares_authority'
        from programs p join programdata d using (programdata)
        where d.upgrade_authority in (
            select d2.upgrade_authority from seed_programs s
            join programs p2 on p2.program_id = s.program_id
            join programdata d2 on d2.programdata = p2.programdata
            where d2.upgrade_authority is not null)""")
    con.execute(f"""
        insert or ignore into deep_programs
        select p.program_id, 'random'
        from programs p join programdata d using (programdata)
        where d.upgrade_authority is not null
        order by hash(p.program_id) limit {N_RANDOM}""")
    limit = config.SAMPLE_LIMIT or MAX_DEEP
    rows = con.execute(f"""
        select program_id, reason from deep_programs
        order by case reason when 'seed' then 0 when 'shares_authority' then 1 else 2 end,
                 hash(program_id)
        limit {limit}""").fetchall()
    con.execute("delete from deep_programs")
    con.executemany("insert into deep_programs values (?, ?)", rows)
    return [r[0] for r in rows]


def find_deployer(rpc, programdata):
    oldest, before, n, pages = None, None, 0, 0
    while True:
        pages += 1
        if pages > MAX_SIG_PAGES:
            return None, None, n  # quá nhiều giao dịch: để trống ví deploy
        opts = {"limit": 1000}
        if before:
            opts["before"] = before
        sigs = rpc.call("getSignaturesForAddress", [programdata, opts])
        if not sigs:
            break
        n += len(sigs)
        oldest = sigs[-1]
        before = oldest["signature"]
        if len(sigs) < 1000:
            break
    if not oldest:
        return None, None, 0
    tx = rpc.call("getTransaction", [oldest["signature"],
                                     {"encoding": "json", "maxSupportedTransactionVersion": 1}])
    payer = tx["transaction"]["message"]["accountKeys"][0] if tx else None
    t = datetime.fromtimestamp(oldest["blockTime"], tz=timezone.utc) if oldest.get("blockTime") else None
    return payer, t, n


def idl_address(program_id: str) -> str:
    pid = Pubkey.from_string(program_id)
    base, _ = Pubkey.find_program_address([], pid)
    return str(Pubkey.create_with_seed(base, "anchor:idl", pid))


def parse_idl(data: bytes):
    # 8 byte discriminator + 32 byte authority + u32 độ dài + JSON nén zlib
    if len(data) < 44:
        return None
    size = struct.unpack_from("<I", data, 40)[0]
    idl = json.loads(zlib.decompress(data[44:44 + size]))
    name = (idl.get("metadata") or {}).get("name") or idl.get("name")
    ins = [i.get("name", "") for i in idl.get("instructions", [])]
    return name, ins


def main():
    check_disk()
    con = connect()
    rpc = Helius(con)
    deep = choose_deep(con)
    reasons = con.execute("select reason, count(*) from deep_programs group by 1 order by 1").fetchall()
    print(f"tập xử lý sâu: {len(deep)} program {dict(reasons)}")
    print(f"credit ước tính: khoảng {2 * len(deep) + len(deep) // 100 + 1}; đã dùng tháng này: {rpc.meter.used}")

    done = {r[0] for r in con.execute("select program_id from program_meta where error is null").fetchall()}
    pd_of = dict(con.execute("select program_id, programdata from programs").fetchall())
    errors = 0
    for i, pid in enumerate(deep, 1):
        if pid in done:
            continue
        try:
            payer, t, n = find_deployer(rpc, pd_of[pid])
            con.execute("insert or replace into program_meta values (?, ?, ?, ?, null)", [pid, payer, t, n])
        except Exception as e:  # ghi lỗi rồi đi tiếp
            errors += 1
            con.execute("insert or replace into program_meta values (?, null, null, null, ?)", [pid, str(e)[:200]])
            if i >= 20 and errors / i > 0.5:
                raise SystemExit(f"Hơn nửa số lần tìm ví deploy bị lỗi, dừng lại. Lỗi gần nhất: {e}")
        if i % 200 == 0:
            print(f"  ví deploy: {i}/{len(deep)}; lỗi {errors}; credit {rpc.meter.used}")

    idl_addr = {pid: idl_address(pid) for pid in deep}
    accs = get_multiple(rpc, list(idl_addr.values()))
    rows = []
    for pid, addr in idl_addr.items():
        acc = accs.get(addr)
        if not acc:
            continue
        try:
            parsed = parse_idl(acc["data"])
        except Exception:
            parsed = None
        if parsed:
            name, ins = parsed
            rows.append((pid, name, ",".join(ins), len(ins)))
    df = pd.DataFrame(rows, columns=["program_id", "idl_name", "instructions", "n_instructions"])
    con.execute("insert or replace into program_idl select * from df")
    ok = con.execute("select count(*) from program_meta where deployer is not null").fetchone()[0]
    print(f"có ví deploy: {ok}; lỗi: {errors}; có IDL: {len(df)}")
    print(f"credit đã dùng tháng này: {rpc.meter.used}")
    check_disk()


if __name__ == "__main__":
    main()
