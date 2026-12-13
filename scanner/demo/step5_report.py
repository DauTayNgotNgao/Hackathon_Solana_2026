"""Bước 5: chấm điểm Risk = V · k_power · k_pq · k_active, xếp hạng theo KHOÁ, xuất báo cáo HTML.

- V là cận trên của giá trị bị lộ: TVL dự án cho quyền upgrade và quyền stake pool; vốn hoá cho quyền trên mint.
- Không cộng chồng: một khoá tính mỗi dự án một lần, một mint một lần; TVL và vốn hoá token là hai chỉ số
  riêng, không bao giờ cộng vào nhau. Stablecoin của bên phát hành ngoài chuỗi tách riêng.
- Cấu trúc khoá: PDA được lần ngược tới program sinh ra nó rồi tới upgrade authority (tối đa 3 tầng);
  Squads v4 có config_authority thì lấy cấu trúc yếu hơn; time lock và thời gian chờ DAO đọc từ chain.
Ghi local/data/report.html, risk_scores.csv (từng quyền), key_scores.csv (từng khoá), cập nhật stats.json.
"""
import html
import json
import subprocess
from datetime import datetime

import pandas as pd

from . import config
from .credits import used_this_month
from .db import connect
from .guards import folder_size_gb

# Mức quyền (giả định của đội, chỉnh được)
K_POWER = {"upgrade": 1.0, "upgrade_program_chung": 1.0, "mint": 1.0, "permanent_delegate": 1.0,
           "freeze": 0.5, "stake_pool_manager": 0.5, "stake_pool_staker": 0.1}
DAY = 86_400
SINGLE, MS1 = "Khoá đơn", "Multisig 1 chữ ký (như khoá đơn)"
MS, MS_SHORT, MS_TL = "Multisig, không time lock", "Multisig, time lock dưới 24 giờ", "Multisig, time lock từ 24 giờ"
DAO_SHORT, DAO_LONG, DAO_NA = "DAO, chờ dưới 24 giờ", "DAO, chờ từ 24 giờ", "DAO, chưa đọc được thời gian chờ"
PDA_UNKNOWN, PDA_IMMUTABLE, PDA_INACTIVE = ("PDA chưa tìm được program", "PDA của program bất biến",
                                            "PDA chưa từng hoạt động")
# Program tự nâng cấp chính nó qua PDA của nó (Wormhole guardian, CCIP MCMS...): ai ký thay do logic trong
# program quyết định, chưa đọc được -> xếp bảo thủ như khoá đơn
PDA_SELF = "PDA tự quản (logic program, chưa đọc người ký)"
# Số nhỏ = yếu hơn. Khi phải chọn giữa hai cấu trúc (vd. multisig và config_authority của nó), lấy số nhỏ hơn.
STRUCT_ORDER = {SINGLE: 0, MS1: 0, PDA_UNKNOWN: 0, PDA_SELF: 0, MS: 1, MS_SHORT: 1, DAO_SHORT: 1, DAO_NA: 1,
                MS_TL: 2, DAO_LONG: 2, PDA_IMMUTABLE: 3, PDA_INACTIVE: 4}
TIER_ORDER = {"Đỏ": 0, "Vàng": 1, "Thấp": 2, "Chưa xác định": 3}
GOV_MAIN = "GovER5Lthms3bLBqWub97yVrMmEogzX7xNjdXpPPCVZw"
# B4: dòng cần tra tay trước khi dùng (không đưa vào chỉ số hệ sinh thái)
NEED_VERIFY = {"2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo":
               "cần xác minh: mint gán cho jupiter-lend, quyền nằm ở ví thường; vốn hoá có thể trùng TVL"}


def tier(risk, struct):
    if struct == PDA_INACTIVE:
        return "Chưa xác định"  # chưa từng ký nên không suy ra được ai điều khiển
    if struct == PDA_IMMUTABLE:
        return "Thấp"  # chỉ dùng được theo logic cố định của program, không có khoá để phá
    big, mid = risk >= 1_000_000, risk >= 10_000
    if struct in (MS_TL, DAO_LONG):
        return "Vàng" if big else "Thấp"
    return "Đỏ" if big else "Vàng" if mid else "Thấp"


def hours(s):
    return f"{s / 3600:g} giờ" if s else "0"


