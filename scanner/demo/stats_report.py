"""Thống kê cho technical report: đọc DuckDB, ghi local/data/stats.json. 0 credit."""
import json
from datetime import datetime

from . import config
from .db import connect

LST = ("Liquid Staking", "Staking Pool", "Liquid Restaking")
USER = ("Risk Curators", "Onchain Capital Allocator", "Yield Aggregator")


def main():
    con = connect()
    def q(s, *a):
        try:
            return con.execute(s, list(a)).fetchall()
        except Exception as e:  # bảng chưa có
            return f"lỗi: {str(e)[:80]}"

    def one(s, *a):
        r = q(s, *a)
        return r[0] if isinstance(r, list) and r else r
    now = datetime.now()
    covered = """(select project from program_labels where confidence in ('cao', 'cao_mo_hinh')
                  union select slug from stake_pools where slug is not null)"""
    st = {
        "programs": one("select count(*) from programs"),
        "programdata": one("""select count(*), count(*) filter (where upgrade_authority is null) from programdata"""),
        "live_programs_with_pd": one("""select count(*), count(d.upgrade_authority) from programs p
                                         join programdata d using (programdata)"""),
        "protocols": one("select count(*), sum(tvl_solana) from protocols"),
        "seed_by_source": q("select source, count(distinct program_id) from seed_programs group by 1"),
        "deep_by_reason": q("select reason, count(*) from deep_programs group by 1"),
        "deployer_found": one("select count(*) filter (where deployer is not null), count(*) from program_meta "
                              "where program_id in (select program_id from deep_programs)"),
        "idl": one("select count(*) from program_idl where program_id in (select program_id from deep_programs) "
                   "and idl_name is not null"),
        "bytecode": one("select count(*), count(*) - count(distinct sha256) from program_bytecode"),
        "upgrade_signers": one("select count(distinct program_id), count(distinct signer), count(distinct signature) "
                               "from program_upgrade_signers"),
        "cpi": one("select count(*), sum(n) from cpi_edges"),
        "cpi_programs": one("select count(*) from program_tx"),
        "verified": one("select count(*), count(*) filter (where is_verified), "
                        "count(*) filter (where is_verified and slugs <> '') from verified_builds"),
        "mints": one("""select count(*), count(price_usd), count(mint_authority), count(freeze_authority),
                        count(permanent_delegate), count(transfer_hook_program) from mints"""),
        "squads_v4_multisigs": one("select count(*) from squads_multisig"),
        "keys": q("select key_type, count(*) from keys group by 1 order by 2 desc"),
        "pools": q("""select program_name, count(*), count(*) filter (where sol >= 100),
                      sum(value_usd) filter (where sol >= 100), sum(sol) filter (where sol >= 100) from stake_pools
                      group by 1 order by 1"""),
        "pools_match": q("select coalesce(match_source, 'chua_ghep'), count(*) from stake_pools where sol >= 100 group by 1"),
        "sol_price": one("select max(value_usd / sol) from stake_pools where sol > 0"),
        "top_pools": q("select slug, sol, program_name, pool_mint from stake_pools order by sol desc limit 12"),
        "labels": q("select confidence, source, count(*) from program_labels group by 1, 2 order by 1, 2"),
        "coverage_groups": q(f"""select case when category in {LST} then 'staking'
                                            when category in {USER} then 'curator' else 'program' end g,
                                       sum(tvl_solana), sum(tvl_solana) filter (where slug in {covered}), count(*)
                                from protocols group by 1"""),
        "credits_month": one("select sum(credits) from credit_log where year(ts) = ? and month(ts) = ?",
                             now.year, now.month),
    }
    out = config.DATA_DIR / "stats.json"
    old = json.loads(out.read_text(encoding="utf-8")) if out.exists() else {}
    old.update(st)  # giữ "snapshot" và "scores" do step5 ghi
    out.write_text(json.dumps(old, ensure_ascii=False, indent=1, default=str), encoding="utf-8")
    print(f"đã ghi {out}")


if __name__ == "__main__":
    main()
