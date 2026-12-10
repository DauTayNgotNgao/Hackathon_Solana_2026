"""Bước 4: gán nhãn program -> dự án. Luật (nhãn hạt giống) + đồ thị (lan nhãn) + LightGBM.

Không tốn credit. Ghi bảng program_labels và local/data/metrics.json.
Feature của program có nhãn hạt giống được tính khi ẩn nhãn của chính nó (out-of-fold).
"""
import json
import math
import re

import lightgbm as lgb
import numpy as np
import pandas as pd
from rapidfuzz.distance import JaroWinkler
from scipy import sparse
from scipy.sparse.csgraph import connected_components
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import roc_auc_score
from sklearn.model_selection import GroupKFold

from . import config
from .db import connect

ALPHA, ITERS, HUB_MAX, TOPK = 0.8, 30, 50, 5
W_AUTH, W_DEPLOY = 1.0, 0.7
N_RANDOM_NEG = 5
# Adapter của nhóm này liệt kê program họ DÙNG (vault, sàn của dự án khác), không phải program họ sở hữu
USER_CATEGORIES = {"Risk Curators", "Onchain Capital Allocator", "Yield Aggregator"}
CATEGORY_KEYWORDS = {
    "Dexs": ["swap", "route", "pool", "liquidity", "amm", "clmm", "whirlpool", "position"],
    "Lending": ["borrow", "repay", "liquidat", "obligation", "reserve", "lend"],
    "Derivatives": ["perp", "order", "funding", "margin", "liquidat"],
    "Liquid Staking": ["stake", "unstake", "validator"],
    "Yield": ["vault", "harvest", "strategy"],
    "Yield Aggregator": ["vault", "harvest", "strategy", "rebalance"],
    "Bridge": ["bridge", "message", "vaa", "guardian", "relay"],
    "CDP": ["borrow", "repay", "liquidat", "collateral", "mint"],
}
# Chỉ feature theo cặp (program, dự án). Feature của riêng program (tuổi, số giao dịch, cỡ cụm)
# giống nhau cho mọi ứng viên nên không giúp chọn dự án, chỉ làm mô hình học nhiễu.
FEATURES = ["lp_score", "shares_authority", "shares_deployer", "name_sim", "category_match"]


def name_match(idl: str, names) -> float:
    """1.0 nếu tên này chứa tên kia (ít nhất 4 ký tự); nếu không thì chỉ tính Jaro-Winkler trên 0.92.

    Jaro-Winkler đơn thuần ghép nhầm kiểu tstake ~ trustake, mooar ~ dooar.
    """
    best = 0.0
    for pn in names:
        if not idl or not pn:
            continue
        short, long_ = sorted((idl, pn), key=len)
        if len(short) >= 4 and short in long_:
            return 1.0
        best = max(best, (JaroWinkler.similarity(idl, pn) - 0.92) / 0.08)
    return max(0.0, best)


def norm(s):
    return re.sub(r"[^a-z0-9]", "", (s or "").lower())


def org_of(url, slug):
    host = re.sub(r"^www\.", "", re.sub(r"^https?://", "", url or "").split("/")[0])
    return host or slug


def resolve_seeds(seeds, deep, pnames, org):
    """Chọn nhãn hạt giống đáng tin, dựa trên 'phiếu' của các program dùng chung khoá hoặc ví deploy.

    - Program chỉ một adapter liệt kê, nhưng các program chung khoá đều thuộc dự án khác (>= 2 phiếu,
      dự án liệt kê 0 phiếu): adapter đó chỉ đang DÙNG program -> bỏ nhãn, để mô hình quyết định.
    - Program nhiều adapter liệt kê: chọn dự án nhiều phiếu nhất, hoà thì xét tên IDL; vẫn hoà -> xung đột.
    """
    from collections import Counter
    listed = seeds.groupby("program_id").slug.apply(lambda x: sorted(set(x))).to_dict()
    a_of = dict(zip(deep.program_id, deep.upgrade_authority))
    d_of = dict(zip(deep.program_id, deep.deployer))
    idl_of = dict(zip(deep.program_id, deep.idl_name))
    deg = {"a": deep.upgrade_authority.value_counts(), "d": deep.deployer.value_counts()}

    def keys(p):
        return [(t, k) for t, k in (("a", a_of.get(p)), ("d", d_of.get(p)))
                if isinstance(k, str) and deg[t].get(k, 0) <= HUB_MAX]

    by_key = {}
    for p in listed:
        for k in keys(p):
            by_key.setdefault(k, []).append(p)

    final, conflict, demoted = {}, set(), set()
    for p, sl in listed.items():
        votes = Counter()
        for k in keys(p):
            for q in by_key.get(k, []):
                if q != p:
                    votes.update(listed[q])
        if len(sl) == 1:
            s_ = sl[0]
            top = votes.most_common(1)
            # so theo tổ chức: phiếu của sản phẩm khác cùng tổ chức (cùng tên miền) không tính là "dự án khác"
            org_votes = Counter()
            for k_, v_ in votes.items():
                org_votes[org.get(k_, k_)] += v_
            top = org_votes.most_common(1)
            mine = org.get(s_, s_)
            if top and top[0][0] != mine and top[0][1] >= 2 and top[0][1] > org_votes[mine]:
                demoted.add(p)
            else:
                final[p] = s_
            continue
        idl = norm(idl_of.get(p))
        # Tên IDL khớp tên dự án là bằng chứng sở hữu mạnh hơn số phiếu (bên tích hợp hay liệt kê nhiều program)
        scored = sorted(((name_match(idl, pnames.get(s_, set())), votes[s_]), s_) for s_ in sl)
        if scored[-1][0] > scored[-2][0]:
            final[p] = scored[-1][1]
        else:
            conflict.add(p)
    out = pd.DataFrame([(s_, p) for p, s_ in final.items()], columns=["slug", "program_id"])
    return out, conflict, demoted


