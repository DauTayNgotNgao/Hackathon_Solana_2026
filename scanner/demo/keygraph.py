"""Mô hình khoá Ed25519: muốn dùng một quyền thì kẻ tấn công lượng tử phải phá những khoá nào.

Không gọi mạng, không đọc DB: chỉ nhận cây yêu cầu (Req) và tập tài sản, nên test được hoàn toàn.

Cây yêu cầu
- Key(pubkey): một ví Ed25519. Phá được bằng Shor.
- Threshold(m, children): cần m trong số các nhánh con (multisig, DAO, guardian). `executors` là chỉ số các
  thành viên có quyền thực thi (Squads v4); khi khác rỗng phải có ít nhất một thành viên như vậy.
- AnyOf(children): nhánh nào đủ cũng được (vd. multisig hoặc config_authority của nó).
- Delay(child, s): phải chờ s giây sau khi có chữ ký (time lock, thời gian biểu quyết DAO).
- Never(reason): không có đường khoá: program bất biến, guardian Falcon, PDA của program bất biến.
- Unknown(reason): chưa đọc được (thiếu dữ liệu). Không bao giờ coi là an toàn.

Chi phí của một yêu cầu khi đã phá sẵn tập khoá `broken`: tập khoá Ed25519 nhỏ nhất (theo cách chọn tham lam)
cần nắm. q = số khoá trong tập đó khi broken rỗng.
"""
from dataclasses import dataclass, field
from itertools import combinations

DAY = 86_400


@dataclass(frozen=True)
class Key:
    pubkey: str


@dataclass(frozen=True)
class Threshold:
    m: int
    children: tuple
    executors: tuple = ()
    label: str = ""


@dataclass(frozen=True)
class AnyOf:
    children: tuple


@dataclass(frozen=True)
class Delay:
    child: object
    seconds: int


@dataclass(frozen=True)
class Never:
    reason: str


@dataclass(frozen=True)
class Unknown:
    reason: str


@dataclass(frozen=True)
class Cost:
    """status: 'ok' (keys là tập khoá cần nắm), 'never' (không có đường khoá), 'unknown'."""
    status: str
    keys: frozenset = frozenset()
    delay: int = 0
    reasons: tuple = ()
    partial: bool = False  # có nhánh chưa biết: q là cận trên

    def n(self, broken=frozenset()):
        return len(self.keys - broken) if self.status == "ok" else None


NEVER = Cost("never")


def _merge_reasons(costs):
    out = []
    for c in costs:
        for r in c.reasons:
            if r not in out:
                out.append(r)
    return tuple(out)


def cost(req, broken=frozenset()) -> Cost:
    if isinstance(req, Key):
        return Cost("ok", frozenset([req.pubkey]))
    if isinstance(req, Never):
        return Cost("never", reasons=(req.reason,))
    if isinstance(req, Unknown):
        return Cost("unknown", reasons=(req.reason,))
    if isinstance(req, Delay):
        c = cost(req.child, broken)
        return Cost(c.status, c.keys, c.delay + max(int(req.seconds or 0), 0), c.reasons, c.partial)
    if isinstance(req, AnyOf):
        cs = [cost(ch, broken) for ch in req.children]
        ok = [c for c in cs if c.status == "ok"]
        unknown = [c for c in cs if c.status == "unknown"]
        if ok:
            best = min(ok, key=lambda c: (c.n(broken), c.delay, len(c.keys)))
            return Cost("ok", best.keys, best.delay, _merge_reasons(unknown), best.partial or bool(unknown))
        if unknown:
            return Cost("unknown", reasons=_merge_reasons(unknown))
        return Cost("never", reasons=_merge_reasons(cs))
    if isinstance(req, Threshold):
        return _threshold(req, broken)
    raise TypeError(f"không hiểu yêu cầu {req!r}")


def _pick(cands, m, covered):
    """Chọn m nhánh (chỉ số, Cost) sao cho hợp các tập khoá mới là nhỏ nhất, theo cách tham lam."""
    chosen, keys = [], set(covered)
    rest = list(cands)
    for _ in range(m):
        if not rest:
            return None
        i, c = min(rest, key=lambda ic: (len(ic[1].keys - keys), ic[1].delay, ic[0]))
        rest.remove((i, c))
        chosen.append((i, c))
        keys |= c.keys
    return chosen


def _threshold(req, broken):
    cs = [cost(ch, broken) for ch in req.children]
    ok = [(i, c) for i, c in enumerate(cs) if c.status == "ok"]
    unknown = [c for c in cs if c.status == "unknown"]
    m = max(int(req.m or 0), 1)
    if len(ok) < m:
        if len(ok) + len(unknown) >= m:
            return Cost("unknown", reasons=_merge_reasons(unknown) or ("threshold_unknown",))
        return Cost("never", reasons=_merge_reasons(cs) or ("threshold_unreachable",))
    options = [_pick(ok, m, broken)]
    ex = set(req.executors)
    if ex and not any(i in ex for i, _ in options[0]):
        ok_ex = [(i, c) for i, c in ok if i in ex]
        if not ok_ex:
            return Cost("never", reasons=("no_executor",))
        for e in ok_ex:  # bắt buộc một người thực thi, chọn m - 1 còn lại
            others = _pick([ic for ic in ok if ic[0] != e[0]], m - 1, set(broken) | e[1].keys)
            if others is not None:
                options.append([e] + others)
            else:  # không đủ người khác: thêm người thực thi ngoài ngưỡng
                options.append(options[0] + [e])
        options = options[1:]
    best = min(options, key=lambda ch: (len(frozenset().union(*(c.keys for _, c in ch)) - broken),
                                        max(c.delay for _, c in ch)))
    keys = frozenset().union(*(c.keys for _, c in best))
    delay = max(c.delay for _, c in best)
    partial = any(c.partial for _, c in best) or bool(unknown)
    return Cost("ok", keys, delay, _merge_reasons(unknown), partial)


