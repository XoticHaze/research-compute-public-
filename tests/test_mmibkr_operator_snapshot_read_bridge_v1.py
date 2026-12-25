from __future__ import annotations

import base64
import hashlib
import json
from pathlib import Path
import tempfile
import subprocess
import sys
import unittest

from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import x25519
from cryptography.hazmat.primitives.ciphers.aead import ChaCha20Poly1305
from cryptography.hazmat.primitives.kdf.hkdf import HKDF

from scripts.mmibkr_operator_snapshot_read_bridge_v1 import (
    ENVELOPE_SCHEMA,
    INFO,
    PAYLOAD_SCHEMA,
    PROMOTION_ENVELOPE_SCHEMA, PROMOTION_PAYLOAD_SCHEMA,
    READ_ENDPOINTS, read_scope, validate_promotion_census,
    encrypt_machine_read,
)


def _request():
    private = x25519.X25519PrivateKey.generate()
    public = private.public_key().public_bytes(
        serialization.Encoding.Raw,
        serialization.PublicFormat.Raw,
    )
    return private, {
        "schema": "mmibkr.operator_snapshot_read_bridge_request.v1",
        "request_id": "proof_request_20260921",
        "recipient_b64": base64.b64encode(public).decode("ascii"),
        "recipient_key_id": "sha256:" + hashlib.sha256(public).hexdigest(),
    }


def _machine_read():
    return {
        "ok": True,
        "schema": "mmibkr.operator_console_machine_read.v1",
        "stored_at_utc": "2026-09-21T22:24:00Z",
        "reader": {
            "repository": "XoticHaze/research-compute-public-",
            "repository_visibility": "public",
            "workflow_ref": (
                "XoticHaze/research-compute-public-/.github/workflows/"
                "mmibkr-operator-snapshot-read-bridge-r1.yml@refs/heads/main"
            ),
            "run_id": "35600000000",
        },
        "snapshot": {
            "schema": "mmibkr.cloud_operator_snapshot.v1",
            "mode": "paper",
            "live_enabled": False,
            "runtime": {"source_sha": "a" * 40},
            "account": {"equity": 100000.0},
            "positions": [{"contract": {"symbol": "AMAT"}, "position": 1.0}],
            "fills": [],
            "runtimes": [{"runtime_id": "crw_amat_15m_selected", "symbol": "AMAT"}],
            "privacy": {
                "private_operator_state": True,
                "account_identifiers_included": False,
                "credentials_included": False,
                "tokens_included": False,
                "private_source_included": False,
                "execution_authority_included": False,
            },
            "authority": {
                "presentation_projection_only": True,
                "strategy_authority": False,
                "execution_policy_authority": False,
                "sizing_authority": False,
                "broker_mutation_authority": False,
                "live_execution_allowed": False,
            },
        },
        "broker_mutation_authority": False,
        "live_execution_allowed": False,
    }


