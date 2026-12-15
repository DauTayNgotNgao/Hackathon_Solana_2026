"""Thực hiện một lần thanh toán bằng tài khoản demo trên Solana devnet."""

import argparse
import asyncio
import json

import httpx
from solders.keypair import Keypair
from solders.pubkey import Pubkey
from solders.signature import Signature
from x402 import x402Client
from x402.http import (
    decode_payment_required_header,
    decode_payment_response_header,
    encode_payment_signature_header,
)
from x402.mechanisms.svm import KeypairSigner
from x402.mechanisms.svm.exact import ExactSvmClientScheme

from .x402_settings import DEVNET, DEVNET_RPC, HOST, PORT, RISK_PATH, DemoPayment, load_demo_keypair


def make_payment_client(keypair: Keypair, payment: DemoPayment) -> x402Client:
    client = x402Client()
    client.register(DEVNET, ExactSvmClientScheme(signer=KeypairSigner(keypair), rpc_url=DEVNET_RPC))
    client.set_spend_controls({"allowed_assets": [{
        "network": DEVNET, "asset": payment.mint, "max_amount_per_payment": payment.amount,
    }]})
    return client


async def paid_lookup(http: httpx.AsyncClient, client: x402Client, payment: DemoPayment, program_id: str) -> dict:
    Pubkey.from_string(program_id)
    first = await http.get(RISK_PATH, params={"program_id": program_id})
    if first.status_code != 402 or "PAYMENT-REQUIRED" not in first.headers:
        raise ValueError(f"Chờ HTTP 402 với PAYMENT-REQUIRED, nhận HTTP {first.status_code}.")
    required = decode_payment_required_header(first.headers["PAYMENT-REQUIRED"])
    if (required.x402_version != 2 or required.resource is None or required.resource.url != str(first.request.url)
            or len(required.accepts) != 1 or not payment.matches(required.accepts[0])):
        raise ValueError("Yêu cầu thanh toán không khớp điều khoản demo devnet.")

    payload = await client.create_payment_payload(required)
    response = await http.get(first.request.url, headers={"PAYMENT-SIGNATURE": encode_payment_signature_header(payload)})
    if response.status_code != 200 or "PAYMENT-RESPONSE" not in response.headers:
        raise ValueError(f"Thanh toán chưa thành công. HTTP {response.status_code}.")
    receipt = decode_payment_response_header(response.headers["PAYMENT-RESPONSE"])
    if (not receipt.success or receipt.network != DEVNET or receipt.payer != payment.payer
            or (receipt.amount is not None and receipt.amount != payment.amount)):
        raise ValueError("Biên nhận không khớp giao dịch demo devnet.")
    signature = str(Signature.from_string(receipt.transaction))
    return {"network": DEVNET, "transaction": signature, "result": response.json()}


async def run(program_id: str):
    payment = DemoPayment.from_env()
    keypair = load_demo_keypair("X402_DEMO_PAYER_KEYPAIR", payment.payer)
    client = make_payment_client(keypair, payment)
    async with httpx.AsyncClient(base_url=f"http://{HOST}:{PORT}", timeout=45, trust_env=False) as http:
        result = await paid_lookup(http, client, payment, program_id)
    print(json.dumps(result, ensure_ascii=False, indent=2, allow_nan=False))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("program_id", metavar="PROGRAM_ID")
    args = parser.parse_args()
    try:
        asyncio.run(run(args.program_id))
    except (ValueError, httpx.HTTPError) as exc:
        raise SystemExit(str(exc)) from None


if __name__ == "__main__":
    main()