def satisfied(req, broken) -> bool:
    c = cost(req, broken)
    return c.status == "ok" and c.keys <= broken


# ---------- Tài sản và đường cong phơi nhiễm ----------

@dataclass
class Row:
    """Một quyền: yêu cầu khoá + các tài sản dùng được khi nắm quyền đó."""
    req: object
    assets: frozenset
    weight: float = 1.0  # k_power
    meta: dict = field(default_factory=dict)


def value_of(assets, values, weights=None):
    return sum(values.get(a) or 0.0 for a in assets)


def seized(rows, broken, values):
    """Tài sản lấy được khi đã phá tập khoá `broken` (mỗi tài sản tính một lần)."""
    got = set()
    for r in rows:
        if r.assets and satisfied(r.req, broken):
            got |= r.assets
    return got, value_of(got, values)


def exposure_curve(rows, values, max_k=10, exact_pool=(30, 15)):
    """S(k): giá trị lớn nhất lấy được khi phá k khoá Ed25519, k = 0..max_k.

    k = 1 tính chính xác; k = 2, 3 chính xác khi số khoá ứng viên nhỏ (exact_pool); còn lại tham lam
    (giá trị thêm / số khoá thêm), nên với k lớn S(k) là cận dưới. Trả về (curve, order) với order là
    danh sách khoá theo thứ tự tham lam."""
    rows = [r for r in rows if r.assets and cost(r.req).status == "ok"]
    curve = [0.0] * (max_k + 1)
    if not rows:
        return curve, []
    # tham lam
    broken, got, order = set(), set(), []
    best_at = {0: 0.0}
    while True:
        pick, pick_score = None, None
        for r in rows:
            gain_assets = r.assets - got
            if not gain_assets:
                continue
            c = cost(r.req, frozenset(broken))
            new = c.keys - broken
            gain = value_of(gain_assets, values)
            score = (gain / max(len(new), 1e-9), -len(new))
            if pick_score is None or score > pick_score:
                pick, pick_score = new, score
        if pick is None:
            break
        for k in sorted(pick):
            if k not in broken:
                order.append(k)
        broken |= pick
        got, val = seized(rows, frozenset(broken), values)
        best_at[len(broken)] = max(best_at.get(len(broken), 0.0), val)
    # chính xác cho k nhỏ
    cands = sorted({k for r in rows for k in cost(r.req).keys})
    for k, limit in ((1, None), (2, exact_pool[0]), (3, exact_pool[1])):
        if k > max_k or (limit is not None and len(cands) > limit):
            continue
        for combo in combinations(cands, k):
            best_at[k] = max(best_at.get(k, 0.0), seized(rows, frozenset(combo), values)[1])
    running = 0.0
    for k in range(max_k + 1):
        running = max(running, max((v for kk, v in best_at.items() if kk <= k), default=0.0))
        curve[k] = running
    return curve, order


def keys_needed(curve, target):
    """Số khoá nhỏ nhất để S(k) >= target (None nếu trong phạm vi đường cong không đạt)."""
    if target <= 0:
        return 0
    for k, v in enumerate(curve):
        if v >= target - 1e-6:
            return k
    return None


def single_key_values(rows, values):
    """Mỗi khoá Ed25519 một mình lấy được bao nhiêu (dict pubkey -> (giá trị, tập tài sản))."""
    out, index = {}, {}
    for r in rows:
        if r.assets and cost(r.req).status == "ok":
            for k in leaf_keys(r.req):
                index.setdefault(k, []).append(r)
    for k, rs in index.items():
        got, val = seized(rs, frozenset([k]), values)
        out[k] = (val, got)
    return out


# ---------- Điểm và hạng ----------

RED, AMBER = 1_000_000, 10_000
TIERS = ("Đỏ", "Vàng", "Thấp")


def risk_score(v, q, k_power=1.0, k_pq=1.0, k_active=1.0):
    """Risk = V · k_power · k_pq · k_active / q: giá trị kẻ tấn công lấy được trên mỗi khoá Ed25519 phải phá."""
    if v is None:
        return None
    if k_pq == 0 or k_active == 0:
        return 0.0
    if not q:
        return None
    return float(v) * k_power * k_pq * k_active / q


def tier(risk, delay_s=0, status="ok"):
    if status == "never":
        return "Thấp"
    if risk is None:
        return "Chưa xác định"
    level = 0 if risk >= RED else 1 if risk >= AMBER else 2
    if (delay_s or 0) >= DAY:
        level = min(level + 1, 2)  # đủ thời gian để người dùng rút tiền trước khi lệnh có hiệu lực
    return TIERS[level]


def leaf_keys(req):
    """Mọi khoá Ed25519 xuất hiện trong cây (kể cả thành viên không nằm trong tập rẻ nhất)."""
    if isinstance(req, Key):
        return {req.pubkey}
    if isinstance(req, (Threshold, AnyOf)):
        return set().union(*(leaf_keys(c) for c in req.children)) if req.children else set()
    if isinstance(req, Delay):
        return leaf_keys(req.child)
    return set()


def has_pq(req):
    """Trong cây có người ký hậu lượng tử (guardian / thành viên Falcon) không."""
    if isinstance(req, Never):
        return req.reason in ("falcon_guardian", "guard_falcon_cancel", "falcon_member")
    if isinstance(req, (Threshold, AnyOf)):
        return any(has_pq(c) for c in req.children)
    if isinstance(req, Delay):
        return has_pq(req.child)
    return False