class OperatorSnapshotReadBridgeTests(unittest.TestCase):
    def test_round_trip_encrypts_exact_sanitized_snapshot(self):
        private, request = _request()
        machine = _machine_read()
        with tempfile.TemporaryDirectory() as td:
            envelope = encrypt_machine_read(machine, request, output_dir=td)
            self.assertEqual(envelope["schema"], ENVELOPE_SCHEMA)
            self.assertFalse(envelope["plaintext_published"])
            chunks = []
            for node in envelope["chunks"]:
                raw = (Path(td) / node["local_name"]).read_bytes()
                self.assertEqual(hashlib.sha256(raw).hexdigest(), node["sha256"])
                chunks.append(raw.decode("ascii"))
            ciphertext = base64.b64decode("".join(chunks).encode("ascii"), validate=True)
            self.assertEqual(hashlib.sha256(ciphertext).hexdigest(), envelope["ciphertext_sha256"])

            sender_public = base64.b64decode(envelope["sender_public_b64"], validate=True)
            nonce = base64.b64decode(envelope["nonce_b64"], validate=True)
            aad = json.dumps(
                {
                    "schema": ENVELOPE_SCHEMA,
                    "request_id": request["request_id"],
                    "recipient_key_id": request["recipient_key_id"],
                },
                sort_keys=True,
                separators=(",", ":"),
            ).encode("utf-8")
            shared = private.exchange(x25519.X25519PublicKey.from_public_bytes(sender_public))
            key = HKDF(
                algorithm=hashes.SHA256(),
                length=32,
                salt=hashlib.sha256(aad).digest(),
                info=INFO,
            ).derive(shared)
            plaintext = ChaCha20Poly1305(key).decrypt(nonce, ciphertext, aad)
            self.assertEqual(hashlib.sha256(plaintext).hexdigest(), envelope["plaintext_sha256"])
            payload = json.loads(plaintext.decode("utf-8"))
            self.assertEqual(payload["schema"], PAYLOAD_SCHEMA)
            self.assertEqual(payload["request_id"], request["request_id"])
            self.assertEqual(payload["snapshot"], machine["snapshot"])
            self.assertFalse(payload["broker_mutation_authority"])
            self.assertFalse(payload["live_execution_allowed"])

    def test_rejects_account_identifier_flag(self):
        _, request = _request()
        machine = _machine_read()
        machine["snapshot"]["privacy"]["account_identifiers_included"] = True
        with tempfile.TemporaryDirectory() as td:
            with self.assertRaisesRegex(RuntimeError, "account_identifiers_included"):
                encrypt_machine_read(machine, request, output_dir=td)

    def test_rejects_wrong_reader_workflow(self):
        _, request = _request()
        machine = _machine_read()
        machine["reader"]["workflow_ref"] = "wrong"
        with tempfile.TemporaryDirectory() as td:
            with self.assertRaisesRegex(RuntimeError, "reader workflow mismatch"):
                encrypt_machine_read(machine, request, output_dir=td)


