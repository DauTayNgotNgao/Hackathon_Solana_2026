"""DuckDB cho demo: một file duy nhất trong local/data."""
import duckdb

from . import config

SCHEMA = """
create table if not exists credit_log (ts timestamp, method varchar, credits integer);
create table if not exists programs (
    program_id varchar primary key, programdata varchar, fetched_at timestamp);
create table if not exists programdata (
    programdata varchar primary key, last_upgrade_slot ubigint,
    upgrade_authority varchar, fetched_at timestamp);
create table if not exists protocols (
    slug varchar primary key, name varchar, category varchar, url varchar,
    github varchar, module varchar, tvl_solana double, fetched_at timestamp);
create table if not exists adapter_addresses (
    slug varchar, address varchar, source_file varchar,
    primary key (slug, address));
"""


def connect():
    con = duckdb.connect(str(config.DB_PATH))
    con.execute(SCHEMA)
    return con

EXTRA_SCHEMA = """
create table if not exists address_info (
    address varchar primary key, exists_ boolean, owner varchar, executable boolean, lamports ubigint);
create table if not exists seed_programs (slug varchar, program_id varchar, source varchar,
    primary key (slug, program_id));
create table if not exists deep_programs (program_id varchar primary key, reason varchar);
create table if not exists program_meta (
    program_id varchar primary key, deployer varchar, deploy_time timestamp,
    n_programdata_txs integer, error varchar);
create table if not exists program_idl (
    program_id varchar primary key, idl_name varchar, instructions varchar, n_instructions integer);
create table if not exists keys (
    pubkey varchar primary key, key_type varchar, owner_program varchar,
    multisig varchar, threshold integer, n_members integer, time_lock_s bigint);
create table if not exists squads_multisig (
    multisig varchar primary key, threshold integer, n_members integer, time_lock_s bigint, members varchar);
create table if not exists stake_pools (
    pool varchar primary key, program varchar, program_name varchar, manager varchar, staker varchar,
    validator_list varchar, pool_mint varchar, sol double, value_usd double, slug varchar, match_source varchar);
create table if not exists program_bytecode (
    program_id varchar primary key, upgrade_slot ubigint, size_bytes integer, sha256 varchar, minhash blob);
create table if not exists program_upgrade_signers (
    program_id varchar, signature varchar, slot ubigint, block_time timestamp, signer varchar);
create table if not exists cpi_edges (src varchar, dst varchar, n integer, primary key (src, dst));
create table if not exists program_tx (program_id varchar primary key, n_tx integer);
create table if not exists mints (
    mint varchar primary key, slug varchar, token_program varchar, mint_authority varchar,
    freeze_authority varchar, permanent_delegate varchar, transfer_hook_program varchar,
    supply hugeint, decimals integer, price_usd double, mcap_usd double);
"""
_connect_base = connect


def connect():  # noqa: F811
    con = _connect_base()
    con.execute(EXTRA_SCHEMA)
    con.execute("alter table protocols add column if not exists token_mint varchar")
    con.execute("alter table protocols add column if not exists description varchar")
    con.execute("alter table squads_multisig add column if not exists config_authority varchar")
    con.execute("alter table mints add column if not exists listed_by varchar")
    con.execute("""create table if not exists pda_controllers (
        pda varchar primary key, controller varchar, method varchar, n_tx integer, votes varchar)""")
    con.execute("alter table pda_controllers add column if not exists evidence_sig varchar")
    con.execute("""create table if not exists pda_squads (pda varchar primary key, multisig varchar, vault_index integer)""")
    con.execute("""create table if not exists dao_config (
        pda varchar primary key, governance_program varchar, governance varchar,
        voting_s bigint, hold_up_s bigint, cool_off_s bigint)""")
    con.execute("create table if not exists run_meta (k varchar primary key, v varchar)")
    con.execute(V2_SCHEMA)
    return con


# Scanner v2 (specs/scanner/plan.md mục 2): tài sản đo on-chain, thành viên multisig, DAO, Authority Guard
V2_SCHEMA = """
create table if not exists solscan_log (ts timestamp, endpoint varchar, cu integer);
create table if not exists solscan_cache (k varchar primary key, body varchar, fetched_at timestamp);
create table if not exists prices (
    mint varchar primary key, price_usd double, symbol varchar, decimals integer, source varchar, fetched_at timestamp);
create table if not exists custody (
    owner varchar, mint varchar, amount double, price_usd double, value_usd double, source varchar,
    slug_hint varchar, token_accounts varchar, observed_at timestamp, primary key (owner, mint));
create table if not exists owner_info (
    owner varchar primary key, on_curve boolean, exists_ boolean, account_owner varchar, executable boolean);
create table if not exists pda_candidates (pda varchar primary key, source varchar);
create table if not exists ms_members (
    multisig varchar, member varchar, can_initiate boolean, can_vote boolean, can_execute boolean,
    primary key (multisig, member));
create table if not exists guards (
    authority varchar primary key, guard varchar, program varchar, operator varchar, guardians varchar,
    guardian_kinds varchar, guardian_threshold integer, operator_delay bigint, guardian_delay bigint, mode integer);
create table if not exists dao_power (
    pda varchar primary key, governance varchar, realm varchar, community_pct double, council_pct double,
    community_owners varchar, council_owners varchar, note varchar);
create table if not exists vaults (
    vault varchar primary key, program_id varchar, case_key varchar, owner varchar, mint varchar,
    amount_raw hugeint, decimals integer, price_usd double, value_usd double, method varchar, evidence varchar,
    slot ubigint, observed_at timestamp);
create table if not exists vault_runs (
    program_id varchar primary key, case_key varchar, strategy varchar, n_pools integer, n_vaults integer,
    n_liquid_mints integer, value_usd double, n_excluded_illiquid integer, n_owner_mismatch integer,
    slot_start ubigint, slot_end ubigint, observed_at timestamp, note varchar);
create table if not exists vault_crosscheck (
    program_id varchar, owner varchar, mint varchar, rpc_usd double, solscan_usd double, diff_pct double,
    status varchar, checked_at timestamp, primary key (owner, mint));
create table if not exists program_security (
    program_id varchar primary key, name varchar, project_url varchar, contacts varchar, source_code varchar,
    matched_slug varchar);
create table if not exists program_solscan_label (program_id varchar primary key, label varchar);
"""
