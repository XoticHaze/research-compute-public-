"""V2 metadata binding for the existing signed A1 public compute exchange.

Source-only until the independently approved placement issuer, durable nonce
claim, pinned harness and generic executor are admitted. Reuses the existing
P-256/AES-GCM envelope; no new key custody, network, dispatcher or launch path.
All job and terminal semantics stay inside ciphertext. In particular, a
public worker recipient key is NOT authentication of a request sender.
"""
from __future__ import annotations

import base64
import hashlib
import json
import re
import time
from typing import Any

from cryptography.hazmat.primitives.asymmetric import ec, ed25519
from .opaque_bidirectional_capsule_p256_aesgcm_v1 import seal, open_capsule

REQUEST = "commandcenter.private_placed_job.v2"
RESULT = "commandcenter.private_placed_result.v2"
DOMAIN = b"commandcenter.private_placed_job.v2\x00"
MAX_INNER = 1048576 - 8
HEX64 = re.compile(r"[0-9a-f]{64}")
HEX40 = re.compile(r"[0-9a-f]{40}")
KEY = re.compile(r"sha256:[0-9a-f]{64}")
RUN = re.compile(r"[1-9][0-9]{0,19}")
IDENT = re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]{0,127}")
NONCE = re.compile(r"[0-9a-f]{32}")
BINDING = {"run_id", "run_attempt", "grant_id", "harness_sha", "worker_key_id"}
INVOCATION = {"schema", "job_id", "job_sha256", "compute_id", "executor_kind",
              "repository", "entrypoint", "portable_session",
              "expected_receipt_schema", "state"}
BODY = {"schema", "binding", "issuer_id", "placement_nonce", "issued_at",
        "not_after", "invocation", "source_commit", "return_public_b64"}
TERMINAL = {"schema", "binding", "request_sha256", "job_id", "job_sha256",
            "terminal_receipt", "cleanup_contract"}
CLEANUP = "PROCESS_EXIT_NO_PLAINTEXT_ARTIFACT"


class Held(ValueError):
    pass


def need(condition: bool, code: str) -> None:
    if not condition:
        raise Held(code)


def canonical(node: Any) -> bytes:
    try:
        raw = json.dumps(node, sort_keys=True, separators=(",", ":"),
                         ensure_ascii=True, allow_nan=False).encode("ascii")
    except (ValueError, TypeError, UnicodeError):
        raise Held("PRIVATE_V2_JSON_REJECTED") from None
    need(len(raw) <= MAX_INNER, "PRIVATE_V2_SIZE_REJECTED")
    return raw


def _unique(pairs):
    result = {}
    for name, value in pairs:
        need(name not in result, "PRIVATE_V2_DUPLICATE_FIELD")
        result[name] = value
    return result


def parse(raw: bytes) -> dict:
    need(len(raw) <= MAX_INNER, "PRIVATE_V2_SIZE_REJECTED")
    try:
        value = json.loads(raw, object_pairs_hook=_unique)
    except (ValueError, UnicodeError):
        raise Held("PRIVATE_V2_JSON_REJECTED") from None
    need(isinstance(value, dict) and canonical(value) == raw, "PRIVATE_V2_NONCANONICAL")
    return value


def valid(pattern, value) -> bool:
    return isinstance(value, str) and pattern.fullmatch(value) is not None


def validate_binding(binding: dict) -> None:
    need(isinstance(binding, dict) and set(binding) == BINDING,
         "PRIVATE_V2_BINDING_FIELDS")
    need(valid(RUN, binding["run_id"]) and type(binding["run_attempt"]) is int
         and binding["run_attempt"] == 1 and valid(IDENT, binding["grant_id"])
         and valid(HEX40, binding["harness_sha"])
         and valid(KEY, binding["worker_key_id"]), "PRIVATE_V2_BINDING_INVALID")


def validate_invocation(invocation: dict) -> None:
    need(isinstance(invocation, dict) and set(invocation) == INVOCATION,
         "PRIVATE_V2_INVOCATION_FIELDS")
    need(invocation["schema"] == "commandcenter.compute_invocation.v1"
         and invocation["state"] == "READY_TO_LAUNCH"
         and invocation["executor_kind"] == "github_actions_generic"
         and valid(HEX64, invocation["job_sha256"])
         and isinstance(invocation["portable_session"], dict),
         "PRIVATE_V2_INVOCATION_INVALID")
    for name in ("job_id", "compute_id", "repository", "entrypoint",
                 "expected_receipt_schema"):
        value = invocation[name]
        need(isinstance(value, str) and 0 < len(value) <= 256,
             "PRIVATE_V2_INVOCATION_INVALID")
    canonical(invocation)


def public_key_id(public_b64: str) -> str:
    try:
        raw = base64.b64decode(public_b64, validate=True)
        need(len(raw) == 33 and raw[0] in (2, 3), "PRIVATE_V2_RECIPIENT_INVALID")
        ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), raw)
    except (ValueError, TypeError, IndexError):
        raise Held("PRIVATE_V2_RECIPIENT_INVALID") from None
    return "sha256:" + hashlib.sha256(raw).hexdigest()


