"""Bước 3f: chữ ký MinHash bytecode của các program xử lý sâu (deploy lại / fork).

Tải ProgramData đầy đủ theo lô 10 (getMultipleAccounts, 1 credit mỗi lô), tính chữ ký, KHÔNG lưu bytecode.
Program đã có chữ ký với cùng slot upgrade thì bỏ qua. Khoảng 300 credit cho 2.700 program.
"""
import numpy as np
import pandas as pd

from .bytecode_hash import signature
from .db import connect
from .fetch import get_multiple
from .guards import check_disk
from .rpc import Helius

BATCH = 10
HEADER = 45


def main():
    check_disk()
    con = connect()
    rpc = Helius(con)
    todo = con.execute("""
        select x.program_id, p.programdata, d.last_upgrade_slot
        from deep_programs x join programs p using (program_id) join programdata d using (programdata)
        left join program_bytecode b using (program_id)
        where b.program_id is null or b.upgrade_slot <> d.last_upgrade_slot""").fetchall()
    print(f"program cần tính chữ ký: {len(todo)}")
    for i in range(0, len(todo), BATCH):
        chunk = todo[i:i + BATCH]
        accs = get_multiple(rpc, [c[1] for c in chunk], batch=BATCH)
        rows = []
        for pid, pda, slot in chunk:
            acc = accs.get(pda)
            if not acc:
                continue
            elf = acc["data"][HEADER:].rstrip(b"\x00")
            sha, sig = signature(elf)
            rows.append((pid, slot, len(elf), sha, sig.tobytes() if sig is not None else None))
        if rows:
            con.executemany("insert or replace into program_bytecode values (?, ?, ?, ?, ?)", rows)
        if (i // BATCH) % 50 == 0:
            print(f"  {i + len(chunk)}/{len(todo)}; credit {rpc.meter.used}")
    n, dup = con.execute("""select count(*), count(*) - count(distinct sha256) from program_bytecode""").fetchone()
    print(f"có chữ ký: {n}; bytecode trùng hệt chương trình khác: {dup}")
    print(f"credit đã dùng tháng này: {rpc.meter.used}")
    check_disk()


if __name__ == "__main__":
    main()
