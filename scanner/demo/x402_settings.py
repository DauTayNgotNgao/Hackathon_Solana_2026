"""Điều khoản thanh toán demo dùng chung cho cổng HTTP và client."""

import os
from dataclasses import dataclass
from pathlib import Path
from urllib.parse import urlsplit

from solders.keypair import Keypair
from solders.pubkey import Pubkey

from .paths import ROOT

DEVNET = "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1"
DEVNET_RPC = "https://api.devnet.solana.com"
RISK_PATH = "/check_program_risk"
HOST, PORT = "127.0.0.1", 4021


def required_env(name: str) -> str:
    value = os.environ.get(name, "").strip()
    if not value:
        raise ValueError(f"Thiếu cấu hình {name}.")
    return value


def public_address(name: str) -> str:
    try:
        return str(Pubkey.from_string(required_env(name)))
    except ValueError:
        raise ValueError(f"{name} phải là địa chỉ công khai Solana hợp lệ.") from None


def load_demo_keypair(name: str, address: str) -> Keypair:
    path = Path(required_env(name)).resolve()
    if path.is_relative_to((ROOT / "local" / "secrets").resolve()):
        raise ValueError("Chọn file keypair demo tách biệt với local/secrets của Scanner.")
    try:
        keypair = Keypair.from_json(path.read_text(encoding="utf-8-sig"))
    except (ValueError, OSError):
        raise ValueError(f"Không đọc được keypair demo từ {name}.") from None
    if str(keypair.pubkey()) != address:
        raise ValueError(f"Keypair trong {name} không khớp địa chỉ demo đã cấu hình.")
    return keypair


@dataclass(frozen=True)
class DemoPayment:
    payer: str
    recipient: str
    mint: str
    fee_payer: str
    amount: str

    @classmethod
    def from_env(cls) -> "DemoPayment":
        try:
            amount = int(required_env("X402_DEMO_AMOUNT_ATOMIC"))
        except ValueError:
            raise ValueError("X402_DEMO_AMOUNT_ATOMIC phải là số nguyên dương theo đơn vị nhỏ nhất.") from None
        if not 0 < amount <= 2**64 - 1:
            raise ValueError("X402_DEMO_AMOUNT_ATOMIC nằm ngoài khoảng hợp lệ của SPL Token.")
        payment = cls(public_address("X402_DEMO_PAYER"), public_address("X402_DEMO_RECIPIENT"),
                      public_address("X402_DEMO_MINT"), public_address("X402_DEMO_FEE_PAYER"), str(amount))
        if payment.payer in {payment.recipient, payment.fee_payer}:
            raise ValueError("Dùng ví trả token demo khác với ví nhận và ví trả phí.")
        return payment

    def matches(self, requirements) -> bool:
        extra = requirements.extra or {}
        return (
            requirements.scheme == "exact"
            and requirements.network == DEVNET
            and requirements.pay_to == self.recipient
            and requirements.asset == self.mint
            and requirements.amount == self.amount
            and extra.get("feePayer") == self.fee_payer
            and set(extra) <= {"feePayer", "transactionVersions", "recentBlockhash", "lastValidBlockHeight"}
        )


def facilitator_url() -> str:
    url = required_env("X402_DEVNET_FACILITATOR_URL")
    parts = urlsplit(url)
    is_loopback = parts.hostname in {"127.0.0.1", "::1", "localhost"}
    if (not parts.hostname or parts.username is not None or parts.query or parts.fragment
            or not (parts.scheme == "https" or (is_loopback and parts.scheme == "http"))):
        raise ValueError("X402_DEVNET_FACILITATOR_URL phải dùng HTTPS hoặc HTTP loopback, không kèm thông tin đăng nhập.")
    return url
