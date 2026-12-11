"""Bước 4: gán nhãn program -> dự án. Luật (nhãn hạt giống) + đồ thị (lan nhãn) + LightGBM.

Không tốn credit. Ghi bảng program_labels, local/data/metrics.json và local/data/review_vua.csv.
Feature của program có nhãn hạt giống được tính khi ẩn nhãn của chính nó (out-of-fold).

Nhãn huấn luyện = nhãn adapter DefiLlama (sau khi lọc) + nhãn người đã xác nhận (confirmed_labels.csv).
Vòng xác nhận: điền cột dung (y/n) và du_an_dung trong review_vua.csv, chạy lại step4: các dòng đã điền
được gộp vào confirmed_labels.csv, thành nhãn "cao" và thành dữ liệu huấn luyện cho lần sau.
"""
import json
import math
import os
import re

import lightgbm as lgb
import numpy as np
import pandas as pd
from rapidfuzz.distance import JaroWinkler
from scipy import sparse
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import roc_auc_score
from sklearn.model_selection import GroupKFold

from . import config
from .db import connect
from .semantic import cosine, encode, idl_text

ALPHA, ITERS, HUB_MAX, TOPK = 0.8, 30, 50, 5
W_AUTH, W_DEPLOY, W_SIGNER = 1.0, 0.7, 0.8
CPI_HUB = 30            # program gọi/bị gọi bởi > 30 program khác (router, oracle...) không dùng làm bằng chứng
SLOTS_PER_DAY = 216_000
TARGET_PRECISION = 0.95  # ngưỡng "cao_mo_hinh" chọn sao cho precision ước tính trên tập hạt giống >= 95%
INFRA = {"11111111111111111111111111111111", "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
         "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb", "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL",
         "ComputeBudget111111111111111111111111111111", "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr",
         "Memo1UhkJRfHyvLMcVucJwxXeuD728EqVDDwQDxFMNo", "Stake11111111111111111111111111111111111111",
         "BPFLoaderUpgradeab1e11111111111111111111111", "AddressLookupTab1e1111111111111111111111111",
         "metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s", "SysvarC1ock11111111111111111111111111111111"}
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
# Ràng buộc đơn điệu: 1 = feature tăng thì xác suất không giảm; 0 = để mô hình tự học chiều.
# Bytecode chỉ tính khi hai program có chung khoá/ví (deploy lại cùng đội); bytecode giống mà khác khoá là fork,
# ghi vào cột fork_of chứ không coi là bằng chứng sở hữu. CPI và ngữ nghĩa IDL có thể là tích hợp hoặc fork nên để 0.
MONO = {"lp_score": 1, "shares_authority": 1, "shares_deployer": 1, "shares_upgrade_signer": 1,
        "name_sim": 1, "category_match": 1, "redeploy_sim": 1, "deploy_close": 1, "upgrade_close": 1,
        "cpi_link": 0, "idl_sem": 0, "osec_repo": 1}
FEATURES = list(MONO)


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


def filter_osec(seeds, deep, pnames, org):
    """Nhãn OtterSec chỉ dùng làm hạt giống khi có bằng chứng độc lập.

    Repo GitHub chỉ cho biết code lấy từ đâu: dự án khác deploy nguyên mẫu của LayerZero (OFT) hay MetaDAO
    cũng trỏ về repo của họ. Giữ khi: tên IDL khớp tên dự án, hoặc chung upgrade authority / ví deploy
    (không phải khoá dùng chung quá nhiều) với một program mà adapter DefiLlama gán cho cùng tổ chức.
    Phần còn lại vẫn được dùng qua feature osec_repo.
    """
    adp = seeds[seeds.source != "osec_verify"]
    osec = seeds[seeds.source == "osec_verify"]
    only = osec[~osec.program_id.isin(adp.program_id)]
    a_of = dict(zip(deep.program_id, deep.upgrade_authority))
    d_of = dict(zip(deep.program_id, deep.deployer))
    idl_of = dict(zip(deep.program_id, deep.idl_name))
    deg_a, deg_d = deep.upgrade_authority.value_counts(), deep.deployer.value_counts()
    keys_by_org = {}
    for s_, p_ in zip(adp.slug, adp.program_id):
        for k_, deg in ((a_of.get(p_), deg_a), (d_of.get(p_), deg_d)):
            if isinstance(k_, str) and deg.get(k_, 0) <= HUB_MAX:
                keys_by_org.setdefault(org.get(s_, s_), set()).add(k_)
    keep = set()
    for p_, g in only.groupby("program_id"):
        mine = {k_ for k_, deg in ((a_of.get(p_), deg_a), (d_of.get(p_), deg_d))
                if isinstance(k_, str) and deg.get(k_, 0) <= HUB_MAX}
        idl = norm(idl_of.get(p_))
        if any(name_match(idl, pnames.get(s_, set())) >= 0.5 or mine & keys_by_org.get(org.get(s_, s_), set())
               for s_ in g.slug):
            keep.add(p_)
    out = pd.concat([adp, osec[osec.program_id.isin(adp.program_id) | osec.program_id.isin(keep)]])
    dropped = only[~only.program_id.isin(keep)].groupby("program_id").slug.apply(lambda x: ",".join(sorted(set(x))))
    return out.drop_duplicates(["slug", "program_id"]), keep, dropped