def build_graph(deep):
    n = len(deep)
    edges = []
    for col, w in (("upgrade_authority", W_AUTH), ("deployer", W_DEPLOY)):
        s = deep[col]
        deg = s.value_counts()
        for i, k in enumerate(s):
            if isinstance(k, str) and 2 <= deg[k] <= HUB_MAX:
                edges.append((i, f"{col}:{k}", w / math.log(1 + deg[k])))
    keys = {k: j for j, k in enumerate(sorted({e[1] for e in edges}))}
    B = sparse.csr_matrix(([e[2] for e in edges], ([e[0] for e in edges], [keys[e[1]] for e in edges])),
                          shape=(n, max(len(keys), 1)))
    W = (B @ B.T).tolil()
    W.setdiag(0)
    W = W.tocsr()
    d = np.asarray(W.sum(axis=1)).ravel()
    dinv = np.where(d > 0, 1 / np.sqrt(np.maximum(d, 1e-12)), 0)
    S = sparse.diags(dinv) @ W @ sparse.diags(dinv)
    _, comp = connected_components(W > 0, directed=False)
    sizes = np.bincount(comp)[comp]
    return S, sizes


def propagate(S, Y0):
    F = Y0.copy()
    for _ in range(ITERS):
        F = ALPHA * (S @ F) + (1 - ALPHA) * Y0
    return F


