"""Dựng cây yêu cầu khoá (keygraph) cho một địa chỉ authority, từ dữ liệu bước 3 trong DuckDB.

Thứ tự nhận diện một địa chỉ:
1. Authority PDA của Authority Guard -> đường operator (chờ operator_delay) hoặc đường guardian.
   Có ít nhất một guardian Falcon thì đường operator bị chặn (guardian Falcon huỷ được mọi đề xuất của operator).
2. Vault Squads v4 / authority Squads v3 / Goki -> ngưỡng m trên các thành viên (đệ quy: thành viên có thể là
   multisig khác). Squads v4: chỉ thành viên có quyền Vote được đếm, cần một thành viên có quyền Execute;
   config_authority khác mặc định là đường thay thế (đổi được thành viên mà không cần biểu quyết).
3. PDA của SPL Governance -> các ví nạp nhiều phiếu nhất đủ vượt ngưỡng (cộng đồng hoặc council), chờ
   thời gian biểu quyết + hold-up.
4. Ví thường (on-curve) -> một khoá Ed25519.
5. PDA khác -> program điều khiển nó -> upgrade authority của program đó. Program bất biến -> không có khoá.
   Vòng (program tự nâng cấp qua PDA của nó) -> chưa biết: người ký nằm trong logic program.
"""
from solders.pubkey import Pubkey

from .keygraph import DAY, AnyOf, Delay, Key, Never, Threshold, Unknown, cost

MAX_DEPTH = 8
VECTOR_PROGRAM = "vector6ET6FCE7SuVSX4sySruk7LmVKbgrHKfGZMeny"


def _q(con, sql, params=()):
    """Chạy truy vấn; bảng chưa có (fixture, chưa chạy bước đó) -> []. Kiểm tra trước để không làm hỏng
    giao dịch đang mở (DuckDB huỷ cả giao dịch khi một câu lỗi)."""
    import re
    tables = {t.lower() for (t,) in con.execute(
        "select table_name from information_schema.tables").fetchall()}
    for name in re.findall(r"(?:from|join)\s+([a-z_]+)", sql, flags=re.I):
        if name.lower() not in tables:
            return []
    return con.execute(sql, list(params)).fetchall()


def hours(s):
    s = int(s or 0)
    return f"{s / 3600:g} giờ" if s < 3 * DAY else f"{s / DAY:g} ngày"


def _on_curve(a):
    try:
        return Pubkey.from_string(a).is_on_curve()
    except ValueError:
        return False


