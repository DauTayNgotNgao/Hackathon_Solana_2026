"""Case study của Scanner (kế hoạch sau góp ý mentor): đo sâu Raydium và Orca.

Mỗi program có một cách tìm vault:
- "authority": mọi vault của program do một PDA cố định ký (seeds đã biết). Lấy token account có owner = PDA đó,
  theo từng token thanh khoản (getProgramAccountsV2 trên Token Program, lọc mint + owner).
- "pool": vault ghi trong account pool của program. Đọc account pool (getProgramAccountsV2, dataSlice) để lấy cặp
  (mint, vault), rồi đọc số dư vault. Chủ của vault phải là chính account pool hoặc PDA([pool]) của program.
- "adapter": chỉ dùng token account trong adapter DefiLlama; chủ vault phải được step3j xác nhận do program điều khiển.

Offset lấy từ mã nguồn công khai của từng program (không có discriminator thì offset tính từ byte 0).
"""

CASES = {
    "raydium": {
        "name": "Raydium",
        "slugs": ["raydium-amm"],
        "programs": {
            "675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8": {
                "name": "AMM v4", "strategy": "authority", "seeds": [b"amm authority"]},
            "CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C": {
                "name": "CPMM", "strategy": "authority", "seeds": [b"vault_and_lp_mint_auth_seed"]},
            # PoolState: disc 8, bump 1, amm_config 32, owner 32, token_mint_0 @73, token_mint_1 @105,
            # token_vault_0 @137, token_vault_1 @169
            "CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK": {
                "name": "CLMM", "strategy": "pool", "size": 1544, "pairs": [(73, 137), (105, 169)]},
            "5quBtoiQqxF9Jv6KYKctB59NT3gtJD2Y65kdnB1Uev3h": {"name": "Stable AMM", "strategy": "adapter"},
        },
    },
    "orca": {
        "name": "Orca",
        "slugs": ["orca-dex"],
        "programs": {
            # Whirlpool: disc 8, ... token_mint_a @101, token_vault_a @133, token_mint_b @181, token_vault_b @213
            "whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc": {
                "name": "Whirlpools", "strategy": "pool", "size": 653, "pairs": [(101, 133), (181, 213)]},
            # SPL Token Swap (SDK cũ): version 1, is_initialized 1, bump 1, token_program 32, token_a @35,
            # token_b @67, pool_mint @99, token_a_mint @131, token_b_mint @163
            "9W959DqEETiGZocYWCQPaJ6sBmUzgfxXfqGeTEdp3aQP": {
                "name": "Token Swap V2", "strategy": "pool", "size": 324, "pairs": [(131, 35), (163, 67)]},
            "82yxjeMsvaURa4MbZZ7WZZHfobirZYkH1zF8fmeGtyaQ": {"name": "Aquafarm", "strategy": "adapter"},
        },
    },
}


def case_programs():
    """program_id -> (case key, cấu hình program)."""
    return {pid: (key, cfg) for key, case in CASES.items() for pid, cfg in case["programs"].items()}


def case_of_slug(slug):
    for key, case in CASES.items():
        if slug in case["slugs"]:
            return key
    return None
