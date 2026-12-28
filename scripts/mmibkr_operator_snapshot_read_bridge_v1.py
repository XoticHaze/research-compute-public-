from __future__ import annotations

import argparse
import base64
import hashlib
import json
import os
from datetime import datetime, timezone, timedelta
from pathlib import Path
import re
from typing import Any, Mapping

from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import x25519
from cryptography.hazmat.primitives.ciphers.aead import ChaCha20Poly1305
from cryptography.hazmat.primitives.kdf.hkdf import HKDF


REQUEST_SCHEMA = "mmibkr.operator_snapshot_read_bridge_request.v1"
MACHINE_READ_SCHEMA = "mmibkr.operator_console_machine_read.v1"
SNAPSHOT_SCHEMA = "mmibkr.cloud_operator_snapshot.v1"
PAYLOAD_SCHEMA = "mmibkr.operator_snapshot_encrypted_payload.v1"
ENVELOPE_SCHEMA = "mmibkr.operator_snapshot_encrypted_return_x25519.v1"
PROMOTION_READ_SCHEMA = "mmibkr.promotion_review_machine_read.v1"
PROMOTION_PAYLOAD_SCHEMA = "mmibkr.promotion_census_encrypted_payload.v1"
PROMOTION_ENVELOPE_SCHEMA = "mmibkr.promotion_census_encrypted_return_x25519.v1"
LIVE_READ_SCHEMA = "mmibkr.operator_console_live_presentation_read.v1"
LIVE_PAYLOAD_SCHEMA = "mmibkr.live_presentation_encrypted_payload.v1"
LIVE_ENVELOPE_SCHEMA = "mmibkr.live_presentation_encrypted_return_x25519.v1"
READ_ENDPOINTS = {"operator_snapshot": "/v1/operator-snapshot-read",
                  "promotion_census": "/v1/promotion-review-read",
                  "live_presentation": "/v1/operator-snapshot-read"}
INFO = b"mmibkr-operator-snapshot-read-bridge-v1"
CHUNK_CHARS = 8000
EXPECTED_REPOSITORY = "XoticHaze/research-compute-public-"
EXPECTED_WORKFLOW_REF = (
    "XoticHaze/research-compute-public-/.github/workflows/"
    "mmibkr-operator-snapshot-read-bridge-r1.yml@refs/heads/main"
)


def _iso_now() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def _load(path: str | Path) -> dict[str, Any]:
    node = json.loads(Path(path).read_text(encoding="utf-8"))
    if not isinstance(node, dict):
        raise RuntimeError("JSON object required")
    return node


def read_scope(node: Mapping[str, Any]) -> str:
    if set(node) - {"schema", "request_id", "recipient_b64", "recipient_key_id", "read_scope"}:
        raise RuntimeError("operator bridge unrecognized request field")
    scope = node.get("read_scope", "operator_snapshot")
    if not isinstance(scope, str) or scope not in READ_ENDPOINTS:
        raise RuntimeError("operator bridge read scope rejected")
    return scope


def validate_request(node: Mapping[str, Any]) -> tuple[str, bytes, str]:
    read_scope(node)
    if node.get("schema") != REQUEST_SCHEMA:
        raise RuntimeError("operator bridge request schema rejected")
    request_id = str(node.get("request_id") or "").strip()
    if not re.fullmatch(r"[A-Za-z0-9_-]{12,96}", request_id):
        raise RuntimeError("operator bridge request id rejected")
    recipient_b64 = str(node.get("recipient_b64") or "").strip()
    recipient_key_id = str(node.get("recipient_key_id") or "").strip()
    try:
        recipient_raw = base64.b64decode(recipient_b64.encode("ascii"), validate=True)
    except Exception as exc:
        raise RuntimeError("operator bridge recipient key is not valid base64") from exc
    if len(recipient_raw) != 32:
        raise RuntimeError("operator bridge recipient key must be 32-byte X25519")
    expected_key_id = "sha256:" + hashlib.sha256(recipient_raw).hexdigest()
    if recipient_key_id != expected_key_id:
        raise RuntimeError("operator bridge recipient fingerprint mismatch")
    return request_id, recipient_raw, recipient_key_id


