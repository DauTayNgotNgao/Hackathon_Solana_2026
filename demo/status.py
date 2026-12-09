"""In tình trạng demo: số bản ghi, credit đã dùng, dung lượng."""
from . import config
from .db import connect
from .guards import folder_size_gb


def main():
    con = connect()
    for t in ["protocols", "adapter_addresses", "programs", "programdata", "credit_log"]:
        print(f"{t}: {con.execute(f'select count(*) from {t}').fetchone()[0]}")
    used = con.execute("select coalesce(sum(credits),0) from credit_log "
                       "where date_trunc('month', ts) = date_trunc('month', now())").fetchone()[0]
    print(f"credit tháng này: {used} / {config.MONTHLY_CREDIT_LIMIT}")
    print(f"dung lượng local: {folder_size_gb(config.LOCAL_DIR):.2f} GB")


if __name__ == "__main__":
    main()
