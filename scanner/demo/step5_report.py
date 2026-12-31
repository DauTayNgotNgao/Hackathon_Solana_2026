"""Bước 5: mỗi quyền có HAI kết quả riêng, không nhân thành một điểm (kế hoạch sau góp ý mentor, specs/scanner).

1. Khoá khó chiếm đến đâu (control): số chữ ký Ed25519 phải giả (q), time lock, config_authority, có người ký
   hậu lượng tử (guardian / thành viên Falcon) hay không. Đọc bằng luật cố định từ dữ liệu chain (keygraph).
2. Chiếm được thì ảnh hưởng gì (impact):
   - upgrade: v_direct = tài sản trong các vault do PDA của CHÍNH program ký (đo ở step3m, có slot).
   - mint: vốn hoá chỉ là bối cảnh (v_context), không ghi là thiệt hại. freeze: không quy ra tiền.
   - manager / staker của stake pool: ghi theo quyền (đổi cấu hình / phân bổ stake), không gán cả pool.
   Ba mức tin cậy (v_status), theo độ phủ = tổng v_direct các program của dự án / TVL DefiLlama:
   measured (80–110%), partial (dưới 80%: "ít nhất X"), upper_bound (chỉ biết TVL dự án: "chưa đo").
   Trên 110%: needs_review (có thể gán nhầm vault).

Hạng chỉ suy ra khi cả hai có bằng chứng:
- Đỏ: v_direct từ 1 triệu USD và khoá là ví đơn hoặc multisig có thời gian chờ dưới 24 giờ.
- Vàng: v_direct từ 1 triệu USD sau thời gian chờ từ 24 giờ, hoặc từ 10.000 USD với thời gian chờ dưới 24 giờ.
- Thấp: còn lại, quyền không quy ra tiền, hoặc không có khoá để phá / bị người ký Falcon chặn.
- Chưa xác định: thiếu đường khoá, hoặc số tiền chỉ có cận trên / cần xem lại. upper_bound không bao giờ là Đỏ.

Ghi local/data/: risk_scores.csv, key_scores.csv, protocol_exposure.csv/.json, report.html, stats.json,
program_risk.json (phiên bản 2).
"""
import html
import json
import os
import subprocess
import time
from datetime import datetime
from pathlib import Path
from tempfile import NamedTemporaryFile

import pandas as pd

from . import config
from .cases import case_of_slug, case_programs
from .credits import used_this_month
from .db import connect
from .guards import folder_size_gb
from .keygraph import DAY, Row, cost, exposure_curve, has_pq, keys_needed, leaf_keys, single_key_values
from .query_risk import SNAPSHOT_FILE, SNAPSHOT_VERSION
from .resolver import Resolver, _q, hours

RED, AMBER = 1_000_000, 10_000
COVER_LO = float(os.getenv("COVERAGE_MEASURED_MIN", "0.8"))
COVER_HI = float(os.getenv("COVERAGE_MEASURED_MAX", "1.1"))
MAX_K = 10
TIER_ORDER = {"Đỏ": 0, "Vàng": 1, "Thấp": 2, "Chưa xác định": 3}
IMPACT = {"upgrade": "steal_vaults", "custody": "steal_vaults", "mint": "mint_dilution", "freeze": "freeze_only",
          "permanent_delegate": "move_holder_tokens", "stake_pool_manager": "pool_config",
          "stake_pool_staker": "stake_delegation"}
MONETARY = {"steal_vaults"}
NOT_INCLUDED = ["SOL gốc (lamports) trong account của program", "tài sản đang stake", "tiền gửi sang program khác",
                "token kém thanh khoản (không có giá DefiLlama tin cậy)"]
MULTISIG_PROGRAMS = {"SQDS4ep65T869zMMBKyuUq6aD6EgTu8psMjkvj52pCf", "SMPLecH534NA9acpos4G6x7uf3LWbCAwZQE9e8ZekMu",
                     "GokivDYuQXPZCWRkwMhdH2h91KpDQXBEmpgBgs55bnpH", "GovER5Lthms3bLBqWub97yVrMmEogzX7xNjdXpPPCVZw"}