def validate_machine_read(node: Mapping[str, Any]) -> dict[str, Any]:
    if node.get("ok") is not True or node.get("schema") != MACHINE_READ_SCHEMA:
        raise RuntimeError("operator machine read rejected")
    if node.get("broker_mutation_authority") is not False:
        raise RuntimeError("operator machine read carries broker authority")
    if node.get("live_execution_allowed") is not False:
        raise RuntimeError("operator machine read permits live execution")

    reader = node.get("reader") if isinstance(node.get("reader"), Mapping) else {}
    if reader.get("repository") != EXPECTED_REPOSITORY:
        raise RuntimeError("operator machine reader repository mismatch")
    if reader.get("repository_visibility") != "public":
        raise RuntimeError("operator machine reader visibility mismatch")
    if reader.get("workflow_ref") != EXPECTED_WORKFLOW_REF:
        raise RuntimeError("operator machine reader workflow mismatch")

    snapshot = node.get("snapshot")
    if not isinstance(snapshot, Mapping) or snapshot.get("schema") != SNAPSHOT_SCHEMA:
        raise RuntimeError("operator snapshot schema rejected")
    if snapshot.get("mode") != "paper" or snapshot.get("live_enabled") is not False:
        raise RuntimeError("operator snapshot must remain paper-only")

    privacy = snapshot.get("privacy") if isinstance(snapshot.get("privacy"), Mapping) else {}
    authority = snapshot.get("authority") if isinstance(snapshot.get("authority"), Mapping) else {}
    required_privacy = {
        "private_operator_state": True,
        "account_identifiers_included": False,
        "credentials_included": False,
        "tokens_included": False,
        "private_source_included": False,
        "execution_authority_included": False,
    }
    for key, expected in required_privacy.items():
        if privacy.get(key) is not expected:
            raise RuntimeError(f"operator snapshot privacy contract rejected:{key}")

    required_authority = {
        "presentation_projection_only": True,
        "strategy_authority": False,
        "execution_policy_authority": False,
        "sizing_authority": False,
        "broker_mutation_authority": False,
        "live_execution_allowed": False,
    }
    for key, expected in required_authority.items():
        if authority.get(key) is not expected:
            raise RuntimeError(f"operator snapshot authority contract rejected:{key}")
    return dict(snapshot)


