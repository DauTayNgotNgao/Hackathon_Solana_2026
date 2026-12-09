"""In tình trạng demo: số bản ghi, credit đã dùng, dung lượng."""
from . import config
from .credits import used_this_month
from .db import connect
from .guards import folder_size_gb


def main():
    con = connect()
    for t in ["protocols", "adapter_addresses", "programs", "programdata", "credit_log"]:
        print(f"{t}: {con.execute(f'select count(*) from {t}').fetchone()[0]}")
    used = used_this_month(con)
    print(f"credit tháng này: {used} / {config.MONTHLY_CREDIT_LIMIT}")
    print(f"dung lượng local: {folder_size_gb(config.LOCAL_DIR):.2f} GB")


if __name__ == "__main__":
    main()
