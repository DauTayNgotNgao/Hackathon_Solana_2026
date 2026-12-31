"""C7: bảng ablation "AI đóng góp bao nhiêu". Chạy step4 với 4 cấu hình, không ghi đè bảng hay file của step4.

Ghi local/data/metrics_ablation.json: số nhãn mức cao, độ phủ TVL, precision trên tập chuẩn (kèm Wilson 95%).
0 credit. Chạy: .venv\\Scripts\\python -m demo.ablation
"""
import json

from . import config
from .step4_ml import ABLATIONS, main as step4

NAMES = {"luat": "Chỉ luật (adapter, OtterSec)", "luat_tailieu": "Luật + tài liệu",
         "luat_tailieu_lan": "Luật + tài liệu + lan nhãn", "day_du": "Đầy đủ, có LightGBM"}


def main():
    out = {}
    for cfg in ABLATIONS:
        m = step4(ablation=cfg, write=False)
        g = m.get("gold") or {}
        lc = m.get("label_counts", {})
        out[cfg] = {"ten": NAMES[cfg], "n_cao": lc.get("cao", 0) + lc.get("cao_mo_hinh", 0),
                    "n_cao_mo_hinh": lc.get("cao_mo_hinh", 0), "do_phu_tvl": m.get("coverage_tvl"),
                    "gold_n_high": g.get("n_high"), "gold_precision_high": g.get("precision_high"),
                    "gold_ci_high": g.get("ci_high"), "gold_recall_high": g.get("recall_high"),
                    "gold_source": m.get("gold_source")}
        print(f"{NAMES[cfg]:32} cao {out[cfg]['n_cao']:5}  phủ TVL {out[cfg]['do_phu_tvl'] or 0:.0%}  "
              f"precision {g.get('precision_high')}  recall {g.get('recall_high')}")
    (config.DATA_DIR / "metrics_ablation.json").write_text(json.dumps(out, ensure_ascii=False, indent=2), encoding="utf-8")
    print("đã ghi metrics_ablation.json (số quyền Đỏ nhờ mô hình: xem dòng cuối của step5)")


if __name__ == "__main__":
    main()