def build_graph(deep, signer_sets=None, signer_deg=None):
    n = len(deep)
    edges = []
    for i, ss in enumerate(signer_sets or []):
        for k in ss:
            if 2 <= signer_deg[k] <= HUB_MAX:
                edges.append((i, f"signer:{k}", W_SIGNER / math.log(1 + signer_deg[k])))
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
    return S


def propagate(S, Y0):
    F = Y0.copy()
    for _ in range(ITERS):
        F = ALPHA * (S @ F) + (1 - ALPHA) * Y0
    return F


def wilson(k, n, z=1.96):
    """Khoảng tin cậy Wilson 95% cho tỷ lệ k/n."""
    if not n:
        return None
    p = k / n
    d = 1 + z * z / n
    c = (p + z * z / (2 * n)) / d
    h = z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / d
    return [round(c - h, 3), round(c + h, 3)]


def load_gold():
    """Tập chuẩn: ưu tiên gold_human.csv (người dán, gộp bằng gold_merge.py); không có thì tập do AI dán
    (gold_ai.csv, hoặc gold_labels.csv cũ). Trả về (DataFrame program_id, project_slug), tên nguồn."""
    for name in ("gold_human.csv", "gold_ai.csv", "gold_labels.csv"):
        path = config.DATA_DIR / name
        if path.exists():
            g = pd.read_csv(path, encoding="utf-8-sig", dtype=str)
            if "sure" in g:
                g = g[g.sure.astype(str).str.lower() == "y"]
            g = g[g.project_slug.notna() & (g.project_slug.str.strip() != "")]
            return g[["program_id", "project_slug"]].drop_duplicates("program_id"), name
    return None, None


def merge_reviews():
    """Gộp các dòng đã điền trong review_vua.csv vào confirmed_labels.csv (program_id, project_slug)."""
    rv, cf = config.DATA_DIR / "review_vua.csv", config.DATA_DIR / "confirmed_labels.csv"
    old = (pd.read_csv(cf, encoding="utf-8-sig", dtype=str) if cf.exists()
           else pd.DataFrame(columns=["program_id", "project_slug"]))
    if rv.exists():
        r = pd.read_csv(rv, encoding="utf-8-sig", dtype=str).fillna("")
        r["dung"] = r.dung.str.strip().str.lower()
        r["project_slug"] = np.where(r.du_an_dung.str.strip() != "", r.du_an_dung.str.strip(),
                                     np.where(r.dung == "y", r.du_doan, ""))
        new = r[r.project_slug != ""][["program_id", "project_slug"]]
        if len(new):
            old = pd.concat([old, new]).drop_duplicates("program_id", keep="last")
            old.to_csv(cf, index=False, encoding="utf-8-sig")
            print(f"gộp {len(new)} dòng đã xác nhận từ review_vua.csv vào confirmed_labels.csv")
    return old.dropna()


ABLATIONS = ("luat", "luat_tailieu", "luat_tailieu_lan", "day_du")


