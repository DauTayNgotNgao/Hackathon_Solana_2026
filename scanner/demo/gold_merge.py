"""C1: gộp nhãn của hai người dán (gold_A.csv, gold_B.csv) thành tập chuẩn gold_human.csv.

- Chỉ nhận dòng có link bằng chứng; 'khong_ro' coi như không có nhãn.
- Hai người giống nhau -> vào gold_human.csv. Khác nhau -> gold_conflicts.csv, người thứ ba điền cột
  quyet_dinh rồi chạy lại lệnh này.
- Ghi Cohen's kappa (độ đồng thuận) vào gold_agreement.json. step4 sẽ tự dùng gold_human.csv.
Tập 150 dòng cũ do AI dán được đổi tên thành gold_ai.csv (không trộn).
Chạy: .venv\\Scripts\\python -m demo.gold_merge
"""
import json
from collections import Counter

import pandas as pd

from . import config


def read(name):
    p = config.DATA_DIR / name
    if not p.exists():
        raise SystemExit(f"thiếu {p}: copy gold_template_A.csv / _B.csv thành gold_A.csv / gold_B.csv rồi điền")
    d = pd.read_csv(p, encoding="utf-8-sig", dtype=str).fillna("")
    d["label"] = d.project_slug.str.strip().str.lower()
    d.loc[(d.bang_chung_link.str.strip() == "") & (d.label != "none"), "label"] = "khong_ro"
    d.loc[d.label == "", "label"] = "khong_ro"
    return d.set_index("program_id")


def cohen_kappa(a, b):
    n = len(a)
    if not n:
        return None
    po = sum(x == y for x, y in zip(a, b)) / n
    ca, cb = Counter(a), Counter(b)
    pe = sum(ca[k] * cb.get(k, 0) for k in ca) / (n * n)
    return 1.0 if pe == 1 else (po - pe) / (1 - pe)


def main():
    old = config.DATA_DIR / "gold_labels.csv"
    if old.exists() and not (config.DATA_DIR / "gold_ai.csv").exists():
        old.rename(config.DATA_DIR / "gold_ai.csv")
        print("đổi tên gold_labels.csv (AI dán) thành gold_ai.csv")
    a, b = read("gold_A.csv"), read("gold_B.csv")
    both = a.index.intersection(b.index)
    la, lb = a.loc[both, "label"], b.loc[both, "label"]
    kappa = cohen_kappa(list(la), list(lb))
    agree = both[(la == lb).to_numpy() & (la != "khong_ro").to_numpy()]
    conflicts = both[(la != lb).to_numpy()]

    cf_path = config.DATA_DIR / "gold_conflicts.csv"
    decided = {}
    if cf_path.exists():
        cf = pd.read_csv(cf_path, encoding="utf-8-sig", dtype=str).fillna("")
        decided = {r.program_id: r.quyet_dinh.strip().lower() for r in cf.itertuples() if r.quyet_dinh.strip()}
    pd.DataFrame({"program_id": conflicts, "solscan": "https://solscan.io/account/" + conflicts.to_series().values,
                  "nguoi_A": la[conflicts].values, "bang_chung_A": a.loc[conflicts, "bang_chung_link"].values,
                  "nguoi_B": lb[conflicts].values, "bang_chung_B": b.loc[conflicts, "bang_chung_link"].values,
                  "quyet_dinh": [decided.get(p, "") for p in conflicts]}).to_csv(cf_path, index=False, encoding="utf-8-sig")

    rows = [(p, la[p], a.loc[p, "bang_chung_link"]) for p in agree]
    rows += [(p, d, "người thứ ba") for p, d in decided.items() if d and d != "khong_ro"]
    gold = pd.DataFrame(rows, columns=["program_id", "project_slug", "bang_chung"])
    groups = config.DATA_DIR / "gold_groups.csv"
    if groups.exists():
        gold = gold.merge(pd.read_csv(groups, encoding="utf-8-sig", dtype=str), on="program_id", how="left")
    gold.to_csv(config.DATA_DIR / "gold_human.csv", index=False, encoding="utf-8-sig")
    info = {"n_A": len(a), "n_B": len(b), "n_both": len(both), "cohen_kappa": kappa,
            "n_agree": len(agree), "n_conflicts": len(conflicts), "n_decided": len(decided), "n_gold_human": len(gold)}
    (config.DATA_DIR / "gold_agreement.json").write_text(json.dumps(info, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps(info, ensure_ascii=False, indent=2))
    print(f"còn {len(conflicts) - len(decided)} dòng khác nhau chờ người thứ ba trong gold_conflicts.csv")


if __name__ == "__main__":
    main()