def validate_body(body: dict, expected_binding: dict, *, now: int) -> None:
    validate_binding(expected_binding)
    need(isinstance(body, dict) and set(body) == BODY
         and body["schema"] == REQUEST and body["binding"] == expected_binding,
         "PRIVATE_V2_REQUEST_BINDING")
    validate_invocation(body["invocation"])
    need(valid(HEX40, body["source_commit"]), "PRIVATE_V2_SOURCE_COMMIT")
    need(valid(IDENT, body["issuer_id"]) and valid(NONCE, body["placement_nonce"])
         and type(body["issued_at"]) is int and type(body["not_after"]) is int
         and body["issued_at"] <= now + 30
         and body["issued_at"] < body["not_after"] <= body["issued_at"] + 300
         and now < body["not_after"], "PRIVATE_V2_AUTHORIZATION_WINDOW")
    public_key_id(body["return_public_b64"])


def signing_bytes(body: dict) -> bytes:
    """Separate domain from PLACED receipts; sign only after private nonce claim."""
    return DOMAIN + canonical(body)


def verify_request(wrapper: dict, *, expected_binding: dict,
                   trusted_issuer_id: str, trusted_ed25519_public_b64: str,
                   now: int | None = None) -> dict:
    """Worker-side check. Trust anchor is from pinned policy, NOT the capsule."""
    need(isinstance(wrapper, dict) and set(wrapper) == {"body", "signature_b64"},
         "PRIVATE_V2_WRAPPER_FIELDS")
    body = wrapper["body"]
    validate_body(body, expected_binding, now=int(time.time()) if now is None else now)
    need(body["issuer_id"] == trusted_issuer_id, "PRIVATE_V2_ISSUER_MISMATCH")
    try:
        public = base64.b64decode(trusted_ed25519_public_b64, validate=True)
        signature = base64.b64decode(wrapper["signature_b64"], validate=True)
        need(len(public) == 32 and len(signature) == 64, "PRIVATE_V2_SIGNATURE_SHAPE")
        ed25519.Ed25519PublicKey.from_public_bytes(public).verify(signature, signing_bytes(body))
    except Exception:
        raise Held("PRIVATE_V2_SIGNATURE_REJECTED") from None
    return body


def seal_request(wrapper: dict, *, worker_public_b64: str,
                 expected_binding: dict, trusted_issuer_id: str,
                 trusted_ed25519_public_b64: str) -> dict:
    verify_request(wrapper, expected_binding=expected_binding,
                   trusted_issuer_id=trusted_issuer_id,
                   trusted_ed25519_public_b64=trusted_ed25519_public_b64)
    need(public_key_id(worker_public_b64) == expected_binding["worker_key_id"],
         "PRIVATE_V2_WORKER_KEY_MISMATCH")
    return seal(canonical(wrapper), recipient_public_b64=worker_public_b64,
                run_id=expected_binding["run_id"], direction="request")


def open_request(envelope: dict, *, worker_private_b64: str,
                 expected_binding: dict, trusted_issuer_id: str,
                 trusted_ed25519_public_b64: str) -> dict:
    validate_binding(expected_binding)
    need(isinstance(envelope, dict)
         and envelope.get("recipient_key_id") == expected_binding["worker_key_id"],
         "PRIVATE_V2_WORKER_KEY_MISMATCH")
    wrapper = parse(open_capsule(envelope, recipient_private_b64=worker_private_b64,
                                expected_run_id=expected_binding["run_id"],
                                expected_direction="request"))
    return verify_request(wrapper, expected_binding=expected_binding,
                          trusted_issuer_id=trusted_issuer_id,
                          trusted_ed25519_public_b64=trusted_ed25519_public_b64)


def terminal_for(body: dict, receipt: dict) -> dict:
    invocation = body["invocation"]
    need(isinstance(receipt, dict)
         and receipt.get("schema") == invocation["expected_receipt_schema"]
         and receipt.get("job_sha256") == invocation["job_sha256"],
         "PRIVATE_V2_TERMINAL_IDENTITY")
    terminal = {"schema": RESULT, "binding": body["binding"],
                "request_sha256": hashlib.sha256(canonical(body)).hexdigest(),
                "job_id": invocation["job_id"], "job_sha256": invocation["job_sha256"],
                "terminal_receipt": receipt, "cleanup_contract": CLEANUP}
    canonical(terminal)
    return terminal


def seal_terminal(body: dict, receipt: dict) -> dict:
    """Call only after the fixed admitted executor has completed its cleanup."""
    return seal(canonical(terminal_for(body, receipt)),
                recipient_public_b64=body["return_public_b64"],
                run_id=body["binding"]["run_id"], direction="result")


def open_terminal(envelope: dict, *, body: dict, return_private_b64: str) -> dict:
    """Private caller still must verify source/output contract and consume ACK."""
    terminal = parse(open_capsule(envelope, recipient_private_b64=return_private_b64,
                                 expected_run_id=body["binding"]["run_id"],
                                 expected_direction="result"))
    need(set(terminal) == TERMINAL
         and terminal == terminal_for(body, terminal.get("terminal_receipt")),
         "PRIVATE_V2_TERMINAL_BINDING")
    return terminal["terminal_receipt"]
