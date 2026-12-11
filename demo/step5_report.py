"""Bước 5: chấm điểm Risk = V · k_pq · k_active và xuất báo cáo HTML (local/data/report.html).

V là cận trên của giá trị bị lộ: TVL dự án cho upgrade authority, vốn hoá token cho quyền trên mint.
Demo chưa có khoá nào được bảo vệ post-quantum, nên k_pq = 1 cho mọi quyền.
"""
import html
import json
from datetime import datetime

import pandas as pd

from . import config
from .credits import used_this_month
from .db import connect
from .guards import folder_size_gb

# Mức quyền (giả định của đội, chỉnh được): quyền gián tiếp không lấy được toàn bộ V ngay
K_POWER = {"upgrade": 1.0, "upgrade_program_chung": 1.0, "mint": 1.0, "permanent_delegate": 1.0,
           "freeze": 0.5, "stake_pool_manager": 0.5, "stake_pool_staker": 0.1}
TIER_ORDER = {"Đỏ": 0, "Vàng": 1, "Thấp": 2}
STRUCT_ORDER = {"Khoá đơn hoặc PDA chưa giải mã": 0, "Multisig, không time lock": 1, "Multisig + time lock ≥ 24h": 2,
                "DAO (SPL Governance)": 2}


def structure(row):
    if row.key_type == "spl_governance":
        return "DAO (SPL Governance)"
    if row.key_type == "squads_v3":
        return "Multisig, không time lock"
    if row.key_type == "squads_v4":
        return "Multisig + time lock ≥ 24h" if (row.time_lock_s or 0) >= 86400 else "Multisig, không time lock"
    return "Khoá đơn hoặc PDA chưa giải mã"


def tier(risk, struct):
    big = risk >= 1_000_000
    mid = risk >= 10_000
    if struct in ("Multisig + time lock ≥ 24h", "DAO (SPL Governance)"):  # DAO: biểu quyết nhiều ngày ~ time lock
        return "Vàng" if big else "Thấp"
    return "Đỏ" if big else "Vàng" if mid else "Thấp"


def usd(x):
    if pd.isna(x):
        return "–"
    for unit, d in (("tỷ", 1e9), ("tr", 1e6), ("k", 1e3)):
        if abs(x) >= d:
            return f"${x / d:,.1f} {unit}"
    return f"${x:,.0f}"