DIRECT_KEY_TYPES = {"wallet", "squads_v4", "squads_v3", "spl_governance", "pda_program"}
LABELS = {
    "v_upper_bound_only": "Chỉ biết TVL dự án (chưa đo vault)",
    "coverage_over_110": "Đo nhiều hơn 110% TVL: cần xem lại",
    "missing_value": "Chưa có số liệu",
    "missing_controller_programdata": "Thiếu ProgramData của program điều khiển",
    "controller_depth_limit": "Chuỗi controller quá dài",
    "missing_active_controller": "PDA chưa từng hoạt động",
    "pda_controller_unknown": "Chưa tìm được program điều khiển PDA",
    "self_governed_program": "Program tự quản: người ký nằm trong logic program",
    "dao_power_unknown": "Chưa đọc được phân bố phiếu DAO",
    "dao_voter_weight_plugin": "DAO dùng plugin phiếu, chưa đọc được",
    "multisig_members_unknown": "Chưa đọc được thành viên multisig",
    "threshold_unknown": "Thành viên multisig chưa phân giải được",
}


def usd(x):
    if x is None or (isinstance(x, float) and pd.isna(x)):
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


def tier(v, delay_s, control_status, v_status, impact_type):
    if control_status in ("no_key", "pq_blocked"):
        return "Thấp"
    if control_status != "resolved":
        return "Chưa xác định"
    if impact_type not in MONETARY:
        return "Thấp"
    if v_status not in ("measured", "partial") or v is None:
        return "Chưa xác định"
    weak = (delay_s or 0) < DAY
    if v >= RED:
        return "Đỏ" if weak else "Vàng"
    if v >= AMBER:
        return "Vàng" if weak else "Thấp"
    return "Thấp"


def v_status_of(coverage, measured):
    """Mức tin cậy của số tiền một program, theo độ phủ của dự án."""
    if not measured:
        return "upper_bound"
    if coverage is None:
        return "partial"
    if coverage > COVER_HI:
        return "needs_review"
    return "measured" if coverage >= COVER_LO else "partial"


# ---------------- tài sản ----------------

class Assets:
    """Tài sản đã đo: id -> giá trị; theo program (vault do PDA của chính program ký) và theo chủ trực tiếp."""

    def __init__(self, con, res: Resolver):
        self.res = res
        self.value, self.slug, self.label = {}, {}, {}
        self.own, self.direct, self.vault_slot, self.n_vaults, self.top = {}, {}, {}, {}, {}
        self.measured_programs = {r[0] for r in _q(con, "select program_id from vault_runs")}
        labels = dict(_q(con, "select program_id, project from program_labels "
                              "where confidence in ('cao', 'cao_mo_hinh')"))
        cases = case_programs()
        from .cases import CASES
        for pid, (key, _) in cases.items():
            labels[pid] = CASES[key]["slugs"][0]
        self.labels = labels
        # 1. vault đo ở step3m (case study): biết chắc program điều khiển
        for vault, pid, owner, mint, value, slot in _q(con, "select vault, program_id, owner, mint, value_usd, slot "
                                                            "from vaults"):
            aid = f"v:{vault}"
            self._add(aid, value, labels.get(pid), f"{mint[:6]}… vault {vault[:6]}…")
            self.own.setdefault(pid, set()).add(aid)
            self.vault_slot[pid] = max(self.vault_slot.get(pid) or 0, slot or 0) or None
            self.n_vaults[pid] = self.n_vaults.get(pid, 0) + 1
            self.top.setdefault(pid, []).append((value or 0, vault, mint))
        # 2. tài sản theo chủ (tuỳ chọn, custody_all): chủ là PDA của program -> vault của program đó
        seen_owner_mint = {(o, m) for o, m in _q(con, "select owner, mint from vaults")}
        for owner, mint, value, hint in _q(con, "select owner, mint, value_usd, slug_hint from custody"):
            if (owner, mint) in seen_owner_mint:
                continue
            aid = f"c:{owner}:{mint}"
            c = res.ctrl.get(owner, (None, None))[0]
            self._add(aid, value, hint or labels.get(c), f"{mint[:6]}… của {owner[:6]}…")
            kt = res.keys.get(owner, (None,))[0]
            if c and c not in MULTISIG_PROGRAMS and kt not in DIRECT_KEY_TYPES and owner not in res.guards:
                self.own.setdefault(c, set()).add(aid)
                self.measured_programs.add(c)
            else:
                self.direct.setdefault(owner, set()).add(aid)
        for pool, program, value, slug in _q(con, "select pool, program, value_usd, slug from stake_pools"):
            self._add(f"c:pool:{pool}", value, slug, f"pool stake {pool[:6]}…")
            self.own.setdefault(program, set()).add(f"c:pool:{pool}")
        self.pool_value = {p: v for p, _, v, _ in _q(con, "select pool, program, value_usd, slug from stake_pools")}
        self.mints = {m: (s, mc) for m, s, mc in _q(con, "select mint, slug, mcap_usd from mints")}
        self.pdas_of = {}
        for pda, (ctrl, _) in res.ctrl.items():
            if ctrl:
                self.pdas_of.setdefault(ctrl, set()).add(pda)

    def _add(self, aid, value, slug, label):
        self.value[aid] = None if value is None or pd.isna(value) else float(value)
        self.slug[aid] = slug or None
        self.label[aid] = label

    def total(self, aids):
        return sum(self.value.get(a) or 0 for a in aids)

    def controls_programs(self, pid):
        """Program khác có upgrade authority là PDA của pid (bằng chứng, không cộng vào v_direct)."""
        pdas = self.pdas_of.get(pid, set())
        return sorted(p for p, (_, auth) in self.res.prog_auth.items() if auth in pdas and p != pid)


