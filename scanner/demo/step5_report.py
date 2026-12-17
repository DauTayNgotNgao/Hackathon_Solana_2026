"""Bước 5: chấm điểm Risk = V · k_power · k_pq · k_active, xếp hạng theo KHOÁ, xuất báo cáo HTML.

- V là cận trên của giá trị bị lộ: TVL dự án cho quyền upgrade và quyền stake pool; vốn hoá cho quyền trên mint.
- V thiếu thì Risk để trống. Khoá có dữ liệu thiếu vẫn ghi riêng tổng phần đã biết và số phần thiếu.
- Không cộng chồng: một khoá tính mỗi dự án một lần, một mint một lần; TVL và vốn hoá token là hai chỉ số
  riêng, không bao giờ cộng vào nhau. Stablecoin của bên phát hành ngoài chuỗi tách riêng.
- Cấu trúc khoá: PDA được lần ngược tới program sinh ra nó rồi tới upgrade authority (tối đa 3 tầng);
  Squads v4 có config_authority thì lấy cấu trúc yếu hơn; time lock và thời gian chờ DAO đọc từ chain.
Ghi local/data/report.html, risk_scores.csv (từng quyền), key_scores.csv (từng khoá), cập nhật stats.json.
"""
import html
import json
import subprocess
import time
from datetime import datetime
from pathlib import Path
from tempfile import NamedTemporaryFile

import pandas as pd

from . import config
from .credits import used_this_month
from .db import connect
from .guards import folder_size_gb
from .query_risk import SNAPSHOT_FILE, SNAPSHOT_VERSION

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
PDA_UNVERIFIED = "PDA chưa xác minh được controller"
# Số nhỏ = yếu hơn. Khi phải chọn giữa hai cấu trúc (vd. multisig và config_authority của nó), lấy số nhỏ hơn.
STRUCT_ORDER = {SINGLE: 0, MS1: 0, PDA_UNKNOWN: 0, PDA_SELF: 0, PDA_UNVERIFIED: 0, MS: 1, MS_SHORT: 1, DAO_SHORT: 1, DAO_NA: 1,
                MS_TL: 2, DAO_LONG: 2, PDA_IMMUTABLE: 3, PDA_INACTIVE: 4}
TIER_ORDER = {"Đỏ": 0, "Vàng": 1, "Thấp": 2, "Chưa xác định": 3}
MISSING_LABELS = {
    "missing_value": "Thiếu giá trị (V)",
    "missing_controller_programdata": "Thiếu ProgramData của controller",
    "controller_depth_limit": "Đã tới giới hạn lần quyền của controller",
    "missing_active_controller": "Chưa có hoạt động để xác định controller",
}
GOV_MAIN = "GovER5Lthms3bLBqWub97yVrMmEogzX7xNjdXpPPCVZw"
# B4: dòng cần tra tay trước khi dùng (không đưa vào chỉ số hệ sinh thái)
NEED_VERIFY = {"2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo":
               "cần xác minh: mint gán cho jupiter-lend, quyền nằm ở ví thường; vốn hoá có thể trùng TVL"}


