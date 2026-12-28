"""Exact public release workflow regression; no credentials, Cloudflare or private source needed."""
from __future__ import annotations

import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

WORKFLOW = Path(__file__).resolve().parents[1] / ".github/workflows/mmibkr-operator-console-deploy-r1.yml"


def preflight_script():
    source = WORKFLOW.read_text(encoding="utf-8")
    first = "          python3 - <<'PY_PI_PREFLIGHT'\n"
    last = "\n          PY_PI_PREFLIGHT"
    assert source.count(first) == 1 and source.count(last) == 1
    body = source.split(first, 1)[1].split(last, 1)[0]
    assert all(line.startswith("          ") for line in body.splitlines())
    return "\n".join(line[10:] for line in body.splitlines()) + "\n"


class CloudflareReleasePreflight(unittest.TestCase):
    def test_predeploy_gate_precedes_access_reconcile_and_worker_deploy(self):
        source = WORKFLOW.read_text(encoding="utf-8")
        required = [
            "- name: Build exact private Bot Console",
            "- name: Preflight bot-source permissions BEFORE Cloudflare mutations",
            "- name: Reconcile exact-email Cloudflare Access application",
            "- name: Deploy locked operator-console Worker and private static assets",
            "- name: Bind owner-approved Pi bot OIDC publisher identity",
            "- name: Bind protected Pi bot origin source identity",
        ]
        offsets = [source.index(x) for x in required]
        self.assertEqual(offsets, sorted(offsets))
        self.assertIn("MMIBKR_PI_BOT_PREDEPLOY_CLOUDFLARE_MUTATIONS=0", preflight_script())

    def test_exact_preflight_positive_negative_matrix(self):
        script = preflight_script()
        good_source = "fixture-opaque-root-source-0123456789abcdef"
        # The BOT binding must be opaque, not a private repository locator.
        bad_source = json.dumps({"repository": "fixture/private-source",
                                 "ref": "main",
                                 "root_observation_prefix": "observations/"})
        matrix = [
            ("legacy without publisher", False, "", "", True, "PASS"),
            ("card missing pin", True, "", "", False, "OWNER_PIN_MISSING"),
            ("card missing source", True, "a" * 40, "", False, "PRIVATE_BINDING_MISSING"),
            ("card malformed pin", True, "a" * 39, good_source, False, "OWNER_PIN_INVALID"),
            ("card accepted pin and source", True, "a" * 40, good_source, True, "PASS"),
            ("card rejects raw source locator", True, "a" * 40, bad_source, False, "PRIVATE_BINDING_INVALID"),
            ("legacy malformed optional source", False, "", "{", False, "PRIVATE_BINDING_INVALID"),
        ]
        with tempfile.TemporaryDirectory() as root:
            card_path = (Path(root) / "mmibkr-operator-console-source/extracted/mm-ibkr/"
                         "ui-react/src/components/PiBotLiveStatusCard.jsx")
            card_path.parent.mkdir(parents=True)
            for description, has_card, pin, binding, should_pass, label in matrix:
                with self.subTest(case=description):
                    if has_card:
                        card_path.write_text("fixture\n", encoding="utf-8")
                    else:
                        card_path.unlink(missing_ok=True)
                    env = {
                        "RUNNER_TEMP": root,
                        "MMIBKR_PI_BOT_PUBLISHER_APPROVED_SHA": pin,
                        "PI_OUTBOX_OPAQUE_BINDING_ID": binding,
                    }
                    result = subprocess.run(
                        [sys.executable, "-c", script], env=env,
                        text=True, capture_output=True, timeout=10, check=False,
                    )
                    combined = result.stdout + result.stderr
                    self.assertEqual(result.returncode == 0, should_pass)
                    marker = ("MMIBKR_PI_BOT_PREDEPLOY_IDENTITY_GATE=PASS" if should_pass
                              else "MMIBKR_PI_BOT_PREDEPLOY_" + label)
                    self.assertIn(marker, combined)
                    self.assertNotIn("observations/", combined)
                    self.assertNotIn("fixture/private-source", combined)


    def test_actual_signed_producer_request_matches_existing_worker_ingress(self):
        """Synthetic Git + actual Ed25519 and Python producer bytes; no network."""
        import base64
        import hashlib
        import importlib.util
        import io
        from datetime import datetime, timezone
        from unittest.mock import patch
        from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
        from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat

        root = WORKFLOW.parents[2]
        spec = importlib.util.spec_from_file_location(
            "bridge_fixture", root / "scripts/mmibkr_pi_operator_bridge_v1.py")
        bridge = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(bridge)
        binding = "fixture-opaque-root-source-0123456789abcdef"
        prefix = "fixture/bot-observations"
        repo_path = "/repos/fixture/private"
        commit_sha, tree_sha, signer_sha = "c" * 40, "d" * 40, "e" * 64
        observed = datetime.now(timezone.utc).replace(microsecond=0)
        stamp = observed.isoformat()
        canon = lambda x: json.dumps(x, sort_keys=True, separators=(",", ":"),
                                     ensure_ascii=True).encode("ascii")
        blob_sha = lambda raw: hashlib.sha1(b"blob " + str(len(raw)).encode() +
                                            b"\0" + raw).hexdigest()
        snapshot = {
            "schema": "commandcenter.pi.bot_live_status.v1", "node_id": "cc-pi4",
            "status": "LIVE_SWITCHES_ENABLED", "live_switches_enabled": True,
            "bot_running": True, "gateway_running": True,
            "gateway_network_namespace_matched": True, "single_canonical_main": True,
            "global_live_flags": {"ENABLE_LIVE_TRADING": True, "MM_ENABLE_LIVE_TRADING": True},
            "selected_live_policies": {"MNQ": True, "AMAT": True, "APH": True},
            "stock_canary_enabled": True, "private_network_attested_by_launcher": True,
            "legacy_backtest_disabled": True, "restart_persistent": True,
            "gateway_readonly_api_configuration": "unknown", "broker_submission_verified": False,
            "broker_mutation_attempted": False, "gateway_mutation_attempted": False, "read_only": True,
        }
        digest = hashlib.sha256(canon(snapshot)).hexdigest()
        ident = "pibotobs-" + observed.strftime("%Y%m%d%H%M%S") + "-" + digest[:16]
        record = {"schema": bridge.RECORD_SCHEMA, "node_id": "cc-pi4",
                  "observation_id": ident, "observed_at": stamp, "snapshot_sha256": digest,
                  "snapshot": snapshot, "producer": "root_approved_fixed_pi_bot_inspection",
                  "read_only": True, "broker_mutation_attempted": False,
                  "gateway_mutation_attempted": False}
        record_raw = canon(record)
        key = Ed25519PrivateKey.generate()
        unsigned = {"schema": "commandcenter.pi.bot_root_observation_attestation.v1",
                    "node_id": "cc-pi4", "observation_id": ident, "observed_at": stamp,
                    "record_sha256": hashlib.sha256(record_raw).hexdigest(),
                    "root_source_sha256": signer_sha, "key_id": "fixture-root-key"}
        domain = b"commandcenter.pi.bot_root_observation_attestation.v1\0"
        signature = key.sign(domain + canon(unsigned))
        replies = {}
        entries = []
        def install_blob(path, value):
            raw = canon(value)
            sha = blob_sha(raw)
            replies[repo_path + "/git/blobs/" + sha] = {
                "encoding": "base64", "content": base64.b64encode(raw).decode("ascii")}
            name = path.removeprefix(prefix + "/")
            self.assertNotIn("/", name)
            entries[:] = [x for x in entries if x["path"] != name]
            entries.append({"type": "blob", "path": name, "sha": sha})
        install_blob(prefix + "/" + ident + ".json", record)
        att_path = prefix + "/" + ident + ".attestation.json"
        install_blob(att_path, {**unsigned, "signature_b64": base64.b64encode(signature).decode("ascii")})
        replies[repo_path + "/git/ref/heads/fixture"] = {"object": {"sha": commit_sha}}
        replies[repo_path + "/git/commits/" + commit_sha] = {"tree": {"sha": tree_sha}}
        fixture_tree_sha, observation_tree_sha = "f" * 40, "b" * 40
        replies[repo_path + "/git/trees/" + tree_sha] = {
            "sha": tree_sha, "truncated": False,
            "tree": [{"type": "tree", "path": "fixture", "sha": fixture_tree_sha}]}
        replies[repo_path + "/git/trees/" + fixture_tree_sha] = {
            "sha": fixture_tree_sha, "truncated": False,
            "tree": [{"type": "tree", "path": "bot-observations", "sha": observation_tree_sha}]}
        replies[repo_path + "/git/trees/" + observation_tree_sha] = {
            "sha": observation_tree_sha, "truncated": False, "tree": entries}
        env = {"PI_OUTBOX_GITHUB_READ_TOKEN": "fixture-token", "PI_OUTBOX_REPO": "fixture/private",
               "PI_OUTBOX_REF": "fixture", "PI_OUTBOX_PREFIX": prefix,
               "PI_OUTBOX_OPAQUE_BINDING_ID": binding, "PI_BOT_PRIVATE_RECEIPT_HMAC_KEY_HEX": "a" * 64,
               "PI_BOT_ROOT_VERIFY_KEY_ID": unsigned["key_id"], "PI_BOT_ROOT_SIGNER_SOURCE_SHA256": signer_sha,
               "PI_BOT_ROOT_VERIFY_PUBKEY_B64": base64.b64encode(key.public_key().public_bytes(
                   Encoding.Raw, PublicFormat.Raw)).decode("ascii"),
               "MMIBKR_PI_BRIDGE_OWNER_ENABLED": "true", "GITHUB_RUN_ID": "123456",
               "OPERATOR_CONSOLE_URL": "https://mmibkr-operator-console.slenderiq.workers.dev",
               "PATH": os.environ.get("PATH", os.defpath)}
        node = """
import {readFileSync} from 'node:fs';
import {webcrypto} from 'node:crypto';
import {validatePiBotLiveEnvelope,verifyPiBotRootDigest} from './cloudflare/operator-console/src/pi_bot_live_observation.js';
globalThis.crypto ??= webcrypto;
const body=JSON.parse(readFileSync(0,'utf8'));
validatePiBotLiveEnvelope(body,Date.now(),'fixture-opaque-root-source-0123456789abcdef');
if(await verifyPiBotRootDigest(body)!==true) process.exit(2);
"""
        sent = []
        def publish(req, timeout):
            self.assertEqual(req.method, "POST")
            self.assertEqual(req.full_url, env["OPERATOR_CONSOLE_URL"] + "/v1/pi-bot-live-status")
            result = subprocess.run(["node", "--input-type=module", "-e", node],
                                    cwd=root, input=req.data, capture_output=True, timeout=10)
            self.assertEqual(result.returncode, 0, result.stderr.decode("utf-8"))
            self.assertNotIn(b"fixture/private", req.data)
            self.assertNotIn(prefix.encode(), req.data)
            self.assertNotIn(b"signature_b64", req.data)
            sent.append(req.data)
            response = io.BytesIO(canon({"schema": "mmibkr.pi_bot_live_publish_receipt.v1",
                                         "ok": True, "durable_readback_verified": True,
                                         "observed_at": stamp, "broker_mutation_authority": False}))
            response.status = 201
            return response
        with patch.dict(os.environ, env, clear=True), \
             patch.object(bridge, "github", side_effect=lambda path, token: replies[path]), \
             patch.object(bridge, "oidc", return_value="fixture.oidc.token"), \
             patch.object(bridge.NO_REDIRECT, "open", side_effect=publish):
            bridge.main()
            self.assertEqual(len(sent), 1)
            # Recompute a valid Git blob for an invalid signature; it must fail
            # before the existing ingress, rather than only at Git hash checking.
            install_blob(att_path, {**unsigned, "signature_b64": base64.b64encode(b"\0" * 64).decode("ascii")})
            with self.assertRaises(ValueError):
                bridge.main()
            self.assertEqual(len(sent), 1)


if __name__ == "__main__":
    unittest.main()