def validate_promotion_census(node: Mapping[str, Any]) -> dict[str, Any]:
    if node.get("ok") is not True or node.get("schema") != PROMOTION_READ_SCHEMA:
        raise RuntimeError("promotion machine read rejected")
    for key in ("broker_mutation_authority", "selected_runtime_write", "live_execution_allowed"):
        if node.get(key) is not False:
            raise RuntimeError("promotion machine read authority rejected")
    stamp = node.get("candidate_snapshot_generated_at_utc")
    try:
        if not isinstance(stamp, str) or not stamp.endswith("Z"):
            raise ValueError()
        generated = datetime.fromisoformat(stamp.replace("Z", "+00:00"))
        if generated > datetime.now(timezone.utc) + timedelta(minutes=2):
            raise ValueError()
    except (ValueError, TypeError):
        raise RuntimeError("promotion census generation unavailable or invalid") from None
    candidates, decisions = node.get("candidates"), node.get("decisions")
    if not isinstance(candidates, list) or len(candidates) > 200 or not isinstance(decisions, list) or len(decisions) > 500:
        raise RuntimeError("promotion census collections invalid")
    if any(not isinstance(row, Mapping) for row in decisions):
        raise RuntimeError("promotion census decision collection invalid")
    stages = {"RESEARCH": "ARENA", "ARENA": "BROKER_PAPER",
              "BROKER_PAPER": "LIVE_ELIGIBLE", "LIVE_ELIGIBLE": None}
    counts = {stage: 0 for stage in stages}
    rows = []
    seen = set()
    for row in candidates:
        if not isinstance(row, Mapping):
            raise RuntimeError("promotion census candidate invalid")
        cid = row.get("candidate_id")
        if not isinstance(cid, str) or not re.fullmatch(r"[A-Za-z0-9_.:@/-]{1,512}", cid) or cid in seen:
            raise RuntimeError("promotion census candidate identity invalid")
        seen.add(cid)
        for key in ("candidate_digest", "evidence_digest"):
            val = row.get(key)
            if not isinstance(val, str) or not re.fullmatch(r"(?:[a-f0-9]{40}|[a-f0-9]{64})", val):
                raise RuntimeError("promotion census evidence digest invalid")
        source, stage, kind = row.get("source"), row.get("current_stage"), row.get("candidate_kind")
        if (not isinstance(source, str) or not re.fullmatch(r"[A-Z0-9_-]{1,128}", source)
                or not isinstance(stage, str) or stage not in stages
                or row.get("proposed_stage") != stages[stage]
                or kind not in ("strategy", "model", "hybrid")
                or type(row.get("review_ready")) is not bool):
            raise RuntimeError("promotion census candidate stage/source invalid")
        counts[stage] += 1
        rows.append({key: row[key] for key in ("candidate_id", "candidate_digest", "evidence_digest",
                     "source", "candidate_kind", "current_stage", "proposed_stage", "review_ready")})
    return {"candidate_snapshot_generated_at_utc": stamp, "candidate_count": len(rows),
            "stage_counts": counts, "review_ready_count": sum(row["review_ready"] for row in rows),
            "decision_record_count": len(decisions), "candidates": rows,
            "producer_identity_independently_verified": False,
            "projection_count_only": True,
            "completed_trade_count": None, "broker_paper_fill_count": None}