# ---------------- quyền ----------------

def authority_rows(con, res: Resolver, assets: Assets):
    rows = []
    labels = {p: (proj, conf, src) for p, proj, conf, src in _q(con, """select program_id, project, confidence, source
        from program_labels where confidence in ('cao', 'cao_mo_hinh')""")}
    from .cases import CASES
    for pid, (key, cfg) in case_programs().items():
        labels[pid] = (CASES[key]["slugs"][0], labels.get(pid, (None, "case", None))[1] or "case", "case_study")
    scope = set(labels) | {r[0] for r in _q(con, "select program_id from deep_programs")}
    scope |= set(assets.own)
    scope |= {c for c, _ in res.ctrl.values() if c}  # program đứng sau PDA nắm quyền
    for pid in sorted(scope):
        observed, auth = res.prog_auth.get(pid, (False, None))
        if not observed or auth is None:
            continue
        proj, conf, src = labels.get(pid, (None, None, None))
        rows.append(dict(authority_type="upgrade", target=pid, key=auth, project=proj, confidence=conf, source=src,
                         assets=frozenset(assets.own.get(pid, set()))))
    for mint, slug, ma, fa, pdel in _q(con, "select mint, slug, mint_authority, freeze_authority, permanent_delegate "
                                            "from mints"):
        for kind, key in (("mint", ma), ("freeze", fa), ("permanent_delegate", pdel)):
            if key:
                rows.append(dict(authority_type=kind, target=mint, key=key, project=slug, confidence="cao",
                                 source="mint", assets=frozenset()))
    for pool, manager, staker, slug in _q(con, "select pool, manager, staker, slug from stake_pools"):
        for kind, key in (("stake_pool_manager", manager), ("stake_pool_staker", staker)):
            if key:
                rows.append(dict(authority_type=kind, target=pool, key=key, project=slug, confidence="cao",
                                 source="pool", assets=frozenset()))
    for owner, aids in assets.direct.items():
        slugs = {assets.slug.get(a) for a in aids} - {None}
        rows.append(dict(authority_type="custody", target=owner, key=owner, project=min(slugs) if slugs else None,
                         confidence="cao" if slugs else None, source="custody", assets=frozenset(aids)))
    for r in rows:
        r["req"] = res.req(r["key"])
    return rows


