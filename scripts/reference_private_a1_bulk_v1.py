"""Review-only reusable bulk result codec for the existing V2 A1 terminal.

No network, uploader, dispatcher, admission or cache import. The caller supplies a
private seekable staging stream and a create-only neutral chunk sink. The private
receiver supplies the *existing authenticated V2 terminal* and the same run's
ciphertext artifact reader, validates all bytes, then separately imports them.
The incumbent direct result path is unchanged.
"""
from __future__ import annotations

import hashlib
import hmac
import json
from . import reference_private_placed_job_v2 as protocol
from .opaque_bidirectional_capsule_p256_aesgcm_v1 import seal, open_capsule

SCHEMA = "commandcenter.private_a1_bulk_object.v1"
CHUNK = "commandcenter.private_a1_bulk_chunk.v1"
# Exact existing one-MiB A1 bucket including its eight-byte length prefix.
HEADER_MAX = 2048
CHUNK_BYTES = 1048576 - 8 - 4 - HEADER_MAX
MAX_OBJECT_BYTES = 4 * 1024**3  # existing Media Engine cache per-object limit
FIELDS = {"schema", "binding_sha256", "slot", "bytes", "sha256", "count",
          "chunk_bytes", "ciphertext_sequence_sha256"}
HEADER = {"schema", "binding_sha256", "slot", "index", "count", "chunk_sha256"}
MAX_ENVELOPE_BYTES = 1400000  # 1MiB A1 ciphertext base64 plus fixed envelope

def _sha(data):
    return hashlib.sha256(data).hexdigest()

def _need(ok, code):
    protocol.need(bool(ok), code)

def _hex(value):
    return protocol.valid(protocol.HEX64, value)

def _binding(body):
    # Same decrypted signed request identity used by incumbent terminal_for().
    # Includes run/attempt/grant/harness/worker, invocation, nonce and recipient.
    return _sha(protocol.canonical(body))

def _neutral_name(slot, index):
    # No object names, hashes, sizes or payment/source metadata outside A1.
    return f"{slot:04d}-{index:08d}.json"

def _count(size):
    return (size + CHUNK_BYTES - 1) // CHUNK_BYTES

def _manifest_base(body, slot, size, digest):
    _need(type(slot) is int and 0 <= slot <= 9999, "V2_BULK_SLOT")
    _need(type(size) is int and 0 < size <= MAX_OBJECT_BYTES
          and _hex(digest), "V2_BULK_OBJECT_IDENTITY")
    return {"schema": SCHEMA, "binding_sha256": _binding(body), "slot": slot,
            "bytes": size, "sha256": digest, "count": _count(size),
            "chunk_bytes": CHUNK_BYTES}

def _sequence_add(digest, wire):
    digest.update(len(wire).to_bytes(8, "big"))
    digest.update(wire)

def _header(base, index, payload):
    return {"schema": CHUNK, "binding_sha256": base["binding_sha256"],
            "slot": base["slot"], "index": index, "count": base["count"],
            "chunk_sha256": _sha(payload)}

def seal_object(source, *, body, slot, size, digest, put):
    """Stream a cache object into one neutral ciphertext file per A1 chunk.

    put(name, bytes) must be create-only in the same run's artifact staging.
    Returned manifest stays private inside the verified V2 terminal receipt.
    If any failure occurs, caller must discard the entire staged artifact.
    """
    base = _manifest_base(body, slot, size, digest)
    full = hashlib.sha256()
    sequence = hashlib.sha256()
    remaining = size
    for index in range(base["count"]):
        wanted = min(CHUNK_BYTES, remaining)
        payload = source.read(wanted)
        _need(isinstance(payload, bytes) and len(payload) == wanted, "V2_BULK_SHORT_SOURCE")
        header = protocol.canonical(_header(base, index, payload))
        _need(len(header) <= HEADER_MAX, "V2_BULK_HEADER")
        plaintext = len(header).to_bytes(4, "big") + header + payload
        envelope = seal(plaintext, recipient_public_b64=body["return_public_b64"],
                        run_id=body["binding"]["run_id"], direction="result")
        # Only ciphertext envelope and neutral sequential file names are public.
        wire = json.dumps(envelope, sort_keys=True, separators=(",", ":")).encode("utf-8")
        _need(len(wire) <= MAX_ENVELOPE_BYTES, "V2_BULK_ENVELOPE_SIZE")
        put(_neutral_name(slot, index), wire)
        _sequence_add(sequence, wire)
        full.update(payload)
        remaining -= wanted
    _need(remaining == 0 and source.read(1) == b""
          and hmac.compare_digest(full.hexdigest(), digest), "V2_BULK_SOURCE_CHANGED")
    return dict(base, ciphertext_sequence_sha256=sequence.hexdigest())