def main(ablation=None, write=True):
    """ablation (C7): 'luat' = chỉ adapter + OtterSec + người xác nhận; 'luat_tailieu' = thêm địa chỉ trong tài liệu
    chính thức; 'luat_tailieu_lan' = thêm lan nhãn đồ thị; 'day_du' (mặc định) = có LightGBM.
    write=False: không ghi bảng hay file, chỉ trả về metrics."""
    ablation = ablation or os.getenv("ABLATION") or "day_du"
    assert ablation in ABLATIONS, ablation
    confirmed = merge_reviews() if write else (pd.read_csv(config.DATA_DIR / "confirmed_labels.csv", encoding="utf-8-sig",
                                                           dtype=str) if (config.DATA_DIR / "confirmed_labels.csv").exists()
                                               else pd.DataFrame(columns=["program_id", "project_slug"]))
    gold_df, gold_source = load_gold()
    gold_ids = set(gold_df.program_id) if gold_df is not None else set()
    leak = confirmed[confirmed.program_id.isin(gold_ids)]
    if len(leak):  # tập chuẩn không được lọt vào dữ liệu huấn luyện
        print(f"bỏ {len(leak)} nhãn xác nhận trùng tập chuẩn (không dùng để huấn luyện)")
        confirmed = confirmed[~confirmed.program_id.isin(gold_ids)]
    con = connect()
    deep = con.execute("""
        select x.program_id, x.reason, d.upgrade_authority, d.last_upgrade_slot, m.deployer, m.deploy_time,
               i.idl_name, i.instructions
        from deep_programs x join programs p using (program_id) join programdata d using (programdata)
        left join program_meta m using (program_id) left join program_idl i using (program_id)
        order by x.program_id""").df()
    protos = con.execute("select slug, name, category, url, tvl_solana, description from protocols").df()
    seeds = con.execute("""
        select s.slug, s.program_id, s.source from seed_programs s join protocols p using (slug)
        where p.category not in (select unnest(?))""", [sorted(USER_CATEGORIES)]).df()
    seeds = seeds[seeds.program_id.isin(deep.program_id)]
    if ablation == "luat":
        seeds = seeds[seeds.source != "luat_tai_lieu"]
    docs_only = set(seeds.groupby("program_id").source.apply(set).loc[lambda x: x == {"luat_tai_lieu"}].index)
    pnames = {s_: {norm(s_), norm(n_)} for s_, n_ in zip(protos.slug, protos.name)}
    org_map = {s_: org_of(u_, s_) for s_, u_ in zip(protos.slug, protos.url)}
    seeds, osec_kept, osec_dropped = filter_osec(seeds, deep, pnames, org_map)
    seeds, conflict, demoted = resolve_seeds(seeds[["slug", "program_id"]], deep, pnames, org_map)
    # Nhãn người xác nhận đè lên nhãn adapter
    bad = confirmed[~confirmed.project_slug.isin(protos.slug)]
    if len(bad):
        print(f"bỏ {len(bad)} dòng xác nhận có slug không nằm trong 100 dự án: {sorted(set(bad.project_slug))[:10]}")
    confirmed = confirmed[confirmed.program_id.isin(deep.program_id) & confirmed.project_slug.isin(protos.slug)]
    confirmed_set = set(confirmed.program_id)
    seeds = pd.concat([seeds[~seeds.program_id.isin(confirmed_set)],
                       confirmed.rename(columns={"project_slug": "slug"})[["slug", "program_id"]]], ignore_index=True)

    idx = {p: i for i, p in enumerate(deep.program_id)}
    slugs = list(protos.slug)
    sidx = {s: j for j, s in enumerate(slugs)}
    cat = dict(zip(protos.slug, protos.category))
    seed_label = {idx[p]: sidx[s] for p, s in zip(seeds.program_id, seeds.slug)}

    n, P = len(deep), len(slugs)

    # --- dữ liệu cho feature mới (bảng rỗng thì feature = 0) ---
    sig_df = con.execute("select program_id, signer from program_upgrade_signers").df()
    signer_sets = [set() for _ in range(n)]
    for p_, k_ in zip(sig_df.program_id, sig_df.signer):
        if p_ in idx:
            signer_sets[idx[p_]].add(k_)
    from collections import Counter
    signer_deg = Counter(k_ for ss in signer_sets for k_ in ss)
    by_signer = {}
    for i_, ss in enumerate(signer_sets):
        for k_ in ss:
            if signer_deg[k_] <= HUB_MAX:
                by_signer.setdefault(k_, set()).add(i_)

    bc = con.execute("select program_id, sha256, minhash from program_bytecode").df()
    M = np.zeros((n, 128), dtype=np.uint64)
    has_bc = np.zeros(n, dtype=bool)
    for p_, mh in zip(bc.program_id, bc.minhash):
        if p_ in idx and mh is not None:
            M[idx[p_]] = np.frombuffer(bytes(mh), dtype=np.uint64)
            has_bc[idx[p_]] = True
    bc_nb = {}  # i -> {q: độ giống} với độ giống >= 0.3
    rows_bc = np.where(has_bc)[0]
    for s0 in range(0, len(rows_bc), 64):
        ch = rows_bc[s0:s0 + 64]
        sim = (M[ch, None, :] == M[None, rows_bc, :]).mean(axis=2)
        for a_, row in zip(ch, sim):
            nb = {int(rows_bc[b_]): float(v) for b_, v in enumerate(row) if v >= 0.3 and rows_bc[b_] != a_}
            if nb:
                bc_nb[int(a_)] = nb

    try:
        vb = con.execute("select program_id, slugs from verified_builds where is_verified and slugs <> ''").df()
    except Exception:
        vb = pd.DataFrame(columns=["program_id", "slugs"])
    osec_slugs = {idx[p_]: {sidx[x] for x in s_.split(",") if x in sidx} for p_, s_ in zip(vb.program_id, vb.slugs)
                  if p_ in idx}

    ce = con.execute("select src, dst, n from cpi_edges").df()
    cpi_w, cpi_deg = {}, Counter()
    for a_, b_, w_ in zip(ce.src, ce.dst, ce.n):
        if a_ in INFRA or b_ in INFRA:
            continue
        cpi_deg[a_] += 1
        cpi_deg[b_] += 1
    for a_, b_, w_ in zip(ce.src, ce.dst, ce.n):
        if a_ in INFRA or b_ in INFRA or cpi_deg[a_] > CPI_HUB or cpi_deg[b_] > CPI_HUB:
            continue
        cpi_w.setdefault(a_, Counter())[b_] += w_
        cpi_w.setdefault(b_, Counter())[a_] += w_
    cpi_nb = {idx[p_]: {idx[q_]: w_ / sum(c_.values()) for q_, w_ in c_.items() if q_ in idx}
              for p_, c_ in cpi_w.items() if p_ in idx}

    has_idl = deep.idl_name.notna().to_numpy()
    texts = [idl_text(a_, b_) for a_, b_ in zip(deep.idl_name, deep.instructions)]
    ptexts = [f"{a_}. {b_}. {c_ or ''}" for a_, b_, c_ in zip(protos.name, protos.category, protos.description)]
    E, sem_method = encode(texts + ptexts)
    E_prog, E_proj = E[:n], E[n:]
    sem_prog = cosine(E_prog, E_prog)  # n x n
    sem_desc = cosine(E_prog, E_proj)  # n x P
    sem_prog[~has_idl] = 0
    sem_prog[:, ~has_idl] = 0
    sem_desc[~has_idl] = 0

    dslot = deep.last_upgrade_slot.astype("float64").to_numpy()
    dt_ = pd.to_datetime(deep.deploy_time)
    dtime = np.where(dt_.isna(), np.nan, dt_.fillna(pd.Timestamp(0)).to_numpy("datetime64[ns]").astype("int64") / 86400e9)

    S = build_graph(deep, signer_sets, signer_deg)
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
        tot = lp.sum()
        ol = list(others)
        sig_i = {k_ for k_ in signer_sets[i] if signer_deg[k_] <= HUB_MAX}
        shares_sig = int(any(sig_i & signer_sets[q] for q in ol))
        same_team = {q for q in ol if (isinstance(a, str) and auth[q] == a) or (isinstance(d, str) and dep[q] == d)
                     or (sig_i & signer_sets[q])}
        bnb = bc_nb.get(i, {})
        cnb = cpi_nb.get(i, {})
        gaps_t = np.abs(dtime[ol] - dtime[i]) if ol else np.array([np.nan])
        gaps_s = np.abs(dslot[ol] - dslot[i]) if ol else np.array([np.nan])
        return {
            "shares_upgrade_signer": shares_sig,
            "osec_repo": int(j in osec_slugs.get(i, ())),
            "redeploy_sim": max((bnb.get(q, 0.0) for q in same_team), default=0.0),
            "cpi_link": sum(cnb.get(q, 0.0) for q in ol),
            "deploy_close": float(np.nanmax(np.exp(-gaps_t / 30))) if np.isfinite(gaps_t).any() else 0.0,
            "upgrade_close": float(np.nanmax(np.exp(-gaps_s / SLOTS_PER_DAY))) if np.isfinite(gaps_s).any() else 0.0,
            "idl_sem": float(max(sem_desc[i, j], max((sem_prog[i, q] for q in ol), default=0.0))),
            "lp_score": lp[j] / tot if tot > 0 else 0.0,
            "shares_authority": int(isinstance(a, str) and auth_deg.get(a, 0) <= HUB_MAX
                                    and any(auth[q] == a for q in others)),
            "shares_deployer": int(isinstance(d, str) and dep_deg.get(d, 0) <= HUB_MAX
                                   and any(dep[q] == d for q in others)),
            "name_sim": name_match(idl, pnames[slugs[j]]),
            "category_match": int(any(k in ins for k in kw)),
        }

    seed_idx = np.array(sorted(seed_label), dtype=int)

    def candidates(i, lp, by_source=False):
        """C3: ứng viên từ hợp của mọi nguồn, mỗi nguồn tối đa TOPK dự án."""
        src = {}
        top = np.argsort(-lp)[:TOPK]
        src["lan_nhan"] = {int(j) for j in top[lp[top] > 1e-9]}
        idl = norm(deep.idl_name[i])
        src["ten_idl"] = set()
        if idl:
            sims = [(name_match(idl, pnames[s_]), j) for j, s_ in enumerate(slugs)]
            src["ten_idl"] = {j for v, j in sorted(sims, reverse=True)[:TOPK] if v >= 0.5}
        src["ngu_nghia_idl"] = set()
        if has_idl[i]:
            src["ngu_nghia_idl"] = {int(j) for j in np.argsort(-sem_desc[i])[:TOPK] if sem_desc[i, j] > 0}
            others = seed_idx[seed_idx != i]
            if len(others):
                near = others[np.argsort(-sem_prog[i, others])[:TOPK]]
                src["ngu_nghia_idl"] |= {seed_label[int(q)] for q in near if sem_prog[i, q] > 0}
        sig_nb = set()
        for k_ in signer_sets[i]:
            sig_nb |= by_signer.get(k_, set())
        for name_, nbs in (("vi_ky", sig_nb), ("bytecode", set(bc_nb.get(i, {}))), ("cpi", set(cpi_nb.get(i, {})))):
            lab_ = [seed_label[q] for q in nbs if q in seed_label and q != i]
            src[name_] = {j for j, _ in Counter(lab_).most_common(TOPK)}
        src["osec"] = set(osec_slugs.get(i, set()))
        if by_source:
            return src
        return set().union(*src.values())

    # --- tập huấn luyện từ nhãn hạt giống ---
    rows, cand_hit = [], 0
    src_hit = Counter()
    rng = np.random.default_rng(42)
    for i, y in seed_label.items():
        lp = lp_row(i)
        by_src = candidates(i, lp, by_source=True)
        c = set().union(*by_src.values())
        cand_hit += y in c
        src_hit.update(k_ for k_, v_ in by_src.items() if y in v_)
        c |= {y} | set(rng.choice(P, size=min(N_RANDOM_NEG, P), replace=False))
        for j in c:
            rows.append({"i": i, "j": j, "label": int(j == y), "group": y, **features(i, j, lp)})
    train = pd.DataFrame(rows)
    groups = train.group.nunique()
    # Ít nhãn: cây nhỏ, mỗi lá cần nhiều mẫu, và ràng buộc đơn điệu (feature tăng thì xác suất không giảm)
    params = dict(n_estimators=100, learning_rate=0.05, num_leaves=4, min_child_samples=20,
                  monotone_constraints=[MONO[f] for f in FEATURES], verbose=-1)
    oof = np.zeros(len(train))
    for tr, te in GroupKFold(n_splits=min(5, groups)).split(train, train.label, train.group):
        m = lgb.LGBMClassifier(**params).fit(train.iloc[tr][FEATURES], train.iloc[tr].label)
        oof[te] = m.predict_proba(train.iloc[te][FEATURES])[:, 1]
    calib = LogisticRegression().fit(oof.reshape(-1, 1), train.label)
    train["prob"] = calib.predict_proba(oof.reshape(-1, 1))[:, 1]
    model = lgb.LGBMClassifier(**params).fit(train[FEATURES], train.label)

    # Ngưỡng cho "cao_mo_hinh": xác suất nhỏ nhất mà các dự đoán top-1 có p >= ngưỡng đạt precision >= 95%.
    # Chỉ đo trên program thuộc dự án có >= 2 program hạt giống: program duy nhất của một dự án, khi ẩn nhãn,
    # không còn program nào cùng dự án để so -> không giống tình huống gán nhãn thật, làm ngưỡng bị kéo lên.
    multi_i = {i for i, y in seed_label.items() if len(known.get(y, ())) >= 2}
    best_oof = train[train.i.isin(multi_i)]
    best_oof = best_oof.loc[best_oof.groupby("i").prob.idxmax()].sort_values("prob", ascending=False)
    prec_at = {f"p>={t}": [int((best_oof.prob >= t).sum()),
                           round(float(best_oof[best_oof.prob >= t].label.mean()), 3) if (best_oof.prob >= t).any() else None]
               for t in (0.6, 0.7, 0.8, 0.85, 0.9)}
    prec = best_oof.label.cumsum().to_numpy() / np.arange(1, len(best_oof) + 1)
    ok = np.where((prec >= TARGET_PRECISION) & (np.arange(1, len(best_oof) + 1) >= 20))[0]
    tau = float(max(0.7, best_oof.prob.to_numpy()[ok[-1]])) if len(ok) else 0.9

    def top1(df, col):
        best = df.loc[df.groupby("i")[col].idxmax()]
        return float((best.label == 1).mean())

    train["lp_only"] = train.lp_score
    train["rule_only"] = train.shares_authority + 0.5 * train.shares_deployer
    multi = {j for j, s_ in known.items() if len(s_) >= 2}
    rec = train[train.group.isin(multi)]
    metrics = {
        "n_seed_programs": len(seed_label), "n_seed_projects": len(known), "n_conflict": len(conflict), "n_demoted": len(demoted),
        "n_osec_seed_kept": len(osec_kept), "n_osec_seed_dropped": len(osec_dropped),
        "n_deep_programs": n, "candidate_recall": cand_hit / max(len(seed_label), 1),
        "candidate_recall_by_source": {k_: round(src_hit[k_] / max(len(seed_label), 1), 3)
                                       for k_ in ("lan_nhan", "ten_idl", "ngu_nghia_idl", "vi_ky", "bytecode", "cpi", "osec")},
        "ablation": ablation, "gold_source": gold_source,
        "auc_oof": float(roc_auc_score(train.label, oof)) if train.label.nunique() > 1 else None,
        "top1_rule_only": top1(train, "rule_only"),
        "top1_graph_only": top1(train, "lp_only"),
        "top1_model": top1(train, "prob"),
        "n_seed_in_multi_program_projects": int(rec.i.nunique()),
        "top1_model_multi": top1(rec, "prob") if len(rec) else None,
        "top1_rule_multi": top1(rec, "rule_only") if len(rec) else None,
        "importance": dict(zip(FEATURES, map(int, model.feature_importances_))),
        "tau_cao_mo_hinh": tau, "oof_multi_precision_at": prec_at, "semantic_method": sem_method, "n_confirmed": len(confirmed_set),
        "coverage": {"bytecode": int(has_bc.sum()), "upgrade_signers": int(sum(bool(s_) for s_ in signer_sets)),
                     "cpi": len(cpi_nb), "idl": int(has_idl.sum())},
    }

    # --- gán nhãn cho các program còn lại ---
    out = []
    for i in range(n):
        pid = deep.program_id[i]
        # fork: bytecode giống >= 0.8 một program đã có nhãn nhưng không chung khoá/ví nào
        fork = None
        for q, v in sorted(bc_nb.get(i, {}).items(), key=lambda x: -x[1]):
            if v < 0.8:
                break
            if q in seed_label and not ((isinstance(auth[i], str) and auth[i] == auth[q])
                                        or (isinstance(dep[i], str) and dep[i] == dep[q])
                                        or (signer_sets[i] & signer_sets[q])):
                fork = f"{slugs[seed_label[q]]} ({v:.2f})"
                break
        if pid in confirmed_set:
            out.append((pid, slugs[seed_label[i]], 1.0, "cao", "xac_nhan", "người xác nhận", fork))
            continue
        if i in seed_label:
            if pid in docs_only:
                out.append((pid, slugs[seed_label[i]], 1.0, "cao", "luat_tai_lieu",
                            "địa chỉ có trong tài liệu chính thức của dự án", fork))
            elif pid in osec_kept:
                out.append((pid, slugs[seed_label[i]], 1.0, "cao", "osec_verify",
                            "repo GitHub đã verify (OtterSec) + chung khoá hoặc tên IDL", fork))
            else:
                out.append((pid, slugs[seed_label[i]], 1.0, "cao", "luat_adapter", "có trong adapter DefiLlama", fork))
            continue
        lp = F_full[i]
        if ablation in ("luat", "luat_tailieu"):
            out.append((pid, None, 0.0, "unknown", "khong_ung_vien", "", fork))
            continue
        if ablation == "luat_tailieu_lan":  # chỉ lan nhãn: nhận dự án có điểm chuẩn hoá >= 0,9
            tot_ = lp.sum()
            j = int(np.argmax(lp))
            share = float(lp[j] / tot_) if tot_ > 0 else 0.0
            out.append((pid, slugs[j] if share >= 0.9 else None, share, "cao_mo_hinh" if share >= 0.9 else "unknown",
                        "lan_nhan", f"lan nhãn {share:.2f}", fork))
            continue
        c = candidates(i, lp)
        if not c:
            out.append((pid, None, 0.0, "unknown", "khong_ung_vien", "", fork))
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
                                        (f"lan nhãn {f.lp_score:.2f}", f.lp_score > 0.3),
                                        ("chung ví ký upgrade", f.shares_upgrade_signer),
                                        (f"deploy lại bytecode {f.redeploy_sim:.2f}", f.redeploy_sim >= 0.5),
                                        (f"CPI {f.cpi_link:.2f}", f.cpi_link >= 0.2),
                                        (f"ngữ nghĩa IDL {f.idl_sem:.2f}", f.idl_sem >= 0.6),
                                        ("repo GitHub đã verify (OtterSec)", f.osec_repo)) if v)
        # Mức "cao" của mô hình cần ít nhất 2 tín hiệu độc lập: một khoá chung có thể là khoá DAO dùng cho nhiều tổ chức
        signals = (int(f.shares_authority) + int(f.shares_deployer) + int(f.shares_upgrade_signer)
                   + int(f.name_sim >= 0.5) + int(f.redeploy_sim >= 0.8) + int(f.cpi_link >= 0.3) + int(f.osec_repo))
        out.append((pid, slugs[j], p, signals, "mo_hinh", ev, fork))  # mức tin cậy xếp sau khi có ngưỡng
    lab = pd.DataFrame(out, columns=["program_id", "project", "prob", "confidence", "source", "evidence", "fork_of"])

    # C4: có tập chuẩn do người dán thì chọn ngưỡng trên chính tập đó; không thì dùng ngưỡng out-of-fold
    tau_source = "oof_hat_giong"
    model_rows = lab.source == "mo_hinh"
    if gold_source == "gold_human.csv":
        gm = lab[model_rows].merge(gold_df, on="program_id")
        gm = gm.assign(ok=gm.project == gm.project_slug).sort_values("prob", ascending=False)
        if len(gm) >= 20:
            prec_g = gm.ok.cumsum().to_numpy() / np.arange(1, len(gm) + 1)
            ok_g = np.where((prec_g >= TARGET_PRECISION) & (np.arange(1, len(gm) + 1) >= 20))[0]
            if len(ok_g):
                tau, tau_source = float(max(0.6, gm.prob.to_numpy()[ok_g[-1]])), "gold_human"
    sig_n = lab.loc[model_rows, "confidence"].astype(int)
    pr = lab.loc[model_rows, "prob"]
    lab.loc[model_rows, "confidence"] = np.where((pr >= tau) & (sig_n >= 2), "cao_mo_hinh",
                                                 np.where(pr >= 0.6, "vua", "unknown"))
    lab.loc[model_rows & (lab.prob < 0.6), "project"] = None
    metrics["tau_cao_mo_hinh"], metrics["tau_source"] = tau, tau_source
    metrics["label_counts"] = lab.confidence.value_counts().to_dict()
    hi_proj = set(lab[lab.confidence.isin(["cao", "cao_mo_hinh"])].project)
    pool_proj = {r[0] for r in con.execute("select slug from stake_pools where slug is not null").fetchall()}
    tvl_ = dict(zip(protos.slug, protos.tvl_solana))
    tvl_all_ = sum(v_ for v_ in tvl_.values() if v_)
    metrics["coverage_tvl"] = sum(tvl_.get(p_) or 0 for p_ in (hi_proj | pool_proj)) / tvl_all_ if tvl_all_ else None
    if write:
        con.execute("create or replace table program_labels as select * from lab")
        # C8: nhãn OtterSec bị loại, để tra tay
        vb = dict(con.execute("select program_id, repo_url from verified_builds").fetchall()) if len(osec_dropped) else {}
        pd.DataFrame({"program_id": osec_dropped.index, "du_an_theo_repo": osec_dropped.values,
                      "repo": [vb.get(p_) for p_ in osec_dropped.index],
                      "solscan": "https://solscan.io/account/" + osec_dropped.index.to_series().values,
                      "dung": "", "ghi_chu": ""}).to_csv(config.DATA_DIR / "osec_dropped.csv", index=False,
                                                         encoding="utf-8-sig")
    metrics["n_fork"] = int(lab.fork_of.notna().sum())

    # Hàng đợi xác nhận: nhãn "vua" của dự án TVL lớn trước
    tvl = dict(zip(protos.slug, protos.tvl_solana))
    rv = lab[(lab.confidence == "vua") & ~lab.program_id.isin(gold_ids)].copy()  # không trùng tập chuẩn
    rv["tvl_du_an"] = rv.project.map(tvl).fillna(0).round(0)
    rv = rv.sort_values(["tvl_du_an", "prob"], ascending=False)
    rv = pd.DataFrame({"program_id": rv.program_id, "du_doan": rv.project, "prob": rv.prob.round(3),
                       "tvl_du_an": rv.tvl_du_an, "bang_chung": rv.evidence, "fork_of": rv.fork_of,
                       "solscan": "https://solscan.io/account/" + rv.program_id, "dung": "", "du_an_dung": "",
                       "bang_chung_link": "", "nguoi_duyet": ""})
    if write:
        rv.to_csv(config.DATA_DIR / "review_vua.csv", index=False, encoding="utf-8-sig")

    if gold_df is not None:
        g = gold_df[~gold_df.program_id.isin(confirmed_set)]  # nhãn đã xác nhận không dùng để chấm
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
            # khoảng tin cậy Wilson 95%
            "ci_rule": wilson(int((rule.pred == rule.project_slug).sum()), len(rule)),
            "ci_model_high": wilson(int((mh.pred == mh.project_slug).sum()), len(mh)),
            "ci_high": wilson(int((hi.pred == hi.project_slug).sum()), len(hi)),
            "ci_vua": wilson(int((mid.pred == mid.project_slug).sum()), len(mid)),
            "ci_top1": wilson(int((g.pred == g.project_slug).sum()), len(g)),
            # recall: program trong tập chuẩn thuộc một dự án mà hệ thống không gán nhãn mức cao
            "recall_high": float(g[g.project_slug != "none"].confidence.isin(["cao", "cao_mo_hinh"]).mean())
            if (g.project_slug != "none").any() else None,
        }
    ag = config.DATA_DIR / "gold_agreement.json"
    if ag.exists():  # độ đồng thuận giữa hai người dán (Cohen's kappa)
        metrics["gold_agreement"] = json.loads(ag.read_text(encoding="utf-8"))
    if write:
        (config.DATA_DIR / "metrics.json").write_text(json.dumps(metrics, ensure_ascii=False, indent=2),
                                                      encoding="utf-8")
        print(json.dumps(metrics, ensure_ascii=False, indent=2))
    return metrics


if __name__ == "__main__":
    main()