def main():
    con = connect()
    auths = con.execute("""
        select 'upgrade' as authority_type, l.program_id as target, l.project, l.confidence,
               d.upgrade_authority as key, pr.tvl_solana as v
        from program_labels l
        join programs p using (program_id) join programdata d using (programdata)
        join protocols pr on pr.slug = l.project
        where d.upgrade_authority is not null and l.confidence in ('cao', 'cao_mo_hinh')
        union all
        select 'mint', mint, slug, 'cao', mint_authority, mcap_usd from mints where mint_authority is not null
        union all
        select 'freeze', mint, slug, 'cao', freeze_authority, mcap_usd from mints where freeze_authority is not null
        union all
        select 'permanent_delegate', mint, slug, 'cao', permanent_delegate, mcap_usd
        from mints where permanent_delegate is not null
        union all
        select 'stake_pool_manager', pool, coalesce(slug, 'pool ' || substr(pool_mint, 1, 6)), 'cao', manager, value_usd
        from stake_pools
        union all
        select 'stake_pool_staker', pool, coalesce(slug, 'pool ' || substr(pool_mint, 1, 6)), 'cao', staker, value_usd
        from stake_pools
        union all
        -- upgrade authority của program stake pool dùng chung: kiểm soát mọi pool trong program
        select 'upgrade_program_chung', s.pool, coalesce(s.slug, 'pool ' || substr(s.pool_mint, 1, 6)), 'cao',
               d.upgrade_authority, s.value_usd
        from stake_pools s join programs p on p.program_id = s.program join programdata d using (programdata)
        where d.upgrade_authority is not null""").df()
    keys = con.execute("select * from keys").df()
    a = auths.merge(keys, left_on="key", right_on="pubkey", how="left")
    a["key_type"] = a.key_type.fillna("pda_unknown")
    a["structure"] = a.apply(structure, axis=1)
    a["k_pq"], a["k_active"] = 1, 1
    a["k_power"] = a.authority_type.map(K_POWER).fillna(1.0)
    a["risk"] = a.v.fillna(0) * a.k_power * a.k_pq * a.k_active
    a["tier"] = [tier(r, s) for r, s in zip(a.risk, a.structure)]
    a = a.sort_values(["risk", "structure"], key=lambda c: c.map(STRUCT_ORDER) if c.name == "structure" else -c)

    # chỉ số hệ sinh thái: mỗi dự án tính một lần, V = max(TVL, vốn hoá), theo quyền nguy hiểm nhất
    names = dict(con.execute("select slug, name from protocols").fetchall())
    proj = a[a.project.notna()].copy()
    proj["s_rank"] = proj.structure.map(STRUCT_ORDER)
    worst = proj.sort_values("s_rank").groupby("project").first()
    pv = proj.groupby("project").v.max()
    worst["v_proj"] = pv
    eco = worst.groupby("structure").v_proj.sum()
    total = eco.sum()

    # Bảng hiển thị: gộp các dòng 'upgrade_program_chung' thành một dòng cho mỗi program stake pool
    shared = con.execute("""
        select 'upgrade_program_chung' as authority_type, s.program as target, any_value(s.program_name) as project,
               'cao' as confidence, any_value(d.upgrade_authority) as key, sum(s.value_usd) as v, count(*) as n_pools
        from stake_pools s join programs p on p.program_id = s.program join programdata d using (programdata)
        where d.upgrade_authority is not null group by s.program""").df()
    if len(shared):
        shared = shared.merge(keys, left_on="key", right_on="pubkey", how="left")
        shared["key_type"] = shared.key_type.fillna("pda_unknown")
        shared["structure"] = shared.apply(structure, axis=1)
        shared["k_power"] = 1.0
        shared["risk"] = shared.v
        shared["tier"] = [tier(r, s_) for r, s_ in zip(shared.risk, shared.structure)]
        shared["project"] = shared.project + " (" + shared.n_pools.astype(str) + " pool)"
    disp = pd.concat([a[a.authority_type != "upgrade_program_chung"], shared], ignore_index=True)
    disp = disp.sort_values("risk", ascending=False)

    fp = (a.groupby("key").agg(n_authorities=("target", "count"), n_projects=("project", "nunique"),
                               key_type=("key_type", "first"), v_max=("v", "max"))
          .sort_values(["n_projects", "n_authorities"], ascending=False).head(15))

    m = json.loads((config.DATA_DIR / "metrics.json").read_text(encoding="utf-8"))
    # Tiêu chí demo: phần TVL của 100 dự án đã gắn được nhãn "cao" cho ít nhất một upgrade authority
    tvl_all = con.execute("select sum(tvl_solana) from protocols").fetchone()[0] or 0
    n_proj = con.execute("select count(*) from protocols").fetchone()[0]
    tvl_cov = con.execute("""select coalesce(sum(tvl_solana), 0) from protocols where slug in (
        select project from program_labels where confidence = 'cao'
        union select slug from stake_pools where slug is not null)""").fetchone()[0]
    cov = tvl_cov / tvl_all if tvl_all else 0
    # Nhãn "vua" không thêm dự án mới mà thêm program/khoá upgrade chưa được chấm
    vua_add = con.execute("""
        with hi as (select distinct d.upgrade_authority k from program_labels l join programs p using (program_id)
                    join programdata d using (programdata) where l.confidence in ('cao', 'cao_mo_hinh'))
        select count(*), count(distinct d.upgrade_authority) filter (where d.upgrade_authority not in (select k from hi)),
               count(distinct l.project)
        from program_labels l join programs p using (program_id) join programdata d using (programdata)
        where l.confidence = 'vua' and d.upgrade_authority is not null""").fetchone()
    pd_stats = con.execute("""select count(*), count(upgrade_authority) from programs p
                              join programdata d using (programdata)""").fetchone()
    kt = con.execute("select key_type, count(*) from keys group by 1 order by 2 desc").fetchall()

    def table(df, cols, heads):
        th = "".join(f"<th>{h}</th>" for h in heads)
        trs = []
        for _, r in df.iterrows():
            tds = []
            for c in cols:
                v = r[c]
                if c in ("v", "risk", "v_max"):
                    v = usd(v)
                elif c == "tier":
                    v = f'<span class="t t{TIER_ORDER.get(v, 2)}">{v}</span>'
                elif c in ("key", "target"):
                    v = f'<a href="https://solscan.io/account/{v}">{str(v)[:6]}…{str(v)[-4:]}</a>'
                elif c == "project":
                    v = html.escape(names.get(v, v) or "–")
                else:
                    v = html.escape("–" if pd.isna(v) else str(v))
                tds.append(f"<td>{v}</td>")
            trs.append("<tr>" + "".join(tds) + "</tr>")
        return f"<table><thead><tr>{th}</tr></thead><tbody>{''.join(trs)}</tbody></table>"

    eco_rows = "".join(f"<tr><td>{s}</td><td>{usd(v)}</td><td>{v / total:.0%}</td></tr>"
                       for s, v in eco.sort_values(ascending=False).items()) if total else ""
    gold = m.get("gold")
    gold_html = (f"<p>Tập chuẩn kiểm tra tay: {gold['n']} program. Độ chính xác top-1: {gold['accuracy_top1']:.0%}. "
                 f"Precision nhãn cao: {gold['precision_high'] if gold['precision_high'] is None else format(gold['precision_high'], '.0%')} "
                 f"trên {gold['n_high']} program.</p>") if gold else \
        "<p><b>Chưa có tập chuẩn.</b> Điền local/data/gold_labels.csv rồi chạy lại step4 và step5.</p>"
    imp = "".join(f"<tr><td>{k}</td><td>{v}</td></tr>"
                  for k, v in sorted(m["importance"].items(), key=lambda x: -x[1]))

    page = f"""<!doctype html><html lang="vi"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>Quantum Exposure demo</title>
<style>
body{{font-family:system-ui,Segoe UI,sans-serif;max-width:1100px;margin:24px auto;padding:0 16px;color:#1d1d1b}}
h1{{font-size:24px}} h2{{font-size:18px;margin-top:32px}}
table{{border-collapse:collapse;width:100%;font-size:13px}} th,td{{border-bottom:1px solid #e5e3dc;padding:6px 8px;text-align:left}}
th{{background:#f5f4ef}} .kpi{{display:flex;gap:16px;flex-wrap:wrap}} .kpi div{{background:#f5f4ef;padding:12px 16px;border-radius:8px}}
.kpi b{{display:block;font-size:22px}} .t{{padding:2px 8px;border-radius:10px;font-weight:600}}
.t0{{background:#fbebeb;color:#a32020}} .t1{{background:#f9eeda;color:#8a5a00}} .t2{{background:#e5f4e4;color:#2c6b2a}}
.note{{color:#6b6a63;font-size:13px}}
</style></head><body>
<h1>Quantum Exposure: demo một lần</h1>
<p class="note">Tạo lúc {datetime.now():%d/%m/%Y %H:%M}. Phạm vi: {n_proj} dự án Solana có TVL cao nhất trên DefiLlama,
{m['n_deep_programs']} program được xử lý sâu. V là cận trên của giá trị bị lộ. Chưa có khoá nào có đường ký post-quantum, nên k_pq = 1.</p>
<div class="kpi">
<div><b>{pd_stats[0]:,}</b>program upgradeable đang sống</div>
<div><b>{pd_stats[1]:,}</b>vẫn còn upgrade authority</div>
<div><b>{usd(total)}</b>giá trị gắn được với khoá nắm quyền</div>
<div><b>{cov:.0%}</b>TVL của {n_proj} dự án có nhãn "cao" ({usd(tvl_cov)} / {usd(tvl_all)})</div>
<div><b>{(eco.get('Khoá đơn hoặc PDA chưa giải mã', 0) / total if total else 0):.0%}</b>nằm sau khoá đơn hoặc PDA chưa giải mã</div>
</div>
<h2>Giá trị theo cấu trúc khoá (mỗi dự án tính một lần, theo quyền nguy hiểm nhất)</h2>
<table><thead><tr><th>Cấu trúc khoá</th><th>Giá trị</th><th>Tỷ lệ</th></tr></thead><tbody>{eco_rows}</tbody></table>
<p class="note">Phân loại {sum(c for _, c in kt):,} khoá nắm quyền: {", ".join(f"{k} {c:,}" for k, c in kt)}.</p>
<h2>50 quyền có Risk cao nhất</h2>
{table(disp.head(50), ["tier", "project", "authority_type", "target", "key", "structure", "v", "risk"],
       ["Hạng", "Dự án", "Loại quyền", "Program / mint / pool", "Khoá", "Cấu trúc khoá", "V (cận trên)", "Risk"])}
<p class="note">Risk = V · k_power · k_pq · k_active. k_power (giả định): {", ".join(f"{k} {v}" for k, v in K_POWER.items())}.</p>
<h2>Một khoá, nhiều cửa</h2>
{table(fp.reset_index(), ["key", "key_type", "n_authorities", "n_projects", "v_max"],
       ["Khoá", "Loại", "Số quyền", "Số dự án", "V lớn nhất"])}
<h2>Gán nhãn dự án</h2>
<p>{m['n_seed_programs']} program có nhãn hạt giống từ adapter ({m['n_seed_projects']} dự án), {m['n_conflict']} program bị nhiều adapter cùng liệt kê.
Ứng viên chứa đúng dự án: {m['candidate_recall']:.0%}. AUC out-of-fold: {m['auc_oof'] if m['auc_oof'] is None else format(m['auc_oof'], '.2f')}.</p>
<table><thead><tr><th>Cách gán</th><th>Top-1 đúng trên nhãn hạt giống (ẩn nhãn chính nó)</th></tr></thead><tbody>
<tr><td>Chỉ luật (chung authority / ví deploy)</td><td>{m['top1_rule_only']:.0%}</td></tr>
<tr><td>Chỉ đồ thị (lan nhãn)</td><td>{m['top1_graph_only']:.0%}</td></tr>
<tr><td>Đầy đủ (LightGBM + hiệu chỉnh)</td><td>{m['top1_model']:.0%}</td></tr></tbody></table>
<p class="note">Số nhãn theo mức: {", ".join(f"{k} {v}" for k, v in m["label_counts"].items())}.</p>
{gold_html}
<table><thead><tr><th>Feature</th><th>Độ quan trọng (LightGBM)</th></tr></thead><tbody>{imp}</tbody></table>
<h2>Chi phí</h2>
<p>Credit Helius tháng này: {used_this_month(con):,} / {config.MONTHLY_CREDIT_LIMIT:,}. Dung lượng thư mục local: {folder_size_gb(config.LOCAL_DIR):.2f} GB.</p>
</body></html>"""
    out = config.DATA_DIR / "report.html"
    out.write_text(page, encoding="utf-8")
    a.to_csv(config.DATA_DIR / "risk_scores.csv", index=False, encoding="utf-8-sig")
    print(f"đã ghi {out}")
    for _, r in shared.iterrows():
        print(f"program stake pool dùng chung: {r.project}: khoá {r.key[:6]}… loại {r.key_type}, chủ {r.owner_program}"
              f" (ngưỡng {r.threshold}, time lock {r.time_lock_s}s), V = {r.v / 1e9:.2f} tỷ USD, hạng {r.tier}")
    print(f"TVL có nhãn cao: {cov:.0%} ({tvl_cov / 1e9:.2f} / {tvl_all / 1e9:.2f} tỷ USD)")
    print(f"nhãn 'vua' chờ xác nhận: {vua_add[0]} program của {vua_add[2]} dự án, "
          f"{vua_add[1]} khoá upgrade chưa được chấm (xem local/data/review_vua.csv)")
    print(f"quyền được chấm: {len(a)}; Đỏ {(a.tier == 'Đỏ').sum()}, Vàng {(a.tier == 'Vàng').sum()}, Thấp {(a.tier == 'Thấp').sum()}")


if __name__ == "__main__":
    main()