def tier(risk, struct):
    if pd.isna(risk) or struct in (PDA_INACTIVE, PDA_UNVERIFIED):
        return "Chưa xác định"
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
            return DAO_NA, "DAO, chưa đọc được cấu hình", None
        wait = (d[0] or 0) + (d[1] or 0)
        detail = f"DAO chờ {hours(wait)} (biểu quyết {hours(d[0])}, hold-up {hours(d[1])})"
        return (DAO_LONG if wait >= DAY else DAO_SHORT), detail, wait if None not in d else None

    def resolve(key, depth=0, seen=()):
        cache_key = (key, depth, seen)
        if cache_key in memo:
            return memo[cache_key]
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
                 "chain": "", "m": th, "n": n, "time_lock_seconds": 0}
        elif t == "squads_v4":
            s_ = ms_structure(th, tl)
            det = f"Squads v4 {th:g}/{n:g}, time lock {hours(tl)}" if th else "Squads v4"
            r = {"structure": s_, "m": th, "n": n, "time_lock_seconds": tl}
            c_ = ca.get(msig)
            if c_ and depth < 3:  # A3: có người điều khiển config -> lấy cấu trúc yếu hơn
                rc = resolve(c_, depth + 1, seen + (key,))
                det += f"; config_authority {c_[:6]}… ({rc['structure']})"
                if STRUCT_ORDER[rc["structure"]] < STRUCT_ORDER[s_]:
                    r = dict(rc)
            r.update(detail=det, chain="")
        elif t == "spl_governance" or key in dao:
            s_, det, wait = dao_info(key)
            r = {"structure": s_, "detail": det, "chain": "", "time_lock_seconds": wait}
        elif key in other_ms:
            th_, n_, tl_ = other_ms[key]
            r = {"structure": ms_structure(th_, tl_), "detail": f"Goki {th_}/{n_}, chờ tối thiểu {hours(tl_)}",
                 "chain": "PDA của Goki Smart Wallet", "m": th_, "n": n_, "time_lock_seconds": tl_}
        else:
            c, method = ctrl.get(key, (None, None))
            if not c:
                s_ = PDA_INACTIVE if method == "chua_hoat_dong" else PDA_UNKNOWN
                r = {"structure": s_, "detail": "", "chain": ""}
                if s_ == PDA_INACTIVE:
                    r["missing_reason"] = "missing_active_controller"
            elif c in gov:
                s_, det, wait = dao_info(key)
                r = {"structure": s_, "detail": det, "chain": f"PDA của governance {c[:6]}…",
                     "time_lock_seconds": wait}
            elif c not in auth:
                r = {"structure": PDA_UNVERIFIED, "detail": "chưa đọc được ProgramData của controller",
                     "chain": f"PDA của {name(c)}", "missing_reason": "missing_controller_programdata"}
            elif auth[c] is None:
                r = {"structure": PDA_IMMUTABLE, "detail": "ProgramData xác nhận không còn upgrade authority",
                     "chain": f"PDA của {name(c)}"}
            elif auth[c] == key or auth[c] in seen:
                r = {"structure": PDA_SELF, "detail": "program tự nâng cấp qua PDA của nó",
                     "chain": f"PDA của {name(c)} (tự quản)"}
            elif depth >= 3:
                r = {"structure": PDA_UNVERIFIED, "detail": "đã tới giới hạn lần quyền của controller",
                     "chain": f"PDA của {name(c)}", "missing_reason": "controller_depth_limit"}
            else:
                up = resolve(auth[c], depth + 1, seen + (key,))
                r = {**up,
                     "chain": f"PDA của {name(c)} ← upgrade authority {auth[c][:6]}…"
                              + (f" ← {up['chain']}" if up["chain"] else "")}
        memo[cache_key] = r
        return r
    return resolve


def usd(x):
    if x is None or pd.isna(x):
        return "–"
    for unit, d in (("tỷ", 1e9), ("tr", 1e6), ("k", 1e3)):
        if abs(x) >= d:
            return f"${x / d:,.1f} {unit}"
    return f"${x:,.0f}"


def merge_reasons(values):
    return ";".join(sorted({reason for value in values for reason in value.split(";") if reason}))


def count_reasons(values):
    reasons = values[values.ne("")].str.split(";").explode()
    return reasons.value_counts().to_dict()


def sum_known(values):
    return values.sum(min_count=int(not values.empty))


def share(value, total):
    return f"{value / total:.0%}" if pd.notna(value) and pd.notna(total) and total > 0 else "–"


def git_commit():
    try:
        return subprocess.run(["git", "rev-parse", "--short", "HEAD"], capture_output=True, text=True,
                              cwd=config.ROOT, timeout=10).stdout.strip() or None
    except Exception:
        return None