def ms_structure(threshold, time_lock_s):
    if (threshold or 0) <= 1:
        return MS1
    tl = time_lock_s or 0
    return MS if tl == 0 else MS_SHORT if tl < DAY else MS_TL


def make_resolver(con):
    """Khoá -> {structure, detail, chain}."""
    from solders.pubkey import Pubkey

    def q(sql):
        try:
            return con.execute(sql).fetchall()
        except Exception:
            return []
    kt = {r[0]: r[1:] for r in q("select pubkey, key_type, owner_program, multisig, threshold, n_members, "
                                  "time_lock_s from keys")}
    ca = dict(q("select multisig, config_authority from squads_multisig where config_authority is not null"))
    ctrl = {r[0]: r[1:] for r in q("select pda, controller, method from pda_controllers")}
    dao = {r[0]: r[1:] for r in q("select pda, voting_s, hold_up_s, cool_off_s from dao_config")}
    other_ms = {r[0]: r[1:] for r in q("select pda, threshold, n_members, time_lock_s from multisig_other")}
    gov = {r[0] for r in q("select program_id from gov_programs")} | {GOV_MAIN}
    auth = dict(q("select p.program_id, d.upgrade_authority from programs p join programdata d using (programdata)"))
    label = dict(q("""select l.program_id, coalesce(pr.name, l.project) from program_labels l
                      left join protocols pr on pr.slug = l.project where l.confidence in ('cao', 'cao_mo_hinh')"""))
    idl = dict(q("select program_id, idl_name from program_idl where idl_name is not null"))
    memo = {}

    def name(pid):
        return label.get(pid) or idl.get(pid) or f"{pid[:6]}…"

    def dao_info(key):
        d = dao.get(key)
        if not d:
            return DAO_NA, "DAO, chưa đọc được cấu hình"
        wait = (d[0] or 0) + (d[1] or 0)
        return (DAO_LONG if wait >= DAY else DAO_SHORT), (f"DAO chờ {hours(wait)} (biểu quyết {hours(d[0])}, "
                                                           f"hold-up {hours(d[1])})")

    def resolve(key, depth=0, seen=()):
        if key in memo:
            return memo[key]
        if key in seen:  # vòng: program có upgrade authority là PDA của chính nó
            return {"structure": PDA_SELF, "detail": "program tự nâng cấp qua PDA của nó", "chain": ""}
        t, owner, msig, th, n, tl = kt.get(key, (None,) * 6)
        if t is None:
            try:
                t = "wallet" if Pubkey.from_string(key).is_on_curve() else "pda_unknown"
            except ValueError:
                t = "pda_unknown"
        r = None
        if t == "wallet":
            r = {"structure": SINGLE, "detail": "ví thường", "chain": ""}
        elif t == "squads_v3":
            r = {"structure": ms_structure(th, 0), "detail": f"Squads v3 {th:g}/{n:g}" if th else "Squads v3",
                 "chain": ""}
        elif t == "squads_v4":
            s_ = ms_structure(th, tl)
            det = f"Squads v4 {th:g}/{n:g}, time lock {hours(tl)}" if th else "Squads v4"
            c_ = ca.get(msig)
            if c_ and depth < 3:  # A3: có người điều khiển config -> lấy cấu trúc yếu hơn
                rc = resolve(c_, depth + 1)
                det += f"; config_authority {c_[:6]}… ({rc['structure']})"
                if STRUCT_ORDER[rc["structure"]] < STRUCT_ORDER[s_]:
                    s_ = rc["structure"]
            r = {"structure": s_, "detail": det, "chain": ""}
        elif t == "spl_governance" or key in dao:
            s_, det = dao_info(key)
            r = {"structure": s_, "detail": det, "chain": ""}
        elif key in other_ms:
            th_, n_, tl_ = other_ms[key]
            r = {"structure": ms_structure(th_, tl_), "detail": f"Goki {th_}/{n_}, chờ tối thiểu {hours(tl_)}",
                 "chain": "PDA của Goki Smart Wallet"}
        else:
            c, method = ctrl.get(key, (None, None))
            if not c:
                s_ = PDA_INACTIVE if method == "chua_hoat_dong" else PDA_UNKNOWN
                r = {"structure": s_, "detail": "", "chain": ""}
            elif c in gov:
                s_, det = dao_info(key)
                r = {"structure": s_, "detail": det, "chain": f"PDA của governance {c[:6]}…"}
            elif not auth.get(c) or depth >= 3:
                r = {"structure": PDA_IMMUTABLE, "detail": "phụ thuộc logic program",
                     "chain": f"PDA của {name(c)}"}
            elif auth[c] == key or auth[c] in seen:
                r = {"structure": PDA_SELF, "detail": "program tự nâng cấp qua PDA của nó",
                     "chain": f"PDA của {name(c)} (tự quản)"}
            else:
                up = resolve(auth[c], depth + 1, seen + (key,))
                r = {"structure": up["structure"], "detail": up["detail"],
                     "chain": f"PDA của {name(c)} ← upgrade authority {auth[c][:6]}…"
                              + (f" ← {up['chain']}" if up["chain"] else "")}
        if not seen:
            memo[key] = r
        return r
    return resolve