def validate_live_presentation(node: Mapping[str, Any], *, run_id: str, job_sha: str) -> dict[str, Any]:
    def exact(value, keys):
        if type(value) is not dict or set(value) != set(keys.split()):
            raise RuntimeError("live presentation shape rejected")
    def stamp(value):
        if not isinstance(value,str) or not re.fullmatch(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?(?:Z|\+00:00)",value):
            raise RuntimeError("live presentation clock rejected")
        t=datetime.fromisoformat(value.replace("Z","+00:00"))
        age=(datetime.now(timezone.utc)-t).total_seconds()
        if not -60 <= age <= 420:
            raise RuntimeError("live presentation stale")
    def count(v):
        if v is not None and (type(v) is not int or not 0<=v<=1_000_000):
            raise RuntimeError("live presentation count rejected")
    def false_flags(value, names):
        if any(value.get(k) is not False for k in names.split()):
            raise RuntimeError("live presentation authority rejected")
    def numeric(v):
        if v is not None and not (type(v) is int and abs(v)<=2**53-1
                or type(v) is str and re.fullmatch(r"-?(?:0|[1-9][0-9]{0,14})(?:\.[0-9]{1,8})?",v)):
            raise RuntimeError("live presentation value rejected")
    def symbol(v):
        if v is not None and not (type(v) is str and re.fullmatch(r"[A-Za-z0-9 ._/-]{1,32}",v)):
            raise RuntimeError("live presentation symbol rejected")
    exact(node,"ok schema read_scope observed_at_utc independent_panel_cycles panels reader presentation_projection_only broker_mutation_authority live_execution_allowed")
    if (node["ok"] is not True or node["schema"]!=LIVE_READ_SCHEMA or node["read_scope"]!="live_presentation"
        or node["presentation_projection_only"] is not True or node["independent_panel_cycles"] is not True):
        raise RuntimeError("live presentation schema rejected")
    false_flags(node,"broker_mutation_authority live_execution_allowed")
    stamp(node["observed_at_utc"])
    exact(node["reader"],"repository repository_visibility workflow_ref run_id job_workflow_sha")
    reader=node["reader"]
    if (reader["repository"]!=EXPECTED_REPOSITORY or reader["repository_visibility"]!="public"
        or reader["workflow_ref"]!=EXPECTED_WORKFLOW_REF or reader["run_id"]!=run_id
        or reader["job_workflow_sha"]!=job_sha):
        raise RuntimeError("live presentation reader identity rejected")
    exact(node["panels"],"bot account finance")
    for name,panel in node["panels"].items():
        exact(panel,"status data")
        v=panel["data"]
        if panel["status"]=="HELD_UNAVAILABLE_OR_UNVERIFIED":
            if v is not None:raise RuntimeError("held panel carried data")
            continue
        if panel["status"]!="AVAILABLE" or type(v) is not dict:
            raise RuntimeError("live presentation panel rejected")
        if name=="bot":
            exact(v,"schema node_id source observed_at stored_at_utc public_publisher_oidc_verified status live_switches_enabled bot_running gateway_running gateway_network_namespace_matched global_live_flags selected_live_policies gateway_readonly_api_configuration broker_submission_verified read_only broker_mutation_attempted gateway_mutation_attempted permission_mutation_attempted")
            if (v["schema"]!="mmibkr.pi_bot_live_operator_view.v1" or v["node_id"]!="cc-pi4"
                or v["source"]!="authenticated_root_bot_status" or v["public_publisher_oidc_verified"] is not True
                or v["read_only"] is not True or v["status"] not in ("LIVE_SWITCHES_ENABLED","LIVE_NOT_CONFIRMED")
                or v["gateway_readonly_api_configuration"] not in ("yes","no","unknown")):
                raise RuntimeError("live bot presentation rejected")
            stamp(v["observed_at"]);stamp(v["stored_at_utc"])
            false_flags(v,"broker_submission_verified broker_mutation_attempted gateway_mutation_attempted permission_mutation_attempted")
            exact(v["global_live_flags"],"ENABLE_LIVE_TRADING MM_ENABLE_LIVE_TRADING")
            exact(v["selected_live_policies"],"MNQ AMAT APH")
            if any(type(k) is not bool for k in [v["live_switches_enabled"],v["bot_running"],v["gateway_running"],
                 v["gateway_network_namespace_matched"],*v["global_live_flags"].values(),*v["selected_live_policies"].values()]):
                raise RuntimeError("live bot flags rejected")
        elif name=="account":
            exact(v,"schema node_id source observed_at status reason account_matched managed_account_count position_count open_order_count recent_execution_count symbol_position_counts symbol_open_order_counts stored_at_utc broker_mutation_authority strategy_authority live_execution_allowed historical_fills_complete canonical_execution_writer_verified public_publisher_oidc_verified")
            if (v["schema"]!="mmibkr.pi_account_operator_view.v1" or v["node_id"]!="cc-pi4"
                or v["source"] not in ("authenticated_typed_pi_result","root_observation_outbox")
                or v["status"] not in ("blocked","readback_complete","readback_complete_unbound")
                or v["reason"] not in (None,"EXPECTED_ACCOUNT_NOT_CONFIGURED","SOURCE_REPORTED_HELD")
                or not (v["account_matched"] is True or v["account_matched"] is None) or v["public_publisher_oidc_verified"] is not True):
                raise RuntimeError("live account presentation rejected")
            stamp(v["observed_at"]);stamp(v["stored_at_utc"])
            false_flags(v,"broker_mutation_authority strategy_authority live_execution_allowed historical_fills_complete canonical_execution_writer_verified")
            for k in "managed_account_count position_count open_order_count recent_execution_count".split():count(v[k])
            for k in ("symbol_position_counts","symbol_open_order_counts"):
                if v[k] is not None:
                    exact(v[k],"AMAT APH MNQ OTHER")
                    for n in v[k].values():count(n)
        else:
            exact(v,"schema mode status presentation_only broker_mutation_authority source account positions open_orders bot risk")
            if (v["schema"]!="mmibkr.live_operator_account.v1" or v["mode"]!="live"
                or v["status"]!="VERIFIED_FRESH" or v["presentation_only"] is not True):
                raise RuntimeError("live finance presentation rejected")
            false_flags(v,"broker_mutation_authority")
            exact(v["source"],"node_id observed_at_utc account_scope_verified age_seconds")
            if v["source"]["node_id"]!="cc-pi4" or v["source"]["account_scope_verified"] is not True:
                raise RuntimeError("live finance account scope rejected")
            stamp(v["source"]["observed_at_utc"])
            age=v["source"]["age_seconds"]
            if type(age) not in (int,float) or not 0<=age<=420:raise RuntimeError("finance age rejected")
            exact(v["account"],"net_liquidation cash buying_power available_funds excess_liquidity initial_margin maintenance_margin equity_with_loan_value day_pnl realized_pnl unrealized_pnl")
            for amount in v["account"].values():
                exact(amount,"status value currency")
                if amount["status"]=="UNVERIFIED":
                    if amount["value"] is not None or amount["currency"] is not None:raise RuntimeError("unverified money rejected")
                elif amount["status"]=="OBSERVED":
                    if type(amount["value"]) is not str or type(amount["currency"]) is not str or not re.fullmatch(r"[A-Z]{3}",amount["currency"]):
                        raise RuntimeError("observed money rejected")
                    numeric(amount["value"])
                else:raise RuntimeError("money status rejected")
            for k,keys in (("positions","symbol local_symbol security_type quantity avg_cost market_value unrealized_pnl currency ownership"),
                           ("open_orders","symbol local_symbol security_type action quantity remaining_quantity order_type limit_price status ownership currency")):
                section=v[k];exact(section,"status count rows")
                if type(section["rows"]) is not list or len(section["rows"])>300:
                    raise RuntimeError("live finance rows rejected")
                if section["status"]=="UNVERIFIED":
                    if section["count"] is not None or section["rows"]:raise RuntimeError("unknown rows rejected")
                elif section["status"]!="OBSERVED" or type(section["count"]) is not int or section["count"]!=len(section["rows"]):
                    raise RuntimeError("rows count rejected")
                for row in section["rows"]:
                    exact(row,keys)
                    if row["ownership"]!="UNVERIFIED":raise RuntimeError("ownership rejected")
                    for field,value in row.items():
                        if field=="ownership":continue
                        if field in ("symbol","local_symbol"):symbol(value)
                        elif field=="currency":
                            if value is not None and not (type(value) is str and re.fullmatch(r"[A-Z]{3}",value)):raise RuntimeError("currency rejected")
                        elif field in ("security_type","action","order_type","status"):
                            if value is not None and not (type(value) is str and re.fullmatch(r"[A-Za-z0-9 ]{1,24}",value)):raise RuntimeError("row enum rejected")
                        else:numeric(value)
            if v["bot"]!={"ownership_state":"UNVERIFIED","runtimes":[]}:
                raise RuntimeError("bot ownership rejected")
            risk=v["risk"];exact(risk,"min_remaining_cushion_pct observed_remaining_cushion_pct pending_order_reservations_verified effective_writer_and_fill_commit_verified new_exposure_admitted")
            if type(risk["min_remaining_cushion_pct"]) is not int or risk["min_remaining_cushion_pct"]!=30 or risk["observed_remaining_cushion_pct"] is not None:
                raise RuntimeError("risk authority rejected")
            false_flags(risk,"pending_order_reservations_verified effective_writer_and_fill_commit_verified new_exposure_admitted")
    return dict(node["panels"])


def _aad(*, request_id: str, recipient_key_id: str, schema: str = ENVELOPE_SCHEMA) -> bytes:
    return json.dumps(
        {
            "schema": schema,
            "request_id": request_id,
            "recipient_key_id": recipient_key_id,
        },
        sort_keys=True,
        separators=(",", ":"),
    ).encode("utf-8")


def encrypt_machine_read(
    machine_read: Mapping[str, Any],
    request: Mapping[str, Any],
    *,
    output_dir: str | Path,
    observed_run_id: str | None = None,
    observed_workflow_sha: str | None = None,
) -> dict[str, Any]:
    request_id, recipient_raw, recipient_key_id = validate_request(request)
    scope = read_scope(request)
    envelope_schema = {"operator_snapshot":ENVELOPE_SCHEMA,"promotion_census":PROMOTION_ENVELOPE_SCHEMA,
                       "live_presentation":LIVE_ENVELOPE_SCHEMA}[scope]
    if scope == "live_presentation":
        if (not isinstance(observed_run_id,str) or not re.fullmatch(r"[0-9]{4,24}",observed_run_id)
                or not isinstance(observed_workflow_sha,str) or not re.fullmatch(r"[a-f0-9]{40}",observed_workflow_sha)):
            raise RuntimeError("live presentation reusable job identity missing")
        live_panels=validate_live_presentation(machine_read,run_id=observed_run_id,job_sha=observed_workflow_sha)
    elif scope == "promotion_census":
        if (not isinstance(observed_run_id, str) or not re.fullmatch(r"[0-9]{1,24}", observed_run_id)
                or not isinstance(observed_workflow_sha, str) or not re.fullmatch(r"[a-f0-9]{40}", observed_workflow_sha)):
            raise RuntimeError("promotion bridge workflow observation identity missing")
        census = validate_promotion_census(machine_read)
    else:
        snapshot = validate_machine_read(machine_read)
    reader = machine_read.get("reader") if isinstance(machine_read.get("reader"), Mapping) else {}

    payload = {
        "schema": PAYLOAD_SCHEMA,
        "request_id": request_id,
        "generated_at_utc": _iso_now(),
        "cloudflare_stored_at_utc": machine_read.get("stored_at_utc"),
        "source": {
            "reader_repository": reader.get("repository"),
            "reader_workflow_ref": reader.get("workflow_ref"),
            "reader_run_id": reader.get("run_id"),
        },
        "snapshot": snapshot if scope == "operator_snapshot" else None,
        "broker_mutation_authority": False,
        "live_execution_allowed": False,
    }
    if scope == "live_presentation":
        payload={"schema":LIVE_PAYLOAD_SCHEMA,"request_id":request_id,"generated_at_utc":_iso_now(),
                 "read_scope":scope,"observed_at_utc":machine_read["observed_at_utc"],
                 "independent_panel_cycles":True,"panels":live_panels,
                 "source":{"endpoint":READ_ENDPOINTS[scope],"bridge_run_id":observed_run_id,
                           "reusable_workflow_sha":observed_workflow_sha,"reader_workflow_ref":EXPECTED_WORKFLOW_REF},
                 "presentation_projection_only":True,"broker_mutation_authority":False,"live_execution_allowed":False}
    elif scope == "promotion_census":
        # Machine promotion projection lacks returned reader/publisher metadata.
        # Bind the trusted bridge invocation, not a claimed remote attestation.
        payload = {"schema": PROMOTION_PAYLOAD_SCHEMA, "request_id": request_id,
                   "generated_at_utc": _iso_now(), "read_scope": scope,
                   "source": {"endpoint": READ_ENDPOINTS[scope], "bridge_run_id": observed_run_id,
                              "bridge_workflow_sha": observed_workflow_sha,
                              "reader_workflow_ref": EXPECTED_WORKFLOW_REF,
                              "canonicalized_machine_payload_sha256": hashlib.sha256(json.dumps(
                                  machine_read, sort_keys=True, separators=(",", ":")).encode()).hexdigest()},
                   "promotion_census": census, "broker_mutation_authority": False,
                   "selected_runtime_write": False, "live_execution_allowed": False}
    plaintext = json.dumps(
        payload,
        sort_keys=True,
        separators=(",", ":"),
    ).encode("utf-8")

    sender = x25519.X25519PrivateKey.generate()
    sender_public = sender.public_key().public_bytes(
        serialization.Encoding.Raw,
        serialization.PublicFormat.Raw,
    )
    aad = _aad(request_id=request_id, recipient_key_id=recipient_key_id, schema=envelope_schema)
    shared = sender.exchange(x25519.X25519PublicKey.from_public_bytes(recipient_raw))
    key = HKDF(
        algorithm=hashes.SHA256(),
        length=32,
        salt=hashlib.sha256(aad).digest(),
        info=INFO,
    ).derive(shared)
    nonce = os.urandom(12)
    ciphertext = ChaCha20Poly1305(key).encrypt(nonce, plaintext, aad)
    encoded = base64.b64encode(ciphertext).decode("ascii")

    out = Path(output_dir)
    out.mkdir(parents=True, exist_ok=True)
    response_root = f"rendezvous/returns/mmibkr-operator-snapshot/{request_id}"
    manifest: list[dict[str, Any]] = []
    for index, start in enumerate(range(0, len(encoded), CHUNK_CHARS)):
        chunk = encoded[start : start + CHUNK_CHARS]
        local_name = f"operator-snapshot-{index:03d}.txt"
        path = f"{response_root}/{local_name}"
        raw = chunk.encode("ascii")
        (out / local_name).write_bytes(raw)
        manifest.append(
            {
                "path": path,
                "local_name": local_name,
                "sha256": hashlib.sha256(raw).hexdigest(),
                "chars": len(raw),
            }
        )

    envelope = {
        "schema": envelope_schema,
        "request_id": request_id,
        "generated_at_utc": _iso_now(),
        "recipient_key_id": recipient_key_id,
        "sender_public_b64": base64.b64encode(sender_public).decode("ascii"),
        "nonce_b64": base64.b64encode(nonce).decode("ascii"),
        "ciphertext_sha256": hashlib.sha256(ciphertext).hexdigest(),
        "plaintext_sha256": hashlib.sha256(plaintext).hexdigest(),
        "chunks": manifest,
        "plaintext_published": False,
        "broker_mutation_authority": False,
        "live_execution_allowed": False,
    }
    # Do not publish a plaintext digest of live financial values; AEAD
    # authenticates the decrypted bytes and the existing ciphertext digest
    # independently binds the returned chunks. Legacy envelope schemas remain.
    if scope == "live_presentation":
        envelope.pop("plaintext_sha256")
    (out / "operator-snapshot-envelope.json").write_text(
        json.dumps(envelope, indent=2, sort_keys=True) + "\n",
        encoding="utf-8",
    )
    return envelope


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--print-endpoint", action="store_true")
    parser.add_argument("--print-scope", action="store_true")
    parser.add_argument("--machine-read")
    parser.add_argument("--observed-run-id")
    parser.add_argument("--observed-workflow-sha")
    parser.add_argument("--request", required=True)
    parser.add_argument("--output-dir")
    args = parser.parse_args()

    request = _load(args.request)
    validate_request(request)
    if args.print_scope:
        print(read_scope(request))
        return 0
    if args.print_endpoint:
        print(READ_ENDPOINTS[read_scope(request)])
        return 0
    if not args.machine_read or not args.output_dir:
        parser.error("machine-read and output-dir required for encryption")
    envelope = encrypt_machine_read(
        _load(args.machine_read), request, output_dir=args.output_dir,
        observed_run_id=args.observed_run_id, observed_workflow_sha=args.observed_workflow_sha,
    )
    print(
        json.dumps(
            {
                "schema": ("mmibkr.promotion_census_read_bridge_receipt.v1"
                           if envelope["schema"] == PROMOTION_ENVELOPE_SCHEMA
                           else "mmibkr.live_presentation_read_bridge_receipt.v1" if envelope["schema"] == LIVE_ENVELOPE_SCHEMA
                           else "mmibkr.operator_snapshot_read_bridge_receipt.v1"),
                "request_id": envelope["request_id"],
                "recipient_key_id": envelope["recipient_key_id"],
                "ciphertext_sha256": envelope["ciphertext_sha256"],
                "chunk_count": len(envelope["chunks"]),
                "plaintext_published": False,
                "broker_mutation_authority": False,
                "live_execution_allowed": False,
            },
            sort_keys=True,
        )
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