def protocol_coverage(con, assets: Assets):
    tvl = dict(_q(con, "select slug, tvl_solana from protocols"))
    measured = {}
    for aid, v in assets.value.items():
        s = assets.slug.get(aid)
        if s and v:
            measured[s] = measured.get(s, 0) + v
    return tvl, measured


def score_rows(rows, res: Resolver, assets: Assets, tvl, measured):
    out = []
    for r in rows:
        c = cost(r["req"])
        info = res.info(r["key"])
        pq = has_pq(r["req"])
        if c.status == "ok":
            control = "resolved"
        elif c.status == "never":
            control = "pq_blocked" if pq else "no_key"
        else:
            control = "unknown"
        reasons = list(c.reasons) if control == "unknown" else []
        impact = IMPACT[r["authority_type"]]
        proj = r["project"]
        t_ = tvl.get(proj) if proj else None
        cov = (measured.get(proj, 0) / t_) if t_ else None
        v_direct = v_upper = v_context = None
        n_vaults, vslot = None, None
        if impact in MONETARY:
            v_upper = t_
            is_measured = (r["target"] in assets.measured_programs if r["authority_type"] == "upgrade"
                           else bool(r["assets"]))
            if r["authority_type"] == "upgrade" and not is_measured and cov is not None and COVER_LO <= cov <= COVER_HI:
                is_measured = True  # dự án đã đo đủ, program này không giữ vault nào
            v_status = v_status_of(cov, is_measured)
            if r["authority_type"] == "custody":
                v_status = "measured"
            v_direct = assets.total(r["assets"]) if is_measured or r["authority_type"] == "custody" else None
            n_vaults = assets.n_vaults.get(r["target"])
            vslot = assets.vault_slot.get(r["target"])
            if v_status == "upper_bound":
                reasons.append("v_upper_bound_only" if t_ else "missing_value")
            elif v_status == "needs_review":
                reasons.append("coverage_over_110")
        else:
            v_status = "not_monetary"
            if r["authority_type"] in ("mint", "permanent_delegate", "freeze"):
                v_context = assets.mints.get(r["target"], (None, None))[1]
            else:
                v_context = assets.pool_value.get(r["target"])
        t = tier(v_direct, c.delay if c.status == "ok" else None, control, v_status, impact)
        out.append({
            "authority_type": r["authority_type"], "target": r["target"], "project": proj,
            "confidence": r["confidence"], "source": r["source"], "key": r["key"],
            "structure": info.get("structure"), "chain": info.get("chain") or "",
            "m": info.get("m"), "n": info.get("n"), "time_lock_seconds": info.get("time_lock_seconds"),
            "q_keys": len(c.keys) if c.status == "ok" else None,
            "keys": ",".join(sorted(c.keys)) if c.status == "ok" else "",
            "delay_s": c.delay if c.status == "ok" else None, "key_path_partial": bool(c.partial),
            "config_authority": info.get("config_authority"), "pq_signer": pq, "control_status": control,
            "impact_type": impact, "v_direct": v_direct, "v_upper": v_upper, "v_status": v_status,
            "coverage": cov, "v_context": v_context, "n_vaults": n_vaults, "vault_slot": vslot,
            "tier": t, "has_missing": bool(reasons), "missing_reasons": ";".join(reasons),
            "_req": r["req"], "_assets": r["assets"],
        })
    return out


