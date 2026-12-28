#!/usr/bin/env python3
"""Exact owner-reviewed origin commitment for the existing private observation bridge.

The public receipt is a keyed commitment only. No private path, key, token,
account number, or broker permission is emitted. Immutable reviewed publisher
must compare this commitment before reading Git or requesting OIDC.
"""
import base64
import hashlib
import hmac
import json
import os
import re

DOMAIN=b"mmibkr.pi.observation.origin.commitment.v1\0"
ACCOUNT_PREFIX="pi-node/observations"

def origin_commitment(env=os.environ):
    key_hex=env.get("PI_BOT_PRIVATE_RECEIPT_HMAC_KEY_HEX","")
    repo=env.get("PI_OUTBOX_REPO","")
    ref=env.get("PI_OUTBOX_REF","")
    prefix=env.get("PI_OUTBOX_PREFIX","")
    opaque=env.get("PI_OUTBOX_OPAQUE_BINDING_ID","")
    root_key=env.get("PI_BOT_ROOT_VERIFY_KEY_ID","")
    root_source=env.get("PI_BOT_ROOT_SIGNER_SOURCE_SHA256","")
    if (not re.fullmatch(r"[0-9a-f]{64}",key_hex)
            or not re.fullmatch(r"[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+",repo)
            or not re.fullmatch(r"[A-Za-z0-9_.-]+",ref)
            or not prefix or prefix != prefix.strip("/") or
            any(not re.fullmatch(r"[A-Za-z0-9_.-]+",p) or p==".." for p in prefix.split("/"))
            or not re.fullmatch(r"[A-Za-z0-9_-]{24,128}",opaque)
            or not re.fullmatch(r"[A-Za-z0-9_-]{8,100}",root_key)
            or not re.fullmatch(r"[0-9a-f]{64}",root_source)):
        raise ValueError("ORIGIN_COMMITMENT_FIELDS_HELD")
    pub=base64.b64decode(env.get("PI_BOT_ROOT_VERIFY_PUBKEY_B64",""),validate=True)
    if len(pub)!=32:
        raise ValueError("ORIGIN_COMMITMENT_KEY_HELD")
    payload=json.dumps({"repo":repo,"ref":ref,"bot_prefix":prefix,"account_prefix":ACCOUNT_PREFIX,
        "opaque_binding":opaque,"root_key_id":root_key,"root_source_sha256":root_source,
        "root_pubkey_sha256":hashlib.sha256(pub).hexdigest()},
        sort_keys=True,separators=(",",":"),ensure_ascii=True).encode("ascii")
    return hmac.new(bytes.fromhex(key_hex),DOMAIN+payload,hashlib.sha256).hexdigest()

def verify_origin(expected,env=os.environ):
    if not re.fullmatch(r"[0-9a-f]{64}",expected) or expected=="0"*64:
        raise ValueError("ORIGIN_COMMITMENT_NOT_APPROVED")
    if not hmac.compare_digest(origin_commitment(env),expected):
        raise ValueError("ORIGIN_COMMITMENT_MISMATCH")

if __name__=="__main__":
    try:
        value=origin_commitment()
    except Exception:
        raise SystemExit("PI_OBSERVATION_ORIGIN_COMMITMENT_HELD") from None
    print(json.dumps({"schema":"mmibkr.pi.observation.origin.commitment.receipt.v1",
                      "commitment_sha256":value,"private_metadata_emitted":False,
                      "provider_mutation_attempted":False,"publisher_enable_attempted":False},
                     sort_keys=True))
