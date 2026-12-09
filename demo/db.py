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
