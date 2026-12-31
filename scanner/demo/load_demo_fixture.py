"""Nạp ảnh chụp upgrade authority tổng hợp vào LOCAL_DIR riêng, hoàn toàn offline."""

import json
import os
from pathlib import Path
from tempfile import NamedTemporaryFile

import duckdb
from solders.pubkey import Pubkey

from .paths import ROOT
from .solana_layout import LOADER

SOURCE = "fixture"
SNAPSHOT_ID = "upgrade-fixture-v1"
SNAPSHOT_SLOT = 424_242
SNAPSHOT_TIME = "2026-12-12T00:00:00"
USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"
CASES = (
    ("fixture-upgrade-a", "Fixture A", 5_000_000),
    ("fixture-upgrade-b", "Fixture B", None),
)


def fixture_dir():
    configured = os.environ.get("LOCAL_DIR")
    if not configured or not Path(configured).is_absolute():
        raise SystemExit("Đặt LOCAL_DIR thành đường dẫn tuyệt đối tới thư mục fixture riêng.")

    local_dir = Path(configured).resolve()
    repo_local = (ROOT / "local").resolve()
    secrets = local_dir / "secrets"
    if local_dir.is_relative_to(repo_local) or secrets.exists() or secrets.is_symlink():
        raise SystemExit("Từ chối nạp fixture vào thư mục dữ liệu vận hành.")

    db_path = local_dir / "data" / "demo.duckdb"
    for path in (db_path.parent, db_path, local_dir / "logs"):
        if path.is_symlink() or path.resolve() != path:
            raise SystemExit("Từ chối nạp fixture qua đường dẫn chuyển hướng.")

    if db_path.is_file():
        try:
            with duckdb.connect(str(db_path), read_only=True) as con:
                marker = dict(con.execute(
                    "select k, v from run_meta where k in ('source', 'snapshot_id')"
                ).fetchall())
        except duckdb.Error:
            marker = {}
        if marker != {"source": SOURCE, "snapshot_id": SNAPSHOT_ID}:
            raise SystemExit("Từ chối ghi vào DuckDB thiếu metadata của fixture này.")
    elif local_dir.exists() and (not local_dir.is_dir() or any(local_dir.iterdir())):
        raise SystemExit("Lần đầu nạp fixture cần LOCAL_DIR trống.")
    return local_dir


def sample_pubkey(number):
    return Pubkey.from_bytes(bytes([number]) * 32)


def seed(con):
    from .step3c_keys import SQUADS_V4, vault_pda

    multisig = str(sample_pubkey(3))
    members = ",".join(str(sample_pubkey(number)) for number in range(4, 9))
    threshold, n_members, time_lock_s = 3, 5, 86_400

    con.execute("""
        create table if not exists program_labels (
            program_id varchar primary key, project varchar, prob double, confidence varchar,
            source varchar, evidence varchar, fork_of varchar
        )
    """)
    con.execute("""
        insert or replace into squads_multisig
            (multisig, threshold, n_members, time_lock_s, members, config_authority)
        values (?, ?, ?, ?, ?, null)
    """, [multisig, threshold, n_members, time_lock_s, members])

    for member in members.split(","):  # step3c phân loại cả thành viên multisig
        con.execute("insert or replace into keys values (?, 'wallet', null, null, 1, 1, 0)", [member])

    program_ids = []
    for number, (slug, name, tvl) in enumerate(CASES, start=1):
        program = sample_pubkey(number)
        program_id = str(program)
        programdata, _ = Pubkey.find_program_address([bytes(program)], Pubkey.from_string(LOADER))
        authority = vault_pda(multisig, number - 1)
        con.execute("insert or replace into protocols (slug, name, tvl_solana, fetched_at) values (?, ?, ?, ?)",
                    [slug, name, tvl, SNAPSHOT_TIME])
        con.execute("insert or replace into programs values (?, ?, ?)", [program_id, str(programdata), SNAPSHOT_TIME])
        con.execute("insert or replace into programdata values (?, ?, ?, ?)",
                    [str(programdata), SNAPSHOT_SLOT, authority, SNAPSHOT_TIME])
        con.execute("insert or replace into keys values (?, 'squads_v4', ?, ?, ?, ?, ?)",
                    [authority, SQUADS_V4, multisig, threshold, n_members, time_lock_s])
        con.execute("insert or replace into program_labels values (?, ?, 1.0, 'cao', ?, ?, null)",
                    [program_id, slug, SOURCE, f"Dữ liệu tổng hợp {SNAPSHOT_ID}"])
        program_ids.append(program_id)
        if tvl is not None:  # vault của program: PDA do program điều khiển giữ đúng bằng TVL mẫu (v2: V đo on-chain)
            vault = str(sample_pubkey(20 + number))
            con.execute("insert or replace into custody values (?, ?, ?, 1.0, ?, ?, ?, null, ?)",
                        [vault, USDC, float(tvl), float(tvl), SOURCE, slug, SNAPSHOT_TIME])
            con.execute("""insert or replace into pda_controllers (pda, controller, method, n_tx, votes, evidence_sig)
                           values (?, ?, 'owner', 0, '', null)""", [vault, program_id])

    con.executemany("insert or replace into run_meta values (?, ?)", [
        ("source", SOURCE), ("snapshot_id", SNAPSHOT_ID),
        ("programdata_slot", str(SNAPSHOT_SLOT)), ("programdata_time", SNAPSHOT_TIME),
        ("custody_time", SNAPSHOT_TIME),
    ])
    return program_ids


def main():
    local_dir = fixture_dir()
    # config đọc .env và tạo thư mục khi import. Kiểm tra đích trước.
    from . import config
    from .db import connect

    if config.LOCAL_DIR.resolve() != local_dir:
        raise SystemExit("LOCAL_DIR đã được cấu hình cho phiên Python khác. Hãy chạy lại bằng python -m.")

    with connect() as con:
        con.begin()
        program_ids = seed(con)
        con.commit()

        # Chỉ cung cấp các trường step 5 đọc. Đây là metrics mẫu, không chạy ML.
        metrics = {
            "source": SOURCE,
            "snapshot_id": SNAPSHOT_ID,
            "n_deep_programs": 0,
            "n_seed_programs": len(CASES),
            "n_seed_projects": len(CASES),
            "candidate_recall": 0.0,
            "label_counts": {"cao": len(CASES)},
            "importance": {},
        }
        with NamedTemporaryFile(mode="w", encoding="utf-8", dir=config.DATA_DIR,
                                delete=True, delete_on_close=False) as output:
            json.dump(metrics, output, indent=2)
            output.close()
            Path(output.name).replace(config.DATA_DIR / "metrics.json")

    print(f"source={SOURCE}, snapshot_id={SNAPSHOT_ID}, slot={SNAPSHOT_SLOT}, time={SNAPSHOT_TIME}")
    for (_, name, _), program_id in zip(CASES, program_ids):
        print(f"{name}: {program_id}")


if __name__ == "__main__":
    main()
