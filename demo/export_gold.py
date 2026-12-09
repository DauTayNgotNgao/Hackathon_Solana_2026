"""Xuất 50 program để đội kiểm tra tay làm tập chuẩn (gold set). Chạy sau step3b và step3c.

Kết quả: local/data/gold_template.csv (đội điền cột project_slug, sure, note)
và local/data/protocols_list.csv (danh sách slug hợp lệ để chọn).
"""
from . import config
from .db import connect

N_SEED, N_SHARED, N_RANDOM = 10, 25, 15


def main():
    con = connect()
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
        where x.reason = ?
        order by (i.idl_name is null), hash(x.program_id)
        limit ?"""
    parts = [con.execute(q, [r, n]).df() for r, n in
             (("seed", N_SEED), ("shares_authority", N_SHARED), ("random", N_RANDOM))]
    import pandas as pd
    gold = pd.concat(parts, ignore_index=True)
    out = config.DATA_DIR / "gold_template.csv"
    gold.to_csv(out, index=False, encoding="utf-8-sig")
    con.execute("select slug, name, category, url, github, tvl_solana from protocols order by tvl_solana desc"
                ).df().to_csv(config.DATA_DIR / "protocols_list.csv", index=False, encoding="utf-8-sig")
    print(f"đã xuất {len(gold)} program vào {out}")
    print("Điền cột project_slug (slug trong protocols_list.csv, hoặc 'none'), "
          "sure (y/n), note; lưu thành gold_labels.csv cùng thư mục.")


if __name__ == "__main__":
    main()
