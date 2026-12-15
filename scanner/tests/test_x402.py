"""Vòng HTTP x402 với khoá tổng hợp và facilitator/RPC mô phỏng."""

import asyncio
import base64
import json
import socket
from importlib.util import find_spec
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest
from unittest.mock import AsyncMock, patch


@unittest.skipUnless(find_spec("x402"), "Cài requirements-x402.txt để chạy test HTTP.")
class TestX402(unittest.TestCase):
    def setUp(self):
        from solders.hash import Hash
        from solders.keypair import Keypair
        from solders.pubkey import Pubkey
        from x402.mechanisms.svm.constants import TOKEN_PROGRAM_ADDRESS

        from demo.x402_settings import DemoPayment

        self.payer, self.sponsor = Keypair(), Keypair()
        self.payment = DemoPayment(str(self.payer.pubkey()), str(Keypair().pubkey()), str(Keypair().pubkey()),
                                   str(self.sponsor.pubkey()), "1")
        self.program = "4vJ9JU1bJJE96FWSJKvHsmmFADCg4gpZQff4P3bkLKi"
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.enterContext(patch.dict("os.environ", {"LOCAL_DIR": temp.name}))
        self.data = Path(temp.name) / "data"
        self.data.mkdir()
        self.snapshot_file = self.data / "program_risk.json"
        self.snapshot_file.write_text(json.dumps({
            "version": 1, "snapshot": {"source": "fixture", "slot": 424242},
            "programs": {self.program: {"authority_type": "upgrade", "assessment_status": "assessed",
                                        "v": 5_000_000, "risk": 5_000_000, "tier": "Vàng"}},
        }), encoding="utf-8")
        mint = SimpleNamespace(owner=Pubkey.from_string(TOKEN_PROGRAM_ADDRESS), data=bytes(44) + b"\x06")
        rpc = SimpleNamespace(get_account_info=lambda _: SimpleNamespace(value=mint),
                              get_latest_blockhash=lambda: SimpleNamespace(value=SimpleNamespace(blockhash=Hash.new_unique())))
        self.enterContext(patch("x402.mechanisms.svm.exact.client.SvmRpcClient", return_value=rpc))
        self.events = []

    def client(self, payer=None):
        from demo.x402_client import make_payment_client

        return make_payment_client(payer or self.payer, self.payment)

    def http(self, *, settles=True):
        import httpx
        from solders.transaction import VersionedTransaction
        from x402.schemas import SettleResponse, SupportedKind, SupportedResponse, VerifyResponse

        from demo.x402_server import create_app
        from demo.x402_settings import DEVNET, HOST, PORT

        def supported():
            return SupportedResponse(kinds=[SupportedKind(
                x402_version=2, scheme="exact", network=DEVNET, extra={"feePayer": self.payment.fee_payer},
            )])

        async def verify(payload, requirements):
            self.events.append("verify")
            self.assertTrue(self.payment.matches(requirements))
            tx = VersionedTransaction.from_bytes(base64.b64decode(payload.payload["transaction"], validate=True))
            self.assertEqual(str(tx.message.account_keys[0]), self.payment.fee_payer)
            return VerifyResponse(is_valid=tx.verify_with_results()[1], payer=str(tx.message.account_keys[1]))

        async def settle(payload, requirements):
            self.events.append("settle")
            self.assertTrue(self.payment.matches(requirements))
            return SettleResponse(success=settles, payer=self.payment.payer, network=DEVNET,
                                  amount=self.payment.amount, transaction=str(self.sponsor.sign_message(b"fixture")))

        fixture = SimpleNamespace(get_supported=supported, verify=verify, settle=settle)
        transport = httpx.ASGITransport(app=create_app(self.payment, facilitator=fixture))
        return httpx.AsyncClient(transport=transport, base_url=f"http://{HOST}:{PORT}")

    def test_payment_required_then_verify_settle_and_return_risk(self):
        from demo.query_risk import query_program_risk
        from demo.x402_client import paid_lookup
        from demo.x402_settings import DEVNET, RISK_PATH

        async def exercise():
            async with self.http() as http:
                unpaid = await http.get(RISK_PATH, params={"program_id": self.program})
                self.assertEqual(unpaid.status_code, 402)
                self.assertIn("PAYMENT-REQUIRED", unpaid.headers)
                self.assertNotIn("risk", unpaid.json())
                self.assertEqual(self.events, [])
                content = await paid_lookup(http, self.client(), self.payment, self.program)
                self.assertEqual(content["network"], DEVNET)
                self.assertEqual(content["result"], query_program_risk(self.program, data_dir=self.data))
            self.assertEqual(self.events, ["verify", "settle"])

        before = self.snapshot_file.read_bytes()
        asyncio.run(exercise())
        self.assertEqual(before, self.snapshot_file.read_bytes())

    def test_wrong_payer_and_failed_settlement_do_not_return_risk(self):
        from solders.keypair import Keypair
        from x402.http import decode_payment_required_header, encode_payment_signature_header

        from demo.x402_settings import RISK_PATH

        async def exercise():
            for payer, calls in ((Keypair(), []), (self.payer, ["verify", "settle"])):
                self.events.clear()
                async with self.http(settles=False) as http:
                    unpaid = await http.get(RISK_PATH, params={"program_id": self.program})
                    required = decode_payment_required_header(unpaid.headers["PAYMENT-REQUIRED"])
                    payload = await self.client(payer).create_payment_payload(required)
                    response = await http.get(unpaid.request.url, headers={
                        "PAYMENT-SIGNATURE": encode_payment_signature_header(payload),
                    })
                self.assertEqual(response.status_code, 402)
                self.assertNotIn("risk", response.json())
                self.assertEqual(self.events, calls)

        asyncio.run(exercise())

    def test_client_does_not_sign_when_terms_differ(self):
        from dataclasses import replace

        from demo.x402_client import paid_lookup

        async def exercise():
            payment_client = AsyncMock()
            async with self.http() as http:
                with self.assertRaisesRegex(ValueError, "không khớp điều khoản"):
                    await paid_lookup(http, payment_client, replace(self.payment, amount="2"), self.program)
            payment_client.create_payment_payload.assert_not_awaited()
            self.assertEqual(self.events, [])

        asyncio.run(exercise())

    def test_loopback_with_sdk_facilitator_and_stub_devnet_rpc(self):
        import httpx
        import uvicorn
        from solders.transaction import VersionedTransaction
        from solders.transaction_status import TransactionConfirmationStatus

        from demo.x402_client import paid_lookup
        from demo.x402_server import create_app
        from demo.x402_settings import HOST

        def simulate(transaction, *, sig_verify, **_):
            self.events.append("simulate")
            self.assertTrue(sig_verify)
            self.assertTrue(all(transaction.verify_with_results()))
            return SimpleNamespace(value=SimpleNamespace(err=None))

        def send(raw, **_):
            self.events.append("send")
            transaction = VersionedTransaction.from_bytes(raw)
            self.assertTrue(all(transaction.verify_with_results()))
            return SimpleNamespace(value=transaction.signatures[0])

        def status(_):
            self.events.append("confirm")
            return SimpleNamespace(value=[SimpleNamespace(
                confirmation_status=TransactionConfirmationStatus.Confirmed, err=None,
            )])

        self.enterContext(patch.dict("os.environ", {"X402_DEVNET_FACILITATOR_URL": ""}))
        self.enterContext(patch("demo.x402_server.load_demo_keypair", return_value=self.sponsor))
        self.enterContext(patch("x402.mechanisms.svm.signers.SvmRpcClient", return_value=SimpleNamespace(
            simulate_transaction=simulate, send_raw_transaction=send, get_signature_statuses=status,
        )))

        async def exercise():
            with socket.socket() as listener:
                listener.bind((HOST, 0))
                port = listener.getsockname()[1]
                server = uvicorn.Server(uvicorn.Config(create_app(self.payment), access_log=False, log_level="warning"))
                task = asyncio.create_task(server.serve(sockets=[listener]))
                try:
                    async with asyncio.timeout(10):
                        while not server.started:
                            if task.done():
                                await task
                                self.fail("Server did not start")
                            await asyncio.sleep(0.01)
                        async with httpx.AsyncClient(base_url=f"http://{HOST}:{port}", trust_env=False) as http:
                            result = await paid_lookup(http, self.client(), self.payment, self.program)
                        self.assertEqual(result["result"]["tier"], "Vàng")
                finally:
                    server.should_exit = True
                    await asyncio.wait_for(task, timeout=5)

        asyncio.run(exercise())
        self.assertEqual(self.events, ["simulate", "simulate", "send", "confirm"])