def _validated_manifest(body, receipt, slot):
    manifests = receipt.get("private_bulk_objects")
    _need(isinstance(manifests, list) and manifests, "V2_BULK_MANIFESTS")
    slots = []
    selected = None
    for manifest in manifests:
        _need(isinstance(manifest, dict) and set(manifest) == FIELDS, "V2_BULK_MANIFEST")
        base = _manifest_base(body, manifest["slot"], manifest["bytes"], manifest["sha256"])
        _need(all(type(manifest[k]) is type(v) and manifest[k] == v for k, v in base.items())
              and _hex(manifest["ciphertext_sequence_sha256"]), "V2_BULK_MANIFEST_IDENTITY")
        slots.append(manifest["slot"])
        if manifest["slot"] == slot:
            selected = manifest
    _need(len(set(slots)) == len(slots) and selected is not None, "V2_BULK_SLOT_IDENTITY")
    return selected

def open_object(terminal_envelope, *, body, return_private_b64, slot, get, staging):
    """Verify same-run terminal + ordered A1 chunks to an isolated private sink.

    get(name) returns exact bounded artifact member bytes from authenticated run.
    staging must be empty, seekable and private; on error it is truncated. The
    verified receiver may import it only after this call returns successfully.
    The caller must still perform owning cache/media receipt and private ACK.
    """
    _need(staging.tell() == 0 and staging.seek(0, 2) == 0, "V2_BULK_STAGING_NOT_EMPTY")
    staging.seek(0)
    try:
        receipt = protocol.open_terminal(terminal_envelope, body=body,
                                         return_private_b64=return_private_b64)
        manifest = _validated_manifest(body, receipt, slot)
        full = hashlib.sha256()
        sequence = hashlib.sha256()
        remaining = manifest["bytes"]
        for index in range(manifest["count"]):
            wire = get(_neutral_name(slot, index))
            _need(isinstance(wire, bytes) and 0 < len(wire) <= MAX_ENVELOPE_BYTES,
                  "V2_BULK_ENVELOPE_SIZE")
            _sequence_add(sequence, wire)
            # Envelope exceeds the V2 canonical payload cap at the 1MiB bucket;
            # parse strictly and independently, then use the incumbent A1 opener.
            envelope = json.loads(wire, object_pairs_hook=protocol._unique)
            plaintext = open_capsule(envelope, recipient_private_b64=return_private_b64,
                                     expected_run_id=body["binding"]["run_id"],
                                     expected_direction="result")
            _need(len(plaintext) >= 4, "V2_BULK_HEADER")
            length = int.from_bytes(plaintext[:4], "big")
            _need(0 < length <= HEADER_MAX and len(plaintext) >= 4+length, "V2_BULK_HEADER")
            header = protocol.parse(plaintext[4:4+length])
            payload = plaintext[4+length:]
            expected = _header(manifest, index, payload)
            _need(set(header) == HEADER and all(type(header[k]) is type(v) and header[k] == v
                  for k, v in expected.items()) and len(payload) == min(CHUNK_BYTES, remaining),
                  "V2_BULK_CHUNK_IDENTITY")
            _need(staging.write(payload) == len(payload), "V2_BULK_STAGING_WRITE")
            remaining -= len(payload)
            full.update(payload)
        _need(remaining == 0 and hmac.compare_digest(full.hexdigest(), manifest["sha256"])
              and hmac.compare_digest(sequence.hexdigest(), manifest["ciphertext_sequence_sha256"]),
              "V2_BULK_REASSEMBLY_IDENTITY")
        staging.flush()
        staging.seek(0)
        return {k: manifest[k] for k in ("slot", "bytes", "sha256")}
    except BaseException:
        staging.seek(0)
        staging.truncate(0)
        raise