def protocol_exposure(scored, assets: Assets, names, tvl, measured):
    by_slug = {}
    for aid, s in assets.slug.items():
        if s and assets.value.get(aid):
            by_slug.setdefault(s, set()).add(aid)
    out = []
    for slug, aids in by_slug.items():
        total = assets.total(aids)
        rel = [r for r in scored if r["_assets"] & aids]
        rows = [Row(r["_req"], frozenset(r["_assets"] & aids)) for r in rel]
        curve, order = exposure_curve(rows, assets.value, MAX_K)
        keys_all = sorted(set().union(*(leaf_keys(r["_req"]) for r in rel))) if rel else []
        progs = {r["target"]: assets.total(r["_assets"] & aids) for r in rel if r["authority_type"] == "upgrade"}
        t_ = tvl.get(slug)
        cov = total / t_ if t_ else None
        out.append({
            "slug": slug, "name": names.get(slug) or slug, "case": case_of_slug(slug),
            "tvl_defillama": t_, "v_direct_total": total, "coverage": cov,
            "v_status": v_status_of(cov, True), "unmeasured": (t_ - total) if t_ and t_ > total else 0.0,
            "n_programs_holding": sum(1 for v in progs.values() if v > 0),
            "programs": dict(sorted(progs.items(), key=lambda kv: -kv[1])),
            "keys_total": len(keys_all), "s_curve": curve, "s1": curve[1],
            "k50": keys_needed(curve, 0.5 * total) if total else None,
            "greedy_key_order": order[:MAX_K],
        })
    out.sort(key=lambda p: (p["case"] is None, -(p["v_direct_total"] or 0)))
    return out


def key_scores(scored, assets: Assets):
    rows = [Row(r["_req"], r["_assets"]) for r in scored if r["impact_type"] in MONETARY]
    alone = single_key_values(rows, assets.value)
    member_of = {}
    for r in scored:
        for k in (r["keys"].split(",") if r["keys"] else []):
            member_of.setdefault(k, []).append(r)
    out = []
    for k, rs in member_of.items():
        v, got = alone.get(k, (0.0, set()))
        out.append({
            "key": k, "alone_v_direct": v,
            "alone_projects": ",".join(sorted({assets.slug[a] for a in got if assets.slug.get(a)})),
            "n_powers": len(rs), "n_powers_alone": sum(1 for r in rs if r["q_keys"] == 1),
            "projects": ",".join(sorted({r["project"] for r in rs if r["project"]})),
            "tier": min((r["tier"] for r in rs), key=lambda t: TIER_ORDER.get(t, 3)),
        })
    out.sort(key=lambda r: -(r["alone_v_direct"] or 0))
    return out


# ---------------- snapshot phiên bản 2 ----------------

def program_risk_snapshot(con, scored, snapshot, assets):
    upgrade = {r["target"]: r for r in scored if r["authority_type"] == "upgrade"}
    inventory = con.execute("""
        select p.program_id, p.programdata, d.programdata is not null, d.upgrade_authority,
               d.last_upgrade_slot, d.fetched_at
        from programs p left join programdata d using (programdata)
    """).fetchall()
    programs = {}
    for program_id, programdata, observed, key, last_slot, fetched_at in inventory:
        evidence = {
            "source": snapshot["source"] or ("programdata" if observed else "programs"),
            "programdata": programdata, "programdata_observed": observed, "last_upgrade_slot": last_slot,
            "programdata_fetched_at": fetched_at.isoformat() if fetched_at is not None else None,
        }
        result = {"authority_type": "upgrade", "key": key, "tier": None, "control": None, "impact": None,
                  "evidence": evidence}
        r = upgrade.get(program_id)
        if r is not None:
            top = sorted(assets.top.get(program_id, []), reverse=True)[:5]
            result["control"] = _clean({
                "status": r["control_status"], "structure": r["structure"], "q_keys": r["q_keys"],
                "ed25519_keys": r["keys"].split(",")[:20] if r["keys"] else [], "m": r["m"], "n": r["n"],
                "time_lock_seconds": r["time_lock_seconds"], "delay_s": r["delay_s"],
                "config_authority": r["config_authority"], "pq_signer": r["pq_signer"],
                "controller_chain": r["chain"] or None, "key_path_partial": r["key_path_partial"],
            })
            result["impact"] = _clean({
                "type": r["impact_type"], "v_direct": r["v_direct"], "v_upper": r["v_upper"],
                "v_status": r["v_status"], "coverage": r["coverage"], "vault_slot": r["vault_slot"],
                "n_vaults": r["n_vaults"],
                "top_vaults": [{"vault": v, "mint": m, "value_usd": val} for val, v, m in top],
                "controls_programs": assets.controls_programs(program_id)[:20],
                "not_included": NOT_INCLUDED,
            })
            result["tier"] = r["tier"]
            reasons = [x for x in r["missing_reasons"].split(";") if x]
            result.update(assessment_status="insufficient_data" if reasons else "assessed", missing_reasons=reasons)
            evidence.update(project=r["project"], confidence=r["confidence"], label_source=r["source"])
        elif observed and key is None:
            result.update(assessment_status="revoked", tier="Thấp", missing_reasons=[],
                          control={"status": "no_key", "structure": "Program bất biến"})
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
                code = getattr(exc, "winerror", None)
                retryable = code in (32, 33) or (code == 5 and previous is not None)
                if not retryable or attempt == 3:
                    state = "chưa có bản trước" if previous is None else "đã có bản trước"
                    exc.add_note(f"Không công bố được {target.name} ({state}).")
                    raise
                time.sleep(0.05 * (2 ** attempt))


