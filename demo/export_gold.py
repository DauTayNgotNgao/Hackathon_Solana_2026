"""Xuất thêm program để kiểm tra tay làm tập chuẩn. Chạy sau step3b và step3c.

Bỏ qua program đã có trong gold_labels.csv, nên chạy nhiều lần để mở rộng tập chuẩn.
Kết quả: local/data/gold_template.csv. Điền xong thì nối thêm vào gold_labels.csv.
Kích thước chỉnh bằng biến môi trường GOLD_N_SEED, GOLD_N_SHARED, GOLD_N_RANDOM.
"""
import os

import pandas as pd

from . import config
from .db import connect

N_SEED = int(os.getenv("GOLD_N_SEED", "40"))
N_SHARED = int(os.getenv("GOLD_N_SHARED", "40"))
N_RANDOM = int(os.getenv("GOLD_N_RANDOM", "20"))


def main():
    con = connect()
    done_path = config.DATA_DIR / "gold_labels.csv"
    done = set(pd.read_csv(done_path, encoding="utf-8-sig").program_id) if done_path.exists() else set()
    con.execute("create or replace temp table gold_done (program_id varchar)")
    if done:
        con.executemany("insert into gold_done values (?)", [(p,) for p in done])
    q = """
        select x.program_id, x.reason, d.upgrade_authority, k.key_type, m.deployer,
               i.idl_name, substr(i.instructions, 1, 200) as instructions,
               'https://solscan.io/account/' || x.program_id as solscan_url,
               '' as project_slug, '' as sure, '' as note
        from deep_programs x
        join programs p using (program_id) join programdata d using (programdata)
        left join keys k on k.pubkey = d.upgrade_authority
        left join program_meta m using (program_id)
        left join program_idl i using (program_id)
        where x.reason = ? and x.program_id not in (select program_id from gold_done)
        order by (i.idl_name is null), hash(x.program_id)
        limit ?"""
    parts = [con.execute(q, [r, n]).df() for r, n in
             (("seed", N_SEED), ("shares_authority", N_SHARED), ("random", N_RANDOM))]
    gold = pd.concat(parts, ignore_index=True)
    out = config.DATA_DIR / "gold_template.csv"
    gold.to_csv(out, index=False, encoding="utf-8-sig")
    con.execute("select slug, name, category, url, github, tvl_solana from protocols order by tvl_solana desc"
                ).df().to_csv(config.DATA_DIR / "protocols_list.csv", index=False, encoding="utf-8-sig")
    print(f"đã xuất {len(gold)} program mới vào {out} (bỏ qua {len(done)} program đã có nhãn)")


if __name__ == "__main__":
    main()
