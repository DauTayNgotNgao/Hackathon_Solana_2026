"""Bước 3a: địa chỉ nào trong adapter là program thật -> nhãn hạt giống. Khoảng vài credit."""
import pandas as pd

from .db import connect
from .fetch import get_multiple
from .rpc import Helius
from .solana_layout import LOADER


def main():
    con = connect()
    rpc = Helius(con)
    addrs = [r[0] for r in con.execute("select distinct address from adapter_addresses").fetchall()]
    accs = get_multiple(rpc, addrs, data_slice={"offset": 0, "length": 0})
    info = pd.DataFrame([
        {"address": a, "exists_": acc is not None,
         "owner": acc["owner"] if acc else None,
         "executable": acc["executable"] if acc else None,
         "lamports": acc["lamports"] if acc else None}
        for a, acc in accs.items()])
    con.execute("insert or replace into address_info select * from info")
    con.execute("delete from seed_programs")
    con.execute("""
        insert or replace into seed_programs
        select a.slug, a.address, 'adapter' from adapter_addresses a
        join address_info i on i.address = a.address
        where i.executable and i.owner = ?""", [LOADER])
    n = con.execute("select count(*), count(distinct slug) from seed_programs").fetchone()
    print(f"địa chỉ kiểm tra: {len(info)}; program thật: {n[0]} (thuộc {n[1]} dự án)")
    print(f"credit đã dùng tháng này: {rpc.meter.used}")


if __name__ == "__main__":
    main()