def _clean(v):
    if isinstance(v, float) and pd.isna(v):
        return None
    if isinstance(v, dict):
        return {k: _clean(x) for k, x in v.items()}
    if isinstance(v, (list, tuple)):
        return [_clean(x) for x in v]
    return v


# ---------------- HTML ----------------

def _fmt(c, v):
    if v is None or (isinstance(v, float) and pd.isna(v)):
        return "–"
    if c in ("v_direct", "v_upper", "v_context", "v_direct_total", "tvl_defillama", "s1", "alone_v_direct",
             "unmeasured"):
        return usd(v)
    if c == "coverage":
        return f"{v:.0%}"
    if c == "tier":
        return f'<span class="t t{TIER_ORDER.get(v, 3)}">{html.escape(str(v))}</span>'
    if c == "missing_reasons":
        return html.escape(", ".join(LABELS.get(x, x) for x in str(v).split(";") if x)) or "–"
    if c in ("key", "target"):
        return f'<code title="{html.escape(str(v))}">{html.escape(str(v)[:8])}…</code>'
    if c == "delay_s":
        return hours(v) if v else "0"
    return html.escape(str(v))


def _table(rows, cols, heads):
    body = "".join("<tr>" + "".join(f"<td>{_fmt(c, r.get(c))}</td>" for c in cols) + "</tr>" for r in rows)
    return (f"<table><thead><tr>{''.join(f'<th>{h}</th>' for h in heads)}</tr></thead>"
            f"<tbody>{body}</tbody></table>")


