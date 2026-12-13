"""C1: xuất program để NGƯỜI dán nhãn làm tập chuẩn. Chạy sau step4.

Chọn mẫu theo mức tin cậy và nguồn nhãn (không theo lý do vào tập xử lý sâu):
  cao_mo_hinh 100 · cao từ luật (adapter, OtterSec) 50 · vua 50 · unknown 50  (đổi bằng GOLD_N_MODEL, GOLD_N_RULE,
  GOLD_N_VUA, GOLD_N_UNKNOWN).
File xuất ra KHÔNG có dự án dự đoán, xác suất hay ghi chú AI, để người dán không bị dẫn dắt.
Bỏ qua program đã có trong tập chuẩn (gold_human.csv, gold_ai.csv, gold_labels.csv) và nhãn đã xác nhận.
Kết quả: local/data/gold_template_A.csv và gold_template_B.csv (cùng nội dung, mỗi người một file, dán độc lập).
Dán xong chạy: python -m demo.gold_merge
"""
import os

import pandas as pd

from . import config
from .db import connect

PLAN = [("cao_mo_hinh", "confidence = 'cao_mo_hinh'", int(os.getenv("GOLD_N_MODEL", "100"))),
        ("cao_luat", "confidence = 'cao'", int(os.getenv("GOLD_N_RULE", "50"))),
        ("vua", "confidence = 'vua'", int(os.getenv("GOLD_N_VUA", "50"))),
        ("unknown", "confidence = 'unknown'", int(os.getenv("GOLD_N_UNKNOWN", "50")))]
COLUMNS = ["program_id", "solscan", "idl_name", "upgrade_authority", "deployer",
           "project_slug", "bang_chung_link", "loai_bang_chung", "ghi_chu"]


def used_ids():
    ids = set()
    for name in ("gold_human.csv", "gold_ai.csv", "gold_labels.csv", "confirmed_labels.csv"):
        p = config.DATA_DIR / name
        if p.exists():
            ids |= set(pd.read_csv(p, encoding="utf-8-sig", dtype=str).program_id)
    return ids


def main():
    con = connect()
    skip = used_ids()
    con.execute("create or replace temp table gold_skip (program_id varchar)")
    if skip:
        con.executemany("insert into gold_skip values (?)", [(p,) for p in skip])
    parts = []
    for group, cond, n in PLAN:
        df = con.execute(f"""
            select l.program_id, 'https://solscan.io/account/' || l.program_id as solscan, i.idl_name,
                   d.upgrade_authority, m.deployer
            from program_labels l join programs p using (program_id) join programdata d using (programdata)
            left join program_meta m using (program_id) left join program_idl i using (program_id)
            where {cond} and l.program_id not in (select program_id from gold_skip)
            order by hash(l.program_id || 'gold') limit ?""", [n]).df()
        df["nhom"] = group  # chỉ để gold_merge tính precision theo nhóm; bị bỏ khỏi file người dán
        parts.append(df)
    gold = pd.concat(parts, ignore_index=True).sample(frac=1, random_state=7)  # trộn thứ tự, không lộ nhóm
    gold[["program_id", "nhom"]].to_csv(config.DATA_DIR / "gold_groups.csv", index=False, encoding="utf-8-sig")
    for c in COLUMNS:
        if c not in gold:
            gold[c] = ""
    for who in ("A", "B"):
        gold[COLUMNS].to_csv(config.DATA_DIR / f"gold_template_{who}.csv", index=False, encoding="utf-8-sig")
    con.execute("select slug, name, category, url, github, tvl_solana from protocols order by tvl_solana desc"
                ).df().to_csv(config.DATA_DIR / "protocols_list.csv", index=False, encoding="utf-8-sig")
    print(f"đã xuất {len(gold)} program vào gold_template_A.csv và gold_template_B.csv "
          f"({', '.join(f'{g} {len(p)}' for (g, _, _), p in zip(PLAN, parts))}); bỏ qua {len(skip)} program đã dùng")
    print("loai_bang_chung: tai_lieu | verified_build | solscan_label | khac.  project_slug: slug, 'none' hoặc 'khong_ro'")


if __name__ == "__main__":
    main()
