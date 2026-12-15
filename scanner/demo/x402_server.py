"""Cổng HTTP cục bộ x402 cho truy vấn từ snapshot Scanner."""

import base64
import os
from contextlib import asynccontextmanager

import uvicorn
from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from solders.pubkey import Pubkey
from solders.transaction import VersionedTransaction
from x402 import x402Facilitator
from x402.http import FacilitatorConfig, HTTPFacilitatorClient, PaymentOption
from x402.http.middleware.fastapi import PaymentMiddlewareASGI
from x402.http.types import RouteConfig
from x402.mechanisms.svm import FacilitatorKeypairSigner
from x402.mechanisms.svm.exact import ExactSvmFacilitatorScheme, ExactSvmServerScheme
from x402.schemas import AssetAmount
from x402.schemas.hooks import AbortResult
from x402.server import x402ResourceServer

from .paths import local_dir
from .query_risk import SNAPSHOT_FILE, query_program_risk
from .x402_settings import DEVNET, DEVNET_RPC, HOST, PORT, RISK_PATH, DemoPayment, facilitator_url, load_demo_keypair


def create_app(payment: DemoPayment, facilitator=None) -> FastAPI:
    owns_http_facilitator = facilitator is None and bool(os.environ.get("X402_DEVNET_FACILITATOR_URL"))
    if owns_http_facilitator:
        facilitator = HTTPFacilitatorClient(FacilitatorConfig(url=facilitator_url(), timeout=20))
    elif facilitator is None:
        keypair = load_demo_keypair("X402_DEMO_FEE_PAYER_KEYPAIR", payment.fee_payer)
        signer = FacilitatorKeypairSigner(keypair, rpc_url=DEVNET_RPC)
        facilitator = x402Facilitator()
        facilitator.register([DEVNET], ExactSvmFacilitatorScheme(signer, transaction_versions=[0]))
    resource = x402ResourceServer(facilitator)
    resource.register(DEVNET, ExactSvmServerScheme())

    def check_terms(ctx):
        if ctx.payment_payload.x402_version != 2 or not payment.matches(ctx.requirements):
            return AbortResult(reason="unexpected_demo_terms")
        try:
            raw = base64.b64decode(ctx.payment_payload.payload["transaction"], validate=True)
            tx = VersionedTransaction.from_bytes(raw)
            accounts = [str(key) for key in tx.message.account_keys[:2]]
        except (KeyError, ValueError, TypeError):
            return AbortResult(reason="invalid_demo_transaction")
        if accounts != [payment.fee_payer, payment.payer]:
            return AbortResult(reason="payer_not_demo_wallet")

    def check_payer(ctx):
        if ctx.result.is_valid and ctx.result.payer != payment.payer:
            return AbortResult(reason="payer_not_demo_wallet")

    resource.on_before_verify(check_terms)
    resource.on_after_verify(check_payer)

    @asynccontextmanager
    async def lifespan(_app):
        try:
            yield
        finally:
            if owns_http_facilitator:
                await facilitator.aclose()

    app = FastAPI(lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)
    app.add_middleware(
        PaymentMiddlewareASGI,
        routes={f"GET {RISK_PATH}": RouteConfig(
            accepts=PaymentOption(scheme="exact", pay_to=payment.recipient, network=DEVNET,
                                  price=AssetAmount(amount=payment.amount, asset=payment.mint)),
            mime_type="application/json",
            description="Tra rủi ro upgrade authority trong snapshot Scanner",
        )},
        server=resource,
    )

    @app.middleware("http")
    async def validate_lookup(request: Request, call_next):
        if request.method == "GET" and request.url.path == RISK_PATH:
            try:
                Pubkey.from_string(request.query_params.get("program_id"))
            except (TypeError, ValueError):
                return JSONResponse({"assessment_status": "invalid_input"}, status_code=422)
            if not (local_dir() / "data" / SNAPSHOT_FILE).is_file():
                return JSONResponse({"assessment_status": "missing_snapshot"}, status_code=503)
        return await call_next(request)

    @app.get(RISK_PATH)
    def check_program_risk(program_id: str):
        return JSONResponse(query_program_risk(program_id), headers={"Cache-Control": "no-store"})

    return app


if __name__ == "__main__":
    try:
        app = create_app(DemoPayment.from_env())
    except ValueError as exc:
        raise SystemExit(str(exc)) from None
    uvicorn.run(app, host=HOST, port=PORT, access_log=False)