def write_html(path, snap, scored, protocols, keys, cost_line):
    source = snap.get("source")
    src_text = "Dữ liệu mẫu" if source == "fixture" else (source or "DefiLlama + on-chain Solana")
    case_rows = [r for r in scored if r["authority_type"] == "upgrade" and r["source"] == "case_study"]
    page = f"""<!doctype html><html lang="vi"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>Quantum Exposure: khoá và tiền theo program</title>
<style>body{{font-family:system-ui,sans-serif;max-width:1180px;margin:auto;padding:16px;color:#1d1d1f;background:#fff}}
table{{border-collapse:collapse;width:100%;font-size:13px;margin:8px 0 20px}}th,td{{border-bottom:1px solid #e3e3e3;padding:5px 6px;text-align:left;vertical-align:top}}
th{{background:#f6f6f6}}.t{{padding:1px 6px;border-radius:4px;font-size:12px}}.t0{{background:#fdd;color:#900}}.t1{{background:#ffefc2;color:#7a5300}}
.t2{{background:#dff3df;color:#1d5e1d}}.t3{{background:#eee;color:#555}}.note{{color:#555;font-size:13px}}code{{font-size:12px}}</style></head><body>
<h1>Quantum Exposure: khoá nào điều khiển program, và bao nhiêu tiền thực sự bị ảnh hưởng</h1>
<p class="note">Nguồn: {html.escape(src_text)} · snapshot {html.escape(str(snap.get('snapshot_id') or '–'))} ·
slot ProgramData {html.escape(str(snap.get('programdata_slot') or '–'))} · đo vault lúc {html.escape(str(snap.get('vault_time') or '–'))} ·
báo cáo lúc {html.escape(snap['report_time'])} · commit {html.escape(str(snap.get('git_commit') or '–'))}</p>
<h2>Case study</h2>
<p class="note">Hai kết quả riêng: khoá khó chiếm đến đâu (q chữ ký Ed25519, thời gian chờ, người ký Falcon) và chiếm được
thì ảnh hưởng gì (v_direct: tài sản trong vault do PDA của chính program ký, đo bằng RPC tại slot ghi bên cạnh).
"partial" là "ít nhất X"; "upper_bound" là chưa đo và không bao giờ xếp Đỏ.</p>
{_table(case_rows, ["tier", "project", "target", "structure", "q_keys", "delay_s", "v_direct", "v_status", "coverage",
                    "n_vaults", "vault_slot", "missing_reasons"],
        ["Hạng", "Dự án", "Program", "Khoá", "q", "Chờ", "v_direct", "Mức tin cậy", "Độ phủ dự án", "Số vault",
         "Slot", "Thiếu"])}
<h2>Dự án đã đo</h2>
<p class="note">S(1): tiền lấy được khi phá 1 khoá. K50: số khoá để lấy một nửa số đã đo.</p>
{_table(protocols[:40], ["name", "v_direct_total", "tvl_defillama", "coverage", "v_status", "unmeasured",
                         "keys_total", "s1", "k50"],
        ["Dự án", "Đã đo", "TVL DefiLlama", "Độ phủ", "Mức tin cậy", "Chưa đo", "Số khoá", "S(1)", "K50"])}
<h2>Khoá: một mình nó lấy được bao nhiêu (chỉ số đã đo)</h2>
{_table(keys[:40], ["tier", "key", "alone_v_direct", "alone_projects", "n_powers", "projects"],
        ["Hạng", "Khoá", "Lấy được một mình", "Dự án mất tiền", "Số quyền", "Dự án liên quan"])}
<h2>Mọi quyền</h2>
{_table(sorted(scored, key=lambda r: (TIER_ORDER.get(r["tier"], 3), -(r["v_direct"] or 0)))[:300],
        ["tier", "project", "authority_type", "target", "structure", "q_keys", "delay_s", "v_direct", "v_status",
         "v_context", "missing_reasons"],
        ["Hạng", "Dự án", "Quyền", "Đối tượng", "Khoá", "q", "Chờ", "v_direct", "Mức tin cậy", "Bối cảnh (không phải thiệt hại)",
         "Thiếu"])}
<p class="note">Chưa gồm: {html.escape("; ".join(NOT_INCLUDED))}. Mint: vốn hoá chỉ là bối cảnh. Freeze: không quy ra tiền.</p>
<h2>Chi phí</h2><p class="note">{html.escape(cost_line)}</p></body></html>"""
    path.write_text(page, encoding="utf-8")


# ---------------- main ----------------