def program_risk_snapshot(con, authorities, snapshot):
    """Ghi nhận hàng đã chấm và bằng chứng ProgramData trong cùng lượt đọc."""
    scored = {row["target"]: row for row in authorities.loc[authorities.authority_type == "upgrade"].to_dict("records")}
    inventory = con.execute("""
        select p.program_id, p.programdata, d.programdata is not null, d.upgrade_authority,
               d.last_upgrade_slot, d.fetched_at
        from programs p left join programdata d using (programdata)
    """).fetchall()
    programs = {}
    for program_id, programdata, observed, key, last_slot, fetched_at in inventory:
        evidence = {
            "source": snapshot["source"] or ("programdata" if observed else "programs"),
            "programdata": programdata,
            "programdata_observed": observed,
            "last_upgrade_slot": last_slot,
            "programdata_fetched_at": fetched_at.isoformat() if fetched_at is not None else None,
        }
        result = {"authority_type": "upgrade", "key": key, "evidence": evidence}
        row = scored.get(program_id)
        if row is not None:
            for field in ("structure", "m", "n", "time_lock_seconds", "v", "k_power", "k_pq", "k_active", "risk", "tier"):
                value = row[field]
                result[field] = None if pd.isna(value) else value
            reasons = [reason for reason in row["missing_reasons"].split(";") if reason]
            if row["note"]:
                reasons.append("needs_verification")
            result.update(
                assessment_status="insufficient_data" if reasons else "assessed",
                missing_reasons=reasons,
                pq_status=row["pq_status"],
            )
            evidence.update(source=row["source"] or evidence["source"], project=row["project"],
                            confidence=row["confidence"], detail=row["detail"] or None,
                            controller_chain=row["chain"] or None, note=row["note"] or None)
        elif observed and key is None:
            result.update(assessment_status="revoked", structure="Program bất biến", k_active=0)
        else:
            reason = "missing_upgrade_assessment" if observed else "missing_programdata"
            result.update(assessment_status="insufficient_data", missing_reasons=[reason])
        programs[program_id] = result
    return {"version": SNAPSHOT_VERSION, "snapshot": snapshot, "programs": programs}


def _generation(path):
    try:
        info = path.stat()
    except FileNotFoundError:
        return None
    return info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns


def publish_snapshot(target, snapshot):
    """Một writer. Không ghi đè bản khác đã xuất hiện trong lúc chờ."""
    previous = _generation(target)
    with NamedTemporaryFile(mode="w", encoding="utf-8", dir=target.parent, delete_on_close=False) as output:
        json.dump(snapshot, output, ensure_ascii=False, allow_nan=False, separators=(",", ":"))
        output.close()
        source = Path(output.name)
        for attempt in range(4):
            if attempt and _generation(target) != previous:
                raise RuntimeError("Snapshot đích đã thay đổi, dừng công bố bản đang chờ.")
            try:
                source.replace(target)
                return
            except OSError as exc:
                # Windows cũng có thể trả 5 khi quyền bị từ chối lâu dài.
                code = getattr(exc, "winerror", None)
                retryable = code in (32, 33) or (code == 5 and previous is not None)
                if not retryable or attempt == 3:
                    state = "chưa có bản trước" if previous is None else "đã có bản trước"
                    exc.add_note(f"Không công bố được {target.name} ({state}).")
                    raise
                time.sleep(0.05 * (2 ** attempt))