class PromotionCensusReviewTests(unittest.TestCase):
    def machine(self):
        return {"ok": True, "schema": "mmibkr.promotion_review_machine_read.v1",
                "candidate_snapshot_generated_at_utc": "2026-09-22T21:24:00Z",
                "candidates": [{"candidate_id": "fixture:one", "candidate_kind": "strategy",
                                "candidate_digest": "a"*64, "evidence_digest": "b"*40,
                                "source": "AUTOTUNER", "current_stage": "RESEARCH",
                                "proposed_stage": "ARENA", "review_ready": False,
                                "private_note": "must-not-be-returned"}],
                "decisions": [{"operator": {"identity_sha256": "c"*64}, "operator_note": "not returned"}],
                "broker_mutation_authority": False, "selected_runtime_write": False,
                "live_execution_allowed": False}

    def request(self):
        private, req = _request()
        req["read_scope"] = "promotion_census"
        return private, req

    def encrypt(self, machine, request, path):
        return encrypt_machine_read(machine, request, output_dir=path,
                                    observed_run_id="1234", observed_workflow_sha="d"*40)

    def test_scope_is_exact_and_legacy_default(self):
        _, req = _request()
        self.assertEqual(read_scope(req), "operator_snapshot")
        self.assertEqual(READ_ENDPOINTS[read_scope(req)], "/v1/operator-snapshot-read")
        _, req = self.request()
        self.assertEqual(READ_ENDPOINTS[read_scope(req)], "/v1/promotion-review-read")
        for change in ({"read_scope": "/api/promotion-review/decision"}, {"read_scope": None},
                       {"read_scope": "https://example.com"}, {"path": "/v1/other"}):
            with self.assertRaises(RuntimeError):
                read_scope({**req, **change})

    def test_cli_prints_only_fixed_endpoint_and_rejects_path(self):
        _, req = self.request()
        with tempfile.TemporaryDirectory() as td:
            p = Path(td) / "request.json"
            p.write_text(json.dumps(req))
            cmd = [sys.executable, "scripts/mmibkr_operator_snapshot_read_bridge_v1.py", "--request", str(p), "--print-endpoint"]
            result = subprocess.run(cmd, check=True, capture_output=True, text=True)
            self.assertEqual(result.stdout.strip(), "/v1/promotion-review-read")
            p.write_text(json.dumps({**req, "path": "/api/promotion-review/decision"}))
            denied = subprocess.run(cmd, check=False, capture_output=True, text=True)
            self.assertNotEqual(denied.returncode, 0)
            self.assertEqual(denied.stdout, "")

    def test_promotion_census_roundtrip_distinct_schema(self):
        private, req = self.request()
        with tempfile.TemporaryDirectory() as td:
            env = self.encrypt(self.machine(), req, td)
            self.assertEqual(env["schema"], PROMOTION_ENVELOPE_SCHEMA)
            ciphertext = base64.b64decode("".join((Path(td)/x["local_name"]).read_text() for x in env["chunks"]), validate=True)
            self.assertEqual(hashlib.sha256(ciphertext).hexdigest(),env["ciphertext_sha256"])
            aad=json.dumps({"schema": PROMOTION_ENVELOPE_SCHEMA,"request_id":req["request_id"],
                            "recipient_key_id":req["recipient_key_id"]}, sort_keys=True,separators=(",",":")).encode()
            shared=private.exchange(x25519.X25519PublicKey.from_public_bytes(base64.b64decode(env["sender_public_b64"])))
            key=HKDF(algorithm=hashes.SHA256(),length=32,salt=hashlib.sha256(aad).digest(),info=INFO).derive(shared)
            raw=ChaCha20Poly1305(key).decrypt(base64.b64decode(env["nonce_b64"]),ciphertext,aad)
            self.assertEqual(hashlib.sha256(raw).hexdigest(),env["plaintext_sha256"])
            payload=json.loads(raw)
            self.assertEqual(payload["schema"], PROMOTION_PAYLOAD_SCHEMA)
            self.assertEqual(payload["source"]["bridge_run_id"],"1234")
            self.assertEqual(payload["source"]["endpoint"],"/v1/promotion-review-read")
            self.assertEqual(payload["promotion_census"]["candidate_count"],1)
            self.assertEqual(payload["promotion_census"]["stage_counts"]["RESEARCH"],1)
            self.assertEqual(payload["promotion_census"]["decision_record_count"],1)
            self.assertIsNone(payload["promotion_census"]["completed_trade_count"])
            self.assertFalse(payload["promotion_census"]["producer_identity_independently_verified"])
            self.assertNotIn("operator_note",raw.decode())
            self.assertNotIn("identity_sha256",raw.decode())
            self.assertNotIn("private_note",raw.decode())
            self.assertFalse(payload["selected_runtime_write"])
            with self.assertRaises(Exception):
                ChaCha20Poly1305(key).decrypt(base64.b64decode(env["nonce_b64"]),ciphertext,aad.replace(PROMOTION_ENVELOPE_SCHEMA.encode(), ENVELOPE_SCHEMA.encode()))

    def test_no_missing_state_as_zero(self):
        m=self.machine()
        m["candidates"]=[]
        self.assertEqual(validate_promotion_census(m)["candidate_count"],0)
        m["candidate_snapshot_generated_at_utc"]=None
        with self.assertRaisesRegex(RuntimeError,"generation"):
            validate_promotion_census(m)
        for change in ({"ok":False},{"candidate_snapshot_generated_at_utc":"2099-01-01T00:00:00Z"},
                       {"candidates":None},{"decisions":None}):
            with self.assertRaises(RuntimeError):
                validate_promotion_census({**self.machine(),**change})

    def test_forbidden_mutation_and_wrong_schema(self):
        _, req=self.request()
        with tempfile.TemporaryDirectory() as td:
            for key in ("broker_mutation_authority","live_execution_allowed","selected_runtime_write"):
                with self.assertRaises(RuntimeError):
                    self.encrypt({**self.machine(),key:True},req,td)
            with self.assertRaises(RuntimeError):
                self.encrypt(_machine_read(),req,td)
            with self.assertRaises(RuntimeError):
                encrypt_machine_read(self.machine(),req,output_dir=td)

    def test_candidate_identity_and_stage_rejection(self):
        for changes in ({"candidate_digest":"unknown"},{"source":"?"},{"current_stage":"ARENA"},
                        {"review_ready":"true"},{"proposed_stage":"LIVE_ELIGIBLE"}):
            m=self.machine();m["candidates"][0].update(changes)
            with self.assertRaises(RuntimeError):
                validate_promotion_census(m)
        m=self.machine();m["candidates"].append(dict(m["candidates"][0]))
        with self.assertRaisesRegex(RuntimeError,"identity"):
            validate_promotion_census(m)


if __name__ == "__main__":
    unittest.main()