def main():
    con = connect()
    con.begin()
    res = Resolver(con)
    assets = Assets(con, res)
    tvl, measured = protocol_coverage(con, assets)
    names = dict(_q(con, "select slug, name from protocols"))
    scored = score_rows(authority_rows(con, res, assets), res, assets, tvl, measured)
    protocols = protocol_exposure(scored, assets, names, tvl, measured)
    keys = key_scores(scored, assets)

    meta = dict(con.execute("select k, v from run_meta").fetchall())
    since = meta.get("defillama_time")
    start = con.execute("select try_cast(? as timestamp)", [since]).fetchone()[0]
    run_credits = None if start is None else con.execute(
        "select coalesce(sum(credits), 0) from credit_log where ts >= ?", [start]).fetchone()[0]
    snap = {"snapshot_id": meta.get("snapshot_id"), "source": meta.get("source"),
            "programdata_slot": meta.get("programdata_slot"), "programdata_time": meta.get("programdata_time"),
            "defillama_time": since, "vault_time": meta.get("vault_time") or meta.get("custody_time"),
            "git_commit": git_commit(), "credits_this_run": run_credits, "credits_month": used_this_month(con),
            "report_time": datetime.now().isoformat(timespec="seconds")}
    slot = snap["programdata_slot"]
    lookup = program_risk_snapshot(con, scored, {
        "snapshot_id": snap["snapshot_id"], "source": snap["source"],
        "slot": int(slot) if slot and str(slot).isdecimal() else None,
        "captured_at": snap["programdata_time"], "tvl_captured_at": snap["defillama_time"],
        "vault_captured_at": snap["vault_time"],
        "generated_at": snap["report_time"], "git_commit": snap["git_commit"],
    }, assets)
    con.commit()
    con.close()

    data = config.DATA_DIR
    cols = [c for c in scored[0] if not c.startswith("_")] if scored else ["authority_type", "target"]
    pd.DataFrame([{c: r[c] for c in cols} for r in scored], columns=cols).to_csv(
        data / "risk_scores.csv", index=False, encoding="utf-8-sig")
    pd.DataFrame(keys, columns=["key", "alone_v_direct", "alone_projects", "n_powers", "n_powers_alone", "projects",
                                "tier"]).to_csv(data / "key_scores.csv", index=False, encoding="utf-8-sig")
    flat = [{k: (json.dumps(v) if isinstance(v, (list, dict)) else v) for k, v in p.items()} for p in protocols]
    pd.DataFrame(flat).to_csv(data / "protocol_exposure.csv", index=False, encoding="utf-8-sig")
    (data / "protocol_exposure.json").write_text(json.dumps(_clean({
        "version": 2, "snapshot": lookup["snapshot"], "max_k": MAX_K, "protocols": protocols,
        "not_included": NOT_INCLUDED}), ensure_ascii=False, allow_nan=False), encoding="utf-8")
    cost_line = (f"Credit Helius tháng này: {snap['credits_month']:,} / {config.MONTHLY_CREDIT_LIMIT:,}; lượt chạy: "
                 f"{snap['credits_this_run'] if snap['credits_this_run'] is not None else '–'}. "
                 f"Thư mục local: {folder_size_gb(config.LOCAL_DIR):.2f} GB.")
    write_html(data / "report.html", snap, scored, protocols, keys, cost_line)

    sp = data / "stats.json"
    st = json.loads(sp.read_text(encoding="utf-8")) if sp.exists() else {}
    st["snapshot"] = snap
    s = pd.Series
    st["scores"] = _clean({
        "model": "two_results_v2", "n_authorities": len(scored),
        "authority_tiers": s([r["tier"] for r in scored]).value_counts().to_dict() if scored else {},
        "v_status": s([r["v_status"] for r in scored]).value_counts().to_dict() if scored else {},
        "control_status": s([r["control_status"] for r in scored]).value_counts().to_dict() if scored else {},
        "n_keys": len(keys), "v_direct_measured": sum(assets.value.get(a) or 0 for a in assets.value),
        "protocols_measured": [{k: p[k] for k in ("slug", "v_direct_total", "tvl_defillama", "coverage", "v_status")}
                               for p in protocols if p["case"]],
    })
    sp.write_text(json.dumps(st, ensure_ascii=False, indent=1, default=str), encoding="utf-8")
    publish_snapshot(data / SNAPSHOT_FILE, lookup)

    print(f"đã ghi report.html, risk_scores.csv ({len(scored)} quyền), key_scores.csv ({len(keys)} khoá), "
          f"protocol_exposure.json, {SNAPSHOT_FILE} (phiên bản {SNAPSHOT_VERSION})")
    for r in sorted((r for r in scored if r["source"] == "case_study"), key=lambda r: (r["project"] or "", r["target"])):
        print(f"  {r['project']} {r['target'][:8]}…: {r['structure']} | q={r['q_keys']} chờ {hours(r['delay_s'])} | "
              f"v_direct {usd(r['v_direct'])} ({r['v_status']}) -> {r['tier']}")
    for p in protocols:
        if p["case"]:
            print(f"  {p['name']}: đo {usd(p['v_direct_total'])} / TVL {usd(p['tvl_defillama'])} "
                  f"({p['coverage']:.0%}, {p['v_status']})" if p["coverage"] is not None else
                  f"  {p['name']}: đo {usd(p['v_direct_total'])}")


if __name__ == "__main__":
    main()