def main():
    con = connect()
    con.begin()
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
    for col in ("m", "n", "time_lock_seconds"):
        a[col] = pd.array([res[k].get(col) for k in a.key], dtype="Int64")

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
    a["pq_status"] = "unverified"  # k_pq=1 là mặc định, chưa có chứng thực PQ.
    a["k_power"] = a.authority_type.map(K_POWER).fillna(1.0)
    a["risk"] = a.v * a.k_power * a.k_pq * a.k_active
    a["missing_reasons"] = pd.array([
        merge_reasons(("missing_value" if missing_v else "", res[key].get("missing_reason", "")))
        for key, missing_v in zip(a.key, a.v.isna())
    ], dtype="string")
    a["has_missing"] = a.missing_reasons.ne("")
    a["tier"] = [tier(r, s) for r, s in zip(a.risk, a.structure)]
    a["s_rank"] = a.structure.map(STRUCT_ORDER)
    use = a[a.note == ""]  # dòng cần xác minh không vào chỉ số

    # --- Chỉ số hệ sinh thái (B2): mỗi dự án một lần, cấu trúc và V lấy từ CÙNG quyền có Risk cao nhất ---
    ranked = use.sort_values(["risk", "s_rank"], ascending=[False, True])
    proj = ranked[(ranked.bucket == "tvl") & ranked.project.notna()].drop_duplicates("project")
    mints = ranked[ranked.bucket != "tvl"].drop_duplicates("target")
    ecosystem = {"tvl": proj, "token": mints[mints.bucket == "token"], "stablecoin": mints[mints.bucket == "stablecoin"]}
    eco_groups = {bucket: rows.groupby("structure").v for bucket, rows in ecosystem.items()}
    known_by_structure = {bucket: values.sum(min_count=1) for bucket, values in eco_groups.items()}
    known_totals = {bucket: sum_known(rows.v) for bucket, rows in ecosystem.items()}
    n_missing_eco = {bucket: int(rows.v.isna().sum()) for bucket, rows in ecosystem.items()}
    eco, eco_tok, eco_stable = (known_by_structure[bucket] for bucket in ecosystem)
    total, total_tok, total_stable = (known_totals[bucket] for bucket in ecosystem)

    # --- Bảng xếp hạng theo KHOÁ (B1): mỗi dự án một lần, mỗi mint một lần ---
    def key_row(g):
        rows = g.sort_values("risk", ascending=False)
        tvl_rights = rows[(rows.bucket == "tvl") & rows.project.notna()]
        mint_rights = rows[rows.bucket != "tvl"]
        tv = tvl_rights.drop_duplicates("project")
        tk = mint_rights.drop_duplicates("target")
        missing = g[g.has_missing]
        missing_tvl = missing[missing.bucket == "tvl"]
        # Một dự án/mint chỉ đếm một lần, kể cả khi nhiều quyền cùng thiếu dữ liệu.
        n_missing_parts = (missing_tvl.project.fillna(missing_tvl.target).nunique()
                           + missing.loc[missing.bucket != "tvl", "target"].nunique())
        amounts = {}
        for col, (selected, all_rights) in {
            "v_tvl": (tv.v, tvl_rights.v),
            "v_token": (tk.loc[tk.bucket == "token", "v"], mint_rights.loc[mint_rights.bucket == "token", "v"]),
            "v_stable": (tk.loc[tk.bucket == "stablecoin", "v"], mint_rights.loc[mint_rights.bucket == "stablecoin", "v"]),
            "risk_tvl": (tv.risk, tvl_rights.risk),
            "risk_token": (tk.risk, mint_rights.risk),
        }.items():
            known = sum_known(selected)
            amounts[f"known_{col}"] = known
            amounts[col] = float("nan") if all_rights.isna().any() else known
        risk_sort = max(amounts["risk_tvl"], amounts["risk_token"]) if g.risk.notna().all() else float("nan")
        projs = list(tv.project) + [f"token {t[:6]}…" for t in tk.target]
        columns = ["structure", "detail", "chain"]
        structure = g[columns].iloc[0].to_dict() if not g.empty else dict.fromkeys(columns)
        return pd.Series({
            **structure,
            "n_quyen": len(g), "n_program": g[g.authority_type == "upgrade"].target.nunique(),
            "n_du_an": tv.project.nunique(), "du_an": ", ".join(names.get(p, p) for p in projs[:4])
                                                    + (f" +{len(projs) - 4}" if len(projs) > 4 else ""),
            **amounts,
            "risk_sort": risk_sort, "has_missing": bool(n_missing_parts), "n_missing_parts": n_missing_parts,
            "missing_reasons": merge_reasons(missing.missing_reasons),
            "note": "; ".join(sorted(set(g.note) - {""})),
        })
    if use.empty:
        ks = pd.DataFrame(columns=["key", *key_row(use).index])
    else:
        ks = use.groupby("key").apply(key_row, include_groups=False).reset_index()
    ks["tier"] = [tier(r, s) for r, s in zip(ks.risk_sort, ks.structure)]
    ks = ks.sort_values("risk_sort", ascending=False)

    # --- Độ phủ (B3): chỉ bằng luật, và luật + mô hình ---
    tvl_all, n_proj, n_missing_protocol_tvl = con.execute(
        "select sum(tvl_solana), count(*), count(*) - count(tvl_solana) from protocols"
    ).fetchone()

    def cov(conf_sql):
        return con.execute(f"""select coalesce(sum(tvl_solana), 0) from protocols where slug in (
            select project from program_labels where {conf_sql}
            union select slug from stake_pools where slug is not null)""").fetchone()[0]
    tvl_rule = cov("confidence = 'cao'")
    tvl_model = cov("confidence in ('cao', 'cao_mo_hinh')")

    # --- Thông tin ảnh chụp (B5) ---
    meta = dict(con.execute("select k, v from run_meta").fetchall())
    sol_price = con.execute("select max(value_usd / sol) from stake_pools where sol > 0").fetchone()[0]
    since = meta.get("defillama_time")
    # Snapshot cũ có thể thiếu mốc giờ hoặc lưu chuỗi mô tả.
    start = con.execute("select try_cast(? as timestamp)", [since]).fetchone()[0]
    run_credits = None if start is None else con.execute(
        "select coalesce(sum(credits), 0) from credit_log where ts >= ?", [start]
    ).fetchone()[0]
    snap = {"snapshot_id": meta.get("snapshot_id"), "source": meta.get("source"),
            "programdata_slot": meta.get("programdata_slot"), "programdata_time": meta.get("programdata_time"),
            "defillama_time": since, "sol_price": sol_price, "git_commit": git_commit(),
            "credits_this_run": run_credits, "credits_month": used_this_month(con),
            "report_time": datetime.now().isoformat(timespec="seconds")}

    m = json.loads((config.DATA_DIR / "metrics.json").read_text(encoding="utf-8"))
    pd_stats = con.execute("select count(*), count(upgrade_authority) from programs p join programdata d using (programdata)"
                           ).fetchone()
    slot = snap["programdata_slot"]
    lookup_snapshot = program_risk_snapshot(con, a, {
        "snapshot_id": snap["snapshot_id"], "source": snap["source"],
        "slot": int(slot) if slot and slot.isdecimal() else None,
        "captured_at": snap["programdata_time"], "tvl_captured_at": snap["defillama_time"],
        "generated_at": snap["report_time"], "git_commit": snap["git_commit"],
    })
    con.commit()
    con.close()
    struct_counts = (a.drop_duplicates("key").structure.value_counts())
    model_red = int(((a.confidence == "cao_mo_hinh") & (a.tier == "Đỏ")).sum())

    def cell(c, v):
        if c.startswith("known_") or c in ("v", "risk"):
            return usd(v)
        if c == "tier":
            return f'<span class="t t{TIER_ORDER.get(v, 2)}">{v}</span>'
        if c == "missing_reasons":
            return html.escape(", ".join(MISSING_LABELS[reason] for reason in v.split(";") if reason))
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
                v=("v", "max"), risk=("risk", "max"), note=("note", "first"),
                missing_reasons=("missing_reasons", merge_reasons)))
    det["risk"] = det.risk.mask(det.missing_reasons.str.contains("missing_value", regex=False))
    det["tier"] = [tier(r, s) for r, s in zip(det.risk, det.structure)]
    det = det.sort_values("risk", ascending=False)

    order = sorted(set(eco.index) | set(eco_tok.index) | set(eco_stable.index), key=lambda s: STRUCT_ORDER[s])
    eco_rows = "".join(f"<tr><td>{s}</td><td>{usd(eco.get(s))}</td><td>{share(eco.get(s), total)}</td>"
                       f"<td>{usd(eco_tok.get(s))}</td><td>{usd(eco_stable.get(s))}</td></tr>" for s in order)
    gold = m.get("gold")
    gold_html = (f"<p>Tập chuẩn: {gold['n']} program. Top-1 đúng: {gold['accuracy_top1']:.0%}. "
                 f"Precision nhãn cao: {format(gold['precision_high'], '.0%') if gold.get('precision_high') is not None else '–'} "
                 f"trên {gold['n_high']} program.</p>") if gold else "<p><b>Chưa có tập chuẩn.</b></p>"
    imp = "".join(f"<tr><td>{k}</td><td>{v}</td></tr>" for k, v in sorted(m["importance"].items(), key=lambda x: -x[1]))
    single_share = share(eco.reindex([SINGLE, MS1, PDA_UNKNOWN]).sum(), total)
    authority_reasons = count_reasons(a.missing_reasons)
    key_reasons = count_reasons(ks.missing_reasons)
    n_key_parts_missing = int(ks.n_missing_parts.sum())
    missing_summary = ", ".join(f"{MISSING_LABELS[reason]} ({count} quyền)"
                                for reason, count in authority_reasons.items())
    source = snap["source"]
    source_label = "Dữ liệu mẫu (fixture)" if source == "fixture" else source or "Chưa ghi nhận nguồn tổng hợp"
    snapshot_details = [
        f"Snapshot {snap['snapshot_id']}" if snap["snapshot_id"] else None,
        f"Slot {snap['programdata_slot']}" if snap["programdata_slot"] else None,
        f"ProgramData lúc {snap['programdata_time']}" if snap["programdata_time"] else None,
        f"TVL DefiLlama lúc {snap['defillama_time']}" if snap["defillama_time"] else None,
        f"Giá SOL ${sol_price:,.2f}" if sol_price is not None else None,
        f"Commit {snap['git_commit']}" if snap["git_commit"] else None,
        f"{snap['credits_this_run']} credit cho lần chạy" if snap["credits_this_run"] is not None else None,
    ]
    if source != "fixture" and any(not snap[k] for k in ("programdata_slot", "programdata_time", "defillama_time")):
        snapshot_details.append("Thiếu thông tin ảnh chụp (chạy lại step1, step2)")
    snapshot_summary = ". ".join(detail for detail in snapshot_details if detail)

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
<p class="note"><strong>Nguồn dữ liệu — {html.escape(source_label)}</strong></p>
<p class="note">{html.escape(snapshot_summary)}.</p>
<p class="note">Phạm vi gồm {n_proj} dự án trong snapshot và {m['n_deep_programs']} program xử lý sâu.
V là cận trên. k_pq mặc định bằng 1, trạng thái PQ chưa được kiểm chứng.</p>
<div class="kpi">
<div><b>{pd_stats[0]:,}</b>program upgradeable đang sống</div>
<div><b>{pd_stats[1]:,}</b>còn upgrade authority</div>
<div><b>{usd(total)}</b>TVL đã biết nằm sau khoá<br><span class="note">{n_missing_eco['tvl']} dự án thiếu V</span></div>
<div><b>{single_share}</b>TVL đã biết nằm sau khoá đơn</div>
<div><b>{usd(total_tok)}</b>vốn hoá token đã biết<br><span class="note">{n_missing_eco['token']} mint thiếu V</span></div>
<div><b>{usd(total_stable)}</b>vốn hoá stablecoin đã biết<br><span class="note">{n_missing_eco['stablecoin']} mint thiếu V</span></div>
</div>
<h2>Độ phủ TVL đã biết ({usd(tvl_all)})</h2>
<p>{n_missing_protocol_tvl} trong {n_proj} dự án thiếu TVL.
Chỉ bằng luật (adapter, OtterSec, người xác nhận, stake pool): <b>{share(tvl_rule, tvl_all)}</b> ({usd(tvl_rule)}).
Luật + mô hình: <b>{share(tvl_model, tvl_all)}</b> ({usd(tvl_model)}). Phần chênh là đóng góp của mô hình.</p>
<p class="note">Độ phủ = dự án có ít nhất một program được gán nhãn mức cao, hoặc có pool đã ghép.</p>
<h2>Giá trị theo cấu trúc khoá</h2>
<p class="note">Với mỗi dự án (mỗi mint), lấy quyền có Risk cao nhất; cấu trúc và V lấy từ chính quyền đó.
PDA được lần ngược tới program sinh ra nó rồi tới upgrade authority của program.</p>
<table><thead><tr><th>Cấu trúc khoá</th><th>TVL đã biết</th><th>Tỷ lệ trên TVL đã biết</th><th>Vốn hoá token đã biết</th><th>Stablecoin đã biết</th></tr></thead><tbody>{eco_rows}</tbody></table>
<p class="note">Số khoá theo cấu trúc: {", ".join(f"{k} {v}" for k, v in struct_counts.items())}.</p>
<h2>50 khoá có Risk cao nhất</h2>
<p class="note">Mỗi khoá tính TVL một lần cho mỗi dự án và vốn hoá một lần cho mỗi mint.
Số phần thiếu đếm dự án hoặc mint riêng trên từng khoá. Tổng cộng có {n_key_parts_missing} phần thiếu dữ liệu.
Risk TVL và Risk token được trình bày riêng.</p>
{table(ks.head(50), ["tier", "key", "structure", "detail", "chain", "n_quyen", "n_program", "du_an",
                     "known_v_tvl", "known_v_token", "known_v_stable", "known_risk_tvl", "known_risk_token",
                     "n_missing_parts", "missing_reasons", "note"],
       ["Hạng", "Khoá", "Cấu trúc", "Chi tiết", "Đứng sau PDA", "Số quyền", "Số program", "Dự án",
        "TVL đã biết", "Vốn hoá token đã biết", "Stablecoin đã biết", "Risk TVL đã biết", "Risk token đã biết",
        "Số phần thiếu", "Lý do thiếu", "Ghi chú"])}