class Resolver:
    def __init__(self, con):
        self.keys = {r[0]: r[1:] for r in _q(con, "select pubkey, key_type, owner_program, multisig, threshold, "
                                                  "n_members, time_lock_s from keys")}
        self.squads = {r[0]: r[1:] for r in _q(con, "select multisig, threshold, n_members, time_lock_s, members, "
                                                    "config_authority from squads_multisig")}
        self.members = {}
        for ms, m, ini, vote, ex in _q(con, "select multisig, member, can_initiate, can_vote, can_execute "
                                            "from ms_members"):
            self.members.setdefault(ms, []).append((m, bool(vote), bool(ex)))
        self.goki = {r[0]: r[1:] for r in _q(con, "select pda, threshold, n_members, time_lock_s, members "
                                                  "from multisig_other")}
        if not self.goki:
            self.goki = {r[0]: (*r[1:], None) for r in _q(con, "select pda, threshold, n_members, time_lock_s "
                                                               "from multisig_other")}
        self.dao = {r[0]: r[1:] for r in _q(con, "select pda, voting_s, hold_up_s from dao_config")}
        self.dao_power = {r[0]: r[1:] for r in _q(con, "select pda, community_pct, council_pct, community_owners, "
                                                       "council_owners, note from dao_power")}
        self.guards = {r[0]: r[1:] for r in _q(con, "select authority, guard, program, operator, guardians, "
                                                    "guardian_kinds, guardian_threshold, operator_delay, "
                                                    "guardian_delay, mode from guards")}
        self.ctrl = {r[0]: (r[1], r[2]) for r in _q(con, "select pda, controller, method from pda_controllers")}
        self.prog_auth = {}
        for pid, pd_, observed, auth in _q(con, """select p.program_id, p.programdata, d.programdata is not null,
                                                   d.upgrade_authority from programs p
                                                   left join programdata d using (programdata)"""):
            self.prog_auth[pid] = (bool(observed), auth)
        self.names = dict(_q(con, "select program_id, idl_name from program_idl where idl_name is not null"))
        for pid, proj in _q(con, "select program_id, project from program_labels "
                                 "where confidence in ('cao', 'cao_mo_hinh')"):
            self.names.setdefault(pid, proj)
        self._memo = {}
        self._info = {}

    def name(self, pid):
        return self.names.get(pid) or (pid[:6] + "…" if pid else "?")

    # ----- cây yêu cầu -----
    def program_req(self, pid, stack=()):
        observed, auth = self.prog_auth.get(pid, (False, None))
        if not observed:
            return Unknown("missing_controller_programdata")
        if auth is None:
            return Never("immutable_program")
        return self.req(auth, stack)

    def req(self, addr, stack=()):
        if addr in self._memo:
            return self._memo[addr]
        if addr in stack:
            return Unknown("self_governed_program")
        if len(stack) >= MAX_DEPTH:
            return Unknown("controller_depth_limit")
        r, info = self._build(addr, stack + (addr,))
        if not any(isinstance(x, Unknown) and x.reason == "self_governed_program" for x in [r]):
            self._memo[addr] = r
        self._info[addr] = info
        return r

    def info(self, addr):
        if addr not in self._info:
            self.req(addr)
        return self._info.get(addr, {})

    def _build(self, a, stack):
        kt = self.keys.get(a)
        key_type = kt[0] if kt else None
        if key_type == "falcon" or (kt and kt[1] == VECTOR_PROGRAM):
            return Never("falcon_member"), {"structure": "Tài khoản Vector (khoá Falcon-512)", "kind": "falcon"}

        if a in self.guards:
            g, prog, op, gs, kinds, th, op_delay, g_delay, mode = self.guards[a]
            guardians = [x for x in (gs or "").split(",") if x]
            kinds = (kinds or "").split(",")
            g_reqs = tuple(Never("falcon_guardian") if k == "falcon" else self.req(x, stack)
                           for x, k in zip(guardians, kinds))
            n_falcon = sum(1 for k in kinds if k == "falcon")
            op_path = (Never("guard_falcon_cancel") if n_falcon or mode == 1
                       else Delay(self.req(op, stack), op_delay or 0))
            g_path = Delay(Threshold(th or 1, g_reqs), g_delay or 0)
            text = (f"Authority Guard: operator chờ {hours(op_delay)}, {len(guardians)} guardian "
                    f"({n_falcon} Falcon), ngưỡng {th}")
            return AnyOf((op_path, g_path)), {"structure": text, "kind": "guard", "time_lock_seconds": op_delay,
                                             "m": th, "n": len(guardians)}

        ms = kt[2] if kt and key_type in ("squads_v4", "squads_v3") else None
        if ms:
            th, n, tl = kt[3], kt[4], kt[5] or 0
            mem = self.members.get(ms)
            sq = self.squads.get(ms)
            if mem is None and sq and sq[3]:
                mem = [(m, True, True) for m in sq[3].split(",") if m]
            if not mem:
                return Unknown("multisig_members_unknown"), {"structure": f"Squads {th}/{n}, chưa đọc thành viên",
                                                             "kind": "multisig", "m": th, "n": n,
                                                             "time_lock_seconds": tl}
            voters = [(m, ex) for m, vote, ex in mem if vote]
            reqs = tuple(self.req(m, stack) for m, _ in voters)
            executors = tuple(i for i, (_, ex) in enumerate(voters) if ex)
            if not any(ex for _, _, ex in mem):
                return Never("no_executor"), {"structure": "Squads không còn thành viên thực thi", "kind": "multisig"}
            core = Threshold(th or 1, reqs, executors, label=ms)
            if not executors:  # không ai vừa vote vừa execute: phải nắm thêm một người chỉ có quyền execute
                ex_only = tuple(self.req(m, stack) for m, vote, ex in mem if ex and not vote)
                core = Threshold(2, (Threshold(th or 1, reqs, label=ms), AnyOf(ex_only)))
            path = Delay(core, tl)
            text = f"{'Squads v4' if key_type == 'squads_v4' else 'Squads v3'} {th}/{len(voters)}"
            text += f", time lock {hours(tl)}" if tl else ", không time lock"
            ca = sq[4] if sq and key_type == "squads_v4" else None
            if ca:
                path = AnyOf((path, self.req(ca, stack)))
                text += f"; config authority {ca[:6]}… đổi được thành viên"
            return path, {"structure": text, "kind": "multisig", "m": th, "n": len(voters),
                          "time_lock_seconds": tl, "config_authority": ca}

        if a in self.goki:
            th, n, tl, members = self.goki[a]
            if not members:
                return Unknown("multisig_members_unknown"), {"structure": f"Goki {th}/{n}", "kind": "multisig",
                                                             "m": th, "n": n, "time_lock_seconds": tl}
            reqs = tuple(self.req(m, stack) for m in members.split(",") if m)
            return Delay(Threshold(th or 1, reqs), tl or 0), {
                "structure": f"Goki {th}/{n}, chờ tối thiểu {hours(tl)}", "kind": "multisig", "m": th, "n": n,
                "time_lock_seconds": tl}

        if a in self.dao or key_type == "spl_governance":
            voting, hold = self.dao.get(a, (None, None))
            wait = (voting or 0) + (hold or 0)
            p = self.dao_power.get(a)
            paths, parts = [], []
            if p:
                c_pct, k_pct, c_own, k_own, note = p
                for owners, label in ((c_own, "cộng đồng"), (k_own, "council")):
                    if owners:
                        ows = [o for o in owners.split(",") if o]
                        paths.append(Threshold(len(ows), tuple(self.req(o, stack) for o in ows)))
                        parts.append(f"{label} {len(ows)} ví")
                if note and "voter_weight_plugin" in note:
                    paths.append(Unknown("dao_voter_weight_plugin"))
            if not paths:
                paths.append(Unknown("dao_power_unknown"))
            req = AnyOf(tuple(paths))
            req = Delay(req, wait) if voting is not None else req
            text = "DAO SPL Governance" + (": " + ", ".join(parts) if parts else ", chưa đọc phân bố phiếu")
            text += f", chờ {hours(wait)}" if voting is not None else ", chưa đọc thời gian chờ"
            return req, {"structure": text, "kind": "dao", "time_lock_seconds": wait if voting is not None else None}

        if key_type == "wallet" or (key_type is None and _on_curve(a)):
            return Key(a), {"structure": "Ví thường (1 khoá Ed25519)", "kind": "wallet"}

        c = self.ctrl.get(a)
        controller = (c[0] if c else None) or (kt[1] if kt and key_type == "pda_program" else None)
        if c and c[1] == "chua_hoat_dong":
            return Unknown("missing_active_controller"), {"structure": "PDA chưa từng hoạt động", "kind": "pda"}
        if not controller:
            return Unknown("pda_controller_unknown"), {"structure": "PDA chưa tìm được program", "kind": "pda"}
        inner = self.program_req(controller, stack)
        cname = self.name(controller)
        if isinstance(inner, Never):
            return Never("immutable_controller"), {"structure": f"PDA của program bất biến {cname}",
                                                   "kind": "pda", "chain": f"PDA của {cname}"}
        if isinstance(inner, Unknown) and inner.reason == "self_governed_program":
            return inner, {"structure": f"Program tự quản ({cname}): người ký nằm trong logic program",
                           "kind": "pda", "chain": f"PDA của {cname}"}
        auth = self.prog_auth.get(controller, (False, None))[1]
        sub = self.info(auth) if auth else {}
        text = f"PDA của {cname} → " + (sub.get("structure") or "chưa đọc được ProgramData")
        return inner, {"structure": text, "kind": "pda", "chain": f"PDA của {cname}" +
                       (" → " + sub["chain"] if sub.get("chain") else ""),
                       "m": sub.get("m"), "n": sub.get("n"), "time_lock_seconds": sub.get("time_lock_seconds"),
                       "config_authority": sub.get("config_authority")}


def describe_cost(c):
    if c.status == "never":
        return "không có khoá để phá"
    if c.status == "unknown":
        return "chưa biết"
    return f"{len(c.keys)} khoá Ed25519" + (" (cận trên)" if c.partial else "")


__all__ = ["Resolver", "cost", "describe_cost", "hours"]