def usd(x):
    if x is None or pd.isna(x):
        return "–"
    for unit, d in (("tỷ", 1e9), ("tr", 1e6), ("k", 1e3)):
        if abs(x) >= d:
            return f"${x / d:,.1f} {unit}"
    return f"${x:,.0f}"


def git_commit():
    try:
        return subprocess.run(["git", "rev-parse", "--short", "HEAD"], capture_output=True, text=True,
                              cwd=config.ROOT, timeout=10).stdout.strip() or None
    except Exception:
        return None


def main():
    con = connect()
    auths = con.execute("""
        select 'upgrade' as authority_type, l.program_id as target, l.project, l.confidence, l.source,
               d.upgrade_authority as key, pr.tvl_solana as v, null::double as price
        from program_labels l
        join programs p using (program_id) join programdata d using (programdata)
        join protocols pr on pr.slug = l.project
        where d.upgrade_authority is not null and l.confidence in ('cao', 'cao_mo_hinh')
        union all
        select 'mint', m.mint, coalesce(m.slug, sp.slug), 'cao', coalesce(m.listed_by, ''), m.mint_authority,
               m.mcap_usd, m.price_usd from mints m left join (select distinct pool_mint, slug from stake_pools) sp
               on sp.pool_mint = m.mint where m.mint_authority is not null
        union all
        select 'freeze', m.mint, coalesce(m.slug, sp.slug), 'cao', coalesce(m.listed_by, ''), m.freeze_authority,
               m.mcap_usd, m.price_usd from mints m left join (select distinct pool_mint, slug from stake_pools) sp
               on sp.pool_mint = m.mint where m.freeze_authority is not null
        union all
        select 'permanent_delegate', m.mint, coalesce(m.slug, sp.slug), 'cao', coalesce(m.listed_by, ''),
               m.permanent_delegate, m.mcap_usd, m.price_usd from mints m
               left join (select distinct pool_mint, slug from stake_pools) sp on sp.pool_mint = m.mint
               where m.permanent_delegate is not null
        union all
        select 'stake_pool_manager', pool, coalesce(slug, 'pool ' || substr(pool_mint, 1, 6)), 'cao', 'pool',
               manager, value_usd, null from stake_pools
        union all
        select 'stake_pool_staker', pool, coalesce(slug, 'pool ' || substr(pool_mint, 1, 6)), 'cao', 'pool',
               staker, value_usd, null from stake_pools
        union all
        -- upgrade authority của program stake pool dùng chung: kiểm soát mọi pool trong program
        select 'upgrade_program_chung', s.pool, coalesce(s.slug, 'pool ' || substr(s.pool_mint, 1, 6)), 'cao', 'pool',
               d.upgrade_authority, s.value_usd, null
        from stake_pools s join programs p on p.program_id = s.program join programdata d using (programdata)
        where d.upgrade_authority is not null""").df()
    names = dict(con.execute("select slug, name from protocols").fetchall())
    a = auths.copy()

    resolve = make_resolver(con)
    res = {k: resolve(k) for k in a.key.dropna().unique()}
    for col in ("structure", "detail", "chain"):
        a[col] = a.key.map(lambda k, c=col: res[k][c])

    # Loại giá trị: tvl (upgrade, stake pool), token, stablecoin. Với mint, project chỉ có khi là token của
    # chính dự án (step3d); token dự án chỉ giữ thì project trống, cột source ghi dự án đã liệt kê nó.
    is_mint = a.authority_type.isin(["mint", "freeze", "permanent_delegate"])
    stable = is_mint & a.price.between(0.97, 1.03)
    a["bucket"] = "tvl"
    a.loc[is_mint, "bucket"] = "token"
    a.loc[stable, "bucket"] = "stablecoin"
    a["listed_by"] = a.source.where(is_mint & (a.source != ""))
    a.loc[is_mint, "source"] = "mint"
    a["note"] = a.target.map(NEED_VERIFY).fillna("")
    a["k_pq"], a["k_active"] = 1, 1
    a["k_power"] = a.authority_type.map(K_POWER).fillna(1.0)
    a["risk"] = a.v.fillna(0) * a.k_power * a.k_pq * a.k_active
    a["tier"] = [tier(r, s) for r, s in zip(a.risk, a.structure)]
    a["s_rank"] = a.structure.map(STRUCT_ORDER)
    use = a[a.note == ""]  # dòng cần xác minh không vào chỉ số

    # --- Chỉ số hệ sinh thái (B2): mỗi dự án một lần, cấu trúc và V lấy từ CÙNG quyền có Risk cao nhất ---
    t_ = use[(use.bucket == "tvl") & use.project.notna()].sort_values(["risk", "s_rank"], ascending=[False, True])
    proj = t_.groupby("project").first()
    eco = proj.groupby("structure").v.sum()
    total = eco.sum()
    m_ = use[use.bucket != "tvl"].sort_values(["risk", "s_rank"], ascending=[False, True]).groupby("target").first()
    eco_tok = m_[m_.bucket == "token"].groupby("structure").v.sum()
    eco_stable = m_[m_.bucket == "stablecoin"].groupby("structure").v.sum()
    total_tok, total_stable = eco_tok.sum(), eco_stable.sum()

    # --- Bảng xếp hạng theo KHOÁ (B1): mỗi dự án một lần, mỗi mint một lần ---
    def key_row(g):
        tv = g[(g.bucket == "tvl") & g.project.notna()].sort_values("risk", ascending=False).drop_duplicates("project")
        tk = g[g.bucket != "tvl"].sort_values("risk", ascending=False).drop_duplicates("target")
        r_tvl, r_tok = tv.risk.sum(), tk.risk.sum()
        projs = list(tv.project) + [f"token {t[:6]}…" for t in tk.target]
        return pd.Series({
            "structure": g.structure.iloc[0], "detail": g.detail.iloc[0], "chain": g.chain.iloc[0],
            "n_quyen": len(g), "n_program": g[g.authority_type == "upgrade"].target.nunique(),
            "n_du_an": tv.project.nunique(), "du_an": ", ".join(names.get(p, p) for p in projs[:4])
                                                    + (f" +{len(projs) - 4}" if len(projs) > 4 else ""),
            "v_tvl": tv.v.sum(), "v_token": tk[tk.bucket == "token"].v.sum(),
            "v_stable": tk[tk.bucket == "stablecoin"].v.sum(),
            "risk_tvl": r_tvl, "risk_token": r_tok, "risk_sort": max(r_tvl, r_tok),
            "note": "; ".join(sorted(set(g.note) - {""})),
        })
    ks = use.groupby("key").apply(key_row, include_groups=False).reset_index()
    ks["tier"] = [tier(r, s) for r, s in zip(ks.risk_sort, ks.structure)]
    ks = ks.sort_values("risk_sort", ascending=False)

    # --- Độ phủ (B3): chỉ bằng luật, và luật + mô hình ---
    tvl_all = con.execute("select sum(tvl_solana) from protocols").fetchone()[0] or 0
    n_proj = con.execute("select count(*) from protocols").fetchone()[0]

    def cov(conf_sql):
        return con.execute(f"""select coalesce(sum(tvl_solana), 0) from protocols where slug in (
            select project from program_labels where {conf_sql}
            union select slug from stake_pools where slug is not null)""").fetchone()[0]
    tvl_rule = cov("confidence = 'cao'")
    tvl_model = cov("confidence in ('cao', 'cao_mo_hinh')")

    # --- Thông tin ảnh chụp (B5) ---
    meta = dict(con.execute("select k, v from run_meta").fetchall())
    for k_ in ("programdata_slot", "programdata_time", "defillama_time"):
        meta.setdefault(k_, "chưa ghi (chạy lại step1, step2)")
    sol_price = con.execute("select max(value_usd / sol) from stake_pools where sol > 0").fetchone()[0]
    since = meta.get("defillama_time")
    try:
        run_credits = con.execute("select coalesce(sum(credits), 0) from credit_log where ts >= ?::timestamp",
                                  [since]).fetchone()[0]
    except Exception:
        run_credits = None
    snap = {"programdata_slot": meta.get("programdata_slot"), "programdata_time": meta.get("programdata_time"),
            "defillama_time": since, "sol_price": sol_price, "git_commit": git_commit(),
            "credits_this_run": run_credits, "credits_month": used_this_month(con),
            "report_time": datetime.now().isoformat(timespec="seconds")}

    m = json.loads((config.DATA_DIR / "metrics.json").read_text(encoding="utf-8"))
    pd_stats = con.execute("select count(*), count(upgrade_authority) from programs p join programdata d using (programdata)"
                           ).fetchone()
    struct_counts = (a.drop_duplicates("key").structure.value_counts())
    model_red = int(((a.confidence == "cao_mo_hinh") & (a.tier == "Đỏ")).sum())

    def cell(c, v):
        if c in ("v_tvl", "v_token", "v_stable", "risk_sort", "v", "risk"):
            return usd(v) if v else "–"
        if c == "tier":
            return f'<span class="t t{TIER_ORDER.get(v, 2)}">{v}</span>'
        if c in ("key", "target"):
            return f'<a href="https://solscan.io/account/{v}">{str(v)[:6]}…{str(v)[-4:]}</a>'
        if c == "project":
            return html.escape(names.get(v, v) if isinstance(v, str) else "–")
        return html.escape("" if v is None or (isinstance(v, float) and pd.isna(v)) else str(v))

    def table(df, cols, heads):
        th = "".join(f"<th>{h}</th>" for h in heads)
        trs = "".join("<tr>" + "".join(f"<td>{cell(c, r[c])}</td>" for c in cols) + "</tr>" for _, r in df.iterrows())
        return f"<table><thead><tr>{th}</tr></thead><tbody>{trs}</tbody></table>"

    # Bảng quyền: gộp cùng dự án + khoá + loại quyền thành một dòng (V là của dự án, không nhân theo số program)
    det = (a.assign(project=a.project.fillna("token " + a.target.str[:6] + "…"))
           .groupby(["project", "key", "authority_type"], as_index=False)
           .agg(target=("target", "first"), n=("target", "nunique"), structure=("structure", "first"),
                v=("v", "max"), risk=("risk", "max"), note=("note", "first")))
    det["tier"] = [tier(r, s) for r, s in zip(det.risk, det.structure)]
    det = det.sort_values("risk", ascending=False)

    order = sorted(set(eco.index) | set(eco_tok.index) | set(eco_stable.index), key=lambda s: STRUCT_ORDER[s])
    eco_rows = "".join(f"<tr><td>{s}</td><td>{usd(eco.get(s))}</td><td>{(eco.get(s, 0) / total if total else 0):.0%}</td>"
                       f"<td>{usd(eco_tok.get(s))}</td><td>{usd(eco_stable.get(s))}</td></tr>" for s in order)
    gold = m.get("gold")
    gold_html = (f"<p>Tập chuẩn: {gold['n']} program. Top-1 đúng: {gold['accuracy_top1']:.0%}. "
                 f"Precision nhãn cao: {format(gold['precision_high'], '.0%') if gold.get('precision_high') is not None else '–'} "
                 f"trên {gold['n_high']} program.</p>") if gold else "<p><b>Chưa có tập chuẩn.</b></p>"
    imp = "".join(f"<tr><td>{k}</td><td>{v}</td></tr>" for k, v in sorted(m["importance"].items(), key=lambda x: -x[1]))
    pct = (eco.get(SINGLE, 0) + eco.get(MS1, 0) + eco.get(PDA_UNKNOWN, 0)) / total if total else 0

    page = f"""<!doctype html><html lang="vi"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>Quantum Exposure demo</title>
<style>
body{{font-family:system-ui,Segoe UI,sans-serif;max-width:1200px;margin:24px auto;padding:0 16px;color:#1d1d1b}}
h1{{font-size:24px}} h2{{font-size:18px;margin-top:32px}}
table{{border-collapse:collapse;width:100%;font-size:13px}} th,td{{border-bottom:1px solid #e5e3dc;padding:6px 8px;text-align:left;vertical-align:top}}
th{{background:#f5f4ef}} .kpi{{display:flex;gap:16px;flex-wrap:wrap}} .kpi div{{background:#f5f4ef;padding:12px 16px;border-radius:8px}}
.kpi b{{display:block;font-size:22px}} .t{{padding:2px 8px;border-radius:10px;font-weight:600;white-space:nowrap}}
.t0{{background:#fbebeb;color:#a32020}} .t1{{background:#f9eeda;color:#8a5a00}} .t2{{background:#e5f4e4;color:#2c6b2a}}
.t3{{background:#eeeeee;color:#555}} .note{{color:#6b6a63;font-size:13px}}
</style></head><body>
<h1>Quantum Exposure</h1>
<p class="note">Ảnh chụp: slot {snap['programdata_slot']} ({snap['programdata_time']}), DefiLlama lúc {snap['defillama_time']},
giá SOL ${(sol_price or 0):,.2f}, commit {snap['git_commit']}, {snap['credits_this_run'] if snap['credits_this_run'] is not None else '–'} credit cho lần chạy.
Phạm vi: {n_proj} dự án Solana trên DefiLlama, {m['n_deep_programs']} program xử lý sâu. V là cận trên. k_pq = 1 cho mọi quyền.</p>
<div class="kpi">
<div><b>{pd_stats[0]:,}</b>program upgradeable đang sống</div>
<div><b>{pd_stats[1]:,}</b>còn upgrade authority</div>
<div><b>{usd(total)}</b>TVL nằm sau khoá nắm quyền<br><span class="note">mỗi dự án một lần</span></div>
<div><b>{pct:.0%}</b>của số TVL đó nằm sau một khoá đơn</div>
<div><b>{usd(total_tok)}</b>vốn hoá token nằm sau khoá<br><span class="note">mỗi mint một lần, không cộng vào TVL</span></div>
<div><b>{usd(total_stable)}</b>stablecoin (bên phát hành)<br><span class="note">tách riêng</span></div>
</div>
<h2>Độ phủ TVL ({n_proj} dự án, {usd(tvl_all)})</h2>
<p>Chỉ bằng luật (adapter, OtterSec, người xác nhận, stake pool): <b>{tvl_rule / tvl_all if tvl_all else 0:.0%}</b> ({usd(tvl_rule)}).
Luật + mô hình: <b>{tvl_model / tvl_all if tvl_all else 0:.0%}</b> ({usd(tvl_model)}). Phần chênh là đóng góp của mô hình.</p>
<p class="note">Độ phủ = dự án có ít nhất một program được gán nhãn mức cao, hoặc có pool đã ghép.</p>
<h2>Giá trị theo cấu trúc khoá</h2>
<p class="note">Với mỗi dự án (mỗi mint), lấy quyền có Risk cao nhất; cấu trúc và V lấy từ chính quyền đó.
PDA được lần ngược tới program sinh ra nó rồi tới upgrade authority của program.</p>
<table><thead><tr><th>Cấu trúc khoá</th><th>TVL</th><th>Tỷ lệ TVL</th><th>Vốn hoá token</th><th>Stablecoin</th></tr></thead><tbody>{eco_rows}</tbody></table>
<p class="note">Số khoá theo cấu trúc: {", ".join(f"{k} {v}" for k, v in struct_counts.items())}.</p>
<h2>50 khoá có Risk cao nhất</h2>
<p class="note">Mỗi khoá một dòng; một dự án chỉ tính một lần dù khoá nắm nhiều program của dự án. Risk TVL và Risk token không cộng vào nhau.</p>
{table(ks.head(50), ["tier", "key", "structure", "detail", "chain", "n_quyen", "n_program", "du_an", "v_tvl", "v_token", "v_stable", "note"],
       ["Hạng", "Khoá", "Cấu trúc", "Chi tiết", "Đứng sau PDA", "Số quyền", "Số program", "Dự án", "TVL", "Vốn hoá token", "Stablecoin", "Ghi chú"])}
<h2>Chi tiết quyền (gộp theo dự án, khoá, loại quyền)</h2>
{table(det.head(60), ["tier", "project", "authority_type", "n", "target", "key", "structure", "v", "risk", "note"],
       ["Hạng", "Dự án / token", "Loại quyền", "Số program / pool", "Ví dụ", "Khoá", "Cấu trúc", "V", "Risk", "Ghi chú"])}
<p class="note">Risk = V · k_power · k_pq · k_active. k_power (giả định): {", ".join(f"{k} {v}" for k, v in K_POWER.items())}.
Quyền Đỏ có được nhờ nhãn của mô hình: {model_red}.</p>
<h2>Gán nhãn dự án</h2>
<p>{m['n_seed_programs']} program có nhãn hạt giống ({m['n_seed_projects']} dự án). Ứng viên chứa đúng dự án: {m['candidate_recall']:.0%}.</p>
<p class="note">Số nhãn theo mức: {", ".join(f"{k} {v}" for k, v in m["label_counts"].items())}.</p>
{gold_html}
<table><thead><tr><th>Feature</th><th>Độ quan trọng</th></tr></thead><tbody>{imp}</tbody></table>
<h2>Chi phí</h2>
<p>Credit Helius tháng này: {snap['credits_month']:,} / {config.MONTHLY_CREDIT_LIMIT:,}. Thư mục local: {folder_size_gb(config.LOCAL_DIR):.2f} GB.</p>
</body></html>"""
    out = config.DATA_DIR / "report.html"
    out.write_text(page, encoding="utf-8")
    a.drop(columns=["s_rank"]).to_csv(config.DATA_DIR / "risk_scores.csv", index=False, encoding="utf-8-sig")
    ks.to_csv(config.DATA_DIR / "key_scores.csv", index=False, encoding="utf-8-sig")
    sp = config.DATA_DIR / "stats.json"
    st = json.loads(sp.read_text(encoding="utf-8")) if sp.exists() else {}
    st["snapshot"] = snap
    st["scores"] = {"tvl_behind_keys": total, "token_behind_keys": total_tok, "stablecoin_behind_keys": total_stable,
                    "coverage_rule": tvl_rule, "coverage_rule_model": tvl_model, "tvl_all": tvl_all,
                    "eco_tvl_by_structure": eco.to_dict(), "eco_token_by_structure": eco_tok.to_dict(),
                    "n_keys": int(len(ks)), "key_tiers": ks.tier.value_counts().to_dict(),
                    "authority_tiers": a.tier.value_counts().to_dict(), "n_authorities": int(len(a)),
                    "keys_by_structure": struct_counts.to_dict(), "model_red": model_red}
    sp.write_text(json.dumps(st, ensure_ascii=False, indent=1, default=str), encoding="utf-8")
    print(f"đã ghi {out}, key_scores.csv, risk_scores.csv")
    print(f"độ phủ TVL: luật {tvl_rule / tvl_all:.0%}, luật + mô hình {tvl_model / tvl_all:.0%} (tổng {tvl_all / 1e9:.2f} tỷ)")
    print(f"TVL sau khoá: {total / 1e9:.2f} tỷ; vốn hoá token: {total_tok / 1e9:.2f} tỷ; stablecoin: {total_stable / 1e9:.2f} tỷ")
    print("TVL theo cấu trúc: " + "; ".join(f"{k} {v / 1e9:.2f} tỷ" for k, v in eco.sort_values(ascending=False).items()))
    print("khoá theo cấu trúc: " + "; ".join(f"{k} {v}" for k, v in struct_counts.items()))
    print(f"khoá được chấm: {len(ks)}; " + ", ".join(f"{k} {v}" for k, v in ks.tier.value_counts().items()))
    print(f"quyền: {len(a)}; " + ", ".join(f"{k} {v}" for k, v in a.tier.value_counts().items())
          + f"; quyền Đỏ nhờ mô hình: {model_red}")


if __name__ == "__main__":
    main()