<h2>Chi tiết quyền (gộp theo dự án, khoá, loại quyền)</h2>
<p>Lý do thiếu dữ liệu theo quyền: {missing_summary or 'không có'}.</p>
{table(det.head(60), ["tier", "project", "authority_type", "n", "target", "key", "structure", "v", "risk",
                      "missing_reasons", "note"],
       ["Hạng", "Dự án / token", "Loại quyền", "Số program / pool", "Ví dụ", "Khoá", "Cấu trúc",
        "V đã biết", "Risk", "Lý do thiếu", "Ghi chú"])}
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
    scores = {
        "coverage_rule": tvl_rule, "coverage_rule_model": tvl_model, "coverage_scope": "known_tvl",
        "tvl_all": None if n_missing_protocol_tvl else tvl_all,
        "known_tvl_all": tvl_all, "n_protocols_missing_tvl": n_missing_protocol_tvl,
        "n_keys": len(ks), "key_tiers": ks.tier.value_counts().to_dict(),
        "authority_tiers": a.tier.value_counts().to_dict(), "n_authorities": len(a),
        "keys_by_structure": struct_counts.to_dict(), "model_red": model_red,
        "authority_missing_reasons": authority_reasons, "key_missing_reasons": key_reasons,
        "n_authorities_with_missing": int(a.has_missing.sum()), "n_keys_with_missing": int(ks.has_missing.sum()),
        "n_key_parts_missing": n_key_parts_missing, "n_ecosystem_values_missing": n_missing_eco,
    }
    for bucket, known in known_by_structure.items():
        totals_key = f"{bucket}_behind_keys"
        known_total = known_totals[bucket]
        scores[totals_key] = None if n_missing_eco[bucket] or pd.isna(known_total) else known_total
        scores[f"known_{totals_key}"] = None if pd.isna(known_total) else known_total
        structure_key = f"eco_{bucket}_by_structure"
        values = eco_groups[bucket]
        full = known.where(values.count().eq(values.size()))
        scores[structure_key] = full.astype(object).where(full.notna(), None).to_dict()
        scores[f"known_{structure_key}"] = known.astype(object).where(known.notna(), None).to_dict()
    st["scores"] = scores
    sp.write_text(json.dumps(st, ensure_ascii=False, indent=1, default=str), encoding="utf-8")
    publish_snapshot(config.DATA_DIR / SNAPSHOT_FILE, lookup_snapshot)
    print(f"đã ghi {out}, key_scores.csv, risk_scores.csv")
    print(f"độ phủ TVL đã biết: luật {share(tvl_rule, tvl_all)}, luật + mô hình {share(tvl_model, tvl_all)} "
          f"({usd(tvl_all)})")
    print(f"giá trị đã biết: TVL {usd(total)}, vốn hoá token {usd(total_tok)}, stablecoin {usd(total_stable)}")
    print("TVL đã biết theo cấu trúc: " + "; ".join(f"{k} {usd(v)}" for k, v in eco.sort_values(ascending=False).items()))
    print("khoá theo cấu trúc: " + "; ".join(f"{k} {v}" for k, v in struct_counts.items()))
    print(f"khoá được chấm: {len(ks)}; " + ", ".join(f"{k} {v}" for k, v in ks.tier.value_counts().items()))
    print(f"quyền: {len(a)}; " + ", ".join(f"{k} {v}" for k, v in a.tier.value_counts().items())
          + f"; quyền Đỏ nhờ mô hình: {model_red}")


if __name__ == "__main__":
    main()