def main():
    con = connect()
    deep = con.execute("""
        select x.program_id, x.reason, d.upgrade_authority, m.deployer, m.deploy_time,
               coalesce(m.n_programdata_txs, 0) as n_pd_txs, i.idl_name, i.instructions
        from deep_programs x join programs p using (program_id) join programdata d using (programdata)
        left join program_meta m using (program_id) left join program_idl i using (program_id)
        order by x.program_id""").df()
    protos = con.execute("select slug, name, category, url, tvl_solana from protocols").df()
    seeds = con.execute("""
        select s.slug, s.program_id from seed_programs s join protocols p using (slug)
        where p.category not in (select unnest(?))""", [sorted(USER_CATEGORIES)]).df()
    seeds = seeds[seeds.program_id.isin(deep.program_id)]
    pnames = {s_: {norm(s_), norm(n_)} for s_, n_ in zip(protos.slug, protos.name)}
    org_map = {s_: org_of(u_, s_) for s_, u_ in zip(protos.slug, protos.url)}
    seeds, conflict, demoted = resolve_seeds(seeds, deep, pnames, org_map)

    idx = {p: i for i, p in enumerate(deep.program_id)}
    slugs = list(protos.slug)
    sidx = {s: j for j, s in enumerate(slugs)}
    cat = dict(zip(protos.slug, protos.category))
    seed_label = {idx[p]: sidx[s] for p, s in zip(seeds.program_id, seeds.slug)}

    S, sizes = build_graph(deep)
    n, P = len(deep), len(slugs)
    Y0 = np.zeros((n, P))
    for i, j in seed_label.items():
        Y0[i, j] = 1
    F_full = propagate(S, Y0)

    auth = deep.upgrade_authority.tolist()
    dep = deep.deployer.tolist()
    auth_deg = deep.upgrade_authority.value_counts()
    dep_deg = deep.deployer.value_counts()
    known = {}
    for i, j in seed_label.items():
        known.setdefault(j, set()).add(i)
    now = pd.Timestamp.now(tz="UTC")

    def lp_row(i):
        if i in seed_label:  # ẩn nhãn của chính program này
            Y = Y0.copy()
            Y[i] = 0
            return propagate(S, Y)[i]
        return F_full[i]

    def features(i, j, lp):
        others = known.get(j, set()) - {i}
        a, d = auth[i], dep[i]
        ins = (deep.instructions[i] or "").lower()
        kw = CATEGORY_KEYWORDS.get(cat.get(slugs[j]), [])
        idl = norm(deep.idl_name[i])
        t = deep.deploy_time[i]
        tot = lp.sum()
        return {
            "lp_score": lp[j] / tot if tot > 0 else 0.0,
            "shares_authority": int(isinstance(a, str) and auth_deg.get(a, 0) <= HUB_MAX
                                    and any(auth[q] == a for q in others)),
            "shares_deployer": int(isinstance(d, str) and dep_deg.get(d, 0) <= HUB_MAX
                                   and any(dep[q] == d for q in others)),
            # Jaro-Winkler cho 0.5-0.7 cả với tên không liên quan: chỉ giữ phần trên 0.8
            "name_sim": name_match(idl, pnames[slugs[j]]),
            "has_idl": int(bool(idl)),
            "category_match": int(any(k in ins for k in kw)),
            "cluster_size_log": math.log1p(sizes[i]),
            "age_days": (now - pd.Timestamp(t).tz_localize("UTC")).days if pd.notna(t) else -1,
            "pd_txs_log": math.log1p(deep.n_pd_txs[i]),
        }

    def candidates(i, lp):
        c = set(np.argsort(-lp)[:TOPK][lp[np.argsort(-lp)[:TOPK]] > 1e-9])
        idl = norm(deep.idl_name[i])
        if idl:
            sims = [(name_match(idl, pnames[s_]), j) for j, s_ in enumerate(slugs)]
            c |= {j for v, j in sorted(sims, reverse=True)[:TOPK] if v >= 0.5}
        return c

    # --- tập huấn luyện từ nhãn hạt giống ---
    rows, cand_hit = [], 0
    rng = np.random.default_rng(42)
    for i, y in seed_label.items():
        lp = lp_row(i)
        c = candidates(i, lp)
        cand_hit += y in c
        c |= {y} | set(rng.choice(P, size=min(N_RANDOM_NEG, P), replace=False))
        for j in c:
            rows.append({"i": i, "j": j, "label": int(j == y), "group": y, **features(i, j, lp)})
    train = pd.DataFrame(rows)
    groups = train.group.nunique()
    # Ít nhãn: cây nhỏ, mỗi lá cần nhiều mẫu, và ràng buộc đơn điệu (feature tăng thì xác suất không giảm)
    params = dict(n_estimators=100, learning_rate=0.05, num_leaves=4, min_child_samples=20,
                  monotone_constraints=[1] * len(FEATURES), verbose=-1)
    oof = np.zeros(len(train))
    for tr, te in GroupKFold(n_splits=min(5, groups)).split(train, train.label, train.group):
        m = lgb.LGBMClassifier(**params).fit(train.iloc[tr][FEATURES], train.iloc[tr].label)
        oof[te] = m.predict_proba(train.iloc[te][FEATURES])[:, 1]
    calib = LogisticRegression().fit(oof.reshape(-1, 1), train.label)
    train["prob"] = calib.predict_proba(oof.reshape(-1, 1))[:, 1]
    model = lgb.LGBMClassifier(**params).fit(train[FEATURES], train.label)

    def top1(df, col):
        best = df.loc[df.groupby("i")[col].idxmax()]
        return float((best.label == 1).mean())

    train["lp_only"] = train.lp_score
    train["rule_only"] = train.shares_authority + 0.5 * train.shares_deployer
    multi = {j for j, s_ in known.items() if len(s_) >= 2}
    rec = train[train.group.isin(multi)]
    metrics = {
        "n_seed_programs": len(seed_label), "n_seed_projects": len(known), "n_conflict": len(conflict), "n_demoted": len(demoted),
        "n_deep_programs": n, "candidate_recall": cand_hit / max(len(seed_label), 1),
        "auc_oof": float(roc_auc_score(train.label, oof)) if train.label.nunique() > 1 else None,
        "top1_rule_only": top1(train, "rule_only"),
        "top1_graph_only": top1(train, "lp_only"),
        "top1_model": top1(train, "prob"),
        "n_seed_in_multi_program_projects": int(rec.i.nunique()),
        "top1_model_multi": top1(rec, "prob") if len(rec) else None,
        "top1_rule_multi": top1(rec, "rule_only") if len(rec) else None,
        "importance": dict(zip(FEATURES, map(int, model.feature_importances_))),
    }

    # --- gán nhãn cho các program còn lại ---
    out = []
    for i in range(n):
        pid = deep.program_id[i]
        if i in seed_label:
            out.append((pid, slugs[seed_label[i]], 1.0, "cao", "luat_adapter", "có trong adapter DefiLlama"))
            continue
        lp = F_full[i]
        c = candidates(i, lp)
        if not c:
            out.append((pid, None, 0.0, "unknown", "khong_ung_vien", ""))
            continue
        X = pd.DataFrame([features(i, j, lp) for j in c])
        raw = model.predict_proba(X[FEATURES])[:, 1]
        prob = calib.predict_proba(raw.reshape(-1, 1))[:, 1]
        k = int(np.argmax(prob))
        j, p = list(c)[k], float(prob[k])
        f = X.iloc[k]
        ev = ", ".join(n_ for n_, v in (("chung upgrade authority", f.shares_authority),
                                        ("chung ví deploy", f.shares_deployer),
                                        (f"tên IDL giống {f.name_sim:.2f}", f.name_sim >= 0.75),
                                        (f"lan nhãn {f.lp_score:.2f}", f.lp_score > 0.3)) if v)
        # Mức "cao" của mô hình cần ít nhất 2 tín hiệu độc lập: một khoá chung có thể là khoá DAO dùng cho nhiều tổ chức
        signals = int(f.shares_authority) + int(f.shares_deployer) + int(f.name_sim >= 0.5)
        conf = "cao_mo_hinh" if p >= 0.9 and signals >= 2 else "vua" if p >= 0.6 else "unknown"
        out.append((pid, slugs[j] if p >= 0.6 else None, p, conf, "mo_hinh", ev))
    lab = pd.DataFrame(out, columns=["program_id", "project", "prob", "confidence", "source", "evidence"])
    con.execute("create or replace table program_labels as select * from lab")
    metrics["label_counts"] = lab.confidence.value_counts().to_dict()

    gold_path = config.DATA_DIR / "gold_labels.csv"
    if gold_path.exists():
        g = pd.read_csv(gold_path, encoding="utf-8-sig")
        g = g[g.project_slug.notna() & (g.sure.astype(str).str.lower() == "y")]
        g = g.merge(lab, on="program_id", how="left")
        g["pred"] = g.project.fillna("none")
        org = {s_: re.sub(r"^www\.", "", re.sub(r"^https?://", "", u or "").split("/")[0]) or s_
               for s_, u in zip(protos.slug, protos.url)}
        org["none"] = "none"
        g["org_ok"] = [org.get(a, a) == org.get(b, b) for a, b in zip(g.pred, g.project_slug)]
        hi = g[g.confidence.isin(["cao", "cao_mo_hinh"])]
        mid = g[g.confidence == "vua"]
        rule = g[g.confidence == "cao"]
        mh = g[g.confidence == "cao_mo_hinh"]
        metrics["gold"] = {
            "n_rule": len(rule), "precision_rule": float((rule.pred == rule.project_slug).mean()) if len(rule) else None,
            "precision_rule_org": float(rule.org_ok.mean()) if len(rule) else None,
            "n_model_high": len(mh), "precision_model_high": float((mh.pred == mh.project_slug).mean()) if len(mh) else None,
            "precision_model_high_org": float(mh.org_ok.mean()) if len(mh) else None,
            "precision_high_org": float(hi.org_ok.mean()) if len(hi) else None,
            "n_vua": len(mid),
            "precision_vua": float((mid.pred == mid.project_slug).mean()) if len(mid) else None,
            "precision_vua_org": float(mid.org_ok.mean()) if len(mid) else None,
            "accuracy_top1_org": float(g.org_ok.mean()) if len(g) else None,
            "n": len(g),
            "accuracy_top1": float((g.pred == g.project_slug).mean()) if len(g) else None,
            "n_high": len(hi),
            "precision_high": float((hi.pred == hi.project_slug).mean()) if len(hi) else None,
        }
    (config.DATA_DIR / "metrics.json").write_text(json.dumps(metrics, ensure_ascii=False, indent=2),
                                                  encoding="utf-8")
    print(json.dumps(metrics, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
