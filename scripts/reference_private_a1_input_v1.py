"""Request-direction companion of the existing run-bound A1 bulk codec.

The verified signed request contains the slot/size/plaintext digest inventory.
There is no circular ciphertext commitment in that request: every authenticated
chunk is bound to the whole request body, slot, index and plaintext digest, and
the assembled object must match the independently signed size and SHA256.
The caller supplies the existing create-only Git relay and exact-run reader.
No network, credential, grant or public plaintext handling is added here.
"""
from __future__ import annotations
import base64
import hashlib
import hmac
import json
from . import reference_private_placed_job_v2 as protocol
from . import reference_private_a1_bulk_v1 as bulk
from .opaque_bidirectional_capsule_p256_aesgcm_v1 import seal, open_capsule

SCHEMA = "commandcenter.private_a1_input_chunk.v1"


def _spec(body, slot):
    inputs = body["invocation"]["portable_session"]["inputs"]
    protocol.need(type(inputs) is list and 1 <= len(inputs) <= 16, "V2_INPUT_MANIFEST")
    slots = []
    chosen = None
    for row in inputs:
        protocol.need(type(row) is dict and set(row) == {"slot","bytes","sha256"}, "V2_INPUT_MANIFEST")
        base = bulk._manifest_base(body,row["slot"],row["bytes"],row["sha256"])
        slots.append(row["slot"])
        if row["slot"] == slot:
            chosen = base
    protocol.need(len(slots)==len(set(slots)) and chosen is not None, "V2_INPUT_SLOT")
    return chosen


def _header(base,index,payload):
    return {**bulk._header(base,index,payload),"schema":SCHEMA}


def seal_input(source, *, body, slot, worker_public_b64, put):
    """Call after the existing authenticated offer/bind, before worker reads."""
    base = _spec(body,slot)
    protocol.need("sha256:"+hashlib.sha256(base64.b64decode(worker_public_b64,validate=True)).hexdigest()==body["binding"]["worker_key_id"],"V2_INPUT_WORKER_KEY")
    remaining = base["bytes"]
    full = hashlib.sha256()
    for index in range(base["count"]):
        size = min(bulk.CHUNK_BYTES,remaining)
        payload = source.read(size)
        protocol.need(type(payload) is bytes and len(payload)==size,"V2_INPUT_SHORT")
        header = protocol.canonical(_header(base,index,payload))
        protocol.need(len(header)<=bulk.HEADER_MAX,"V2_INPUT_HEADER")
        envelope = seal(len(header).to_bytes(4,"big")+header+payload,
                        recipient_public_b64=worker_public_b64,
                        run_id=body["binding"]["run_id"],direction="request")
        wire = json.dumps(envelope,sort_keys=True,separators=(",",":")).encode()
        protocol.need(len(wire)<=bulk.MAX_ENVELOPE_BYTES,"V2_INPUT_ENVELOPE")
        put(bulk._neutral_name(slot,index),wire)
        full.update(payload); remaining -= size
    protocol.need(remaining==0 and source.read(1)==b"" and
                  hmac.compare_digest(full.hexdigest(),base["sha256"]),"V2_INPUT_SOURCE_CHANGED")
    return {k:base[k] for k in ("slot","bytes","sha256")}


def open_input(*,body,slot,worker_private_b64,get,staging):
    """Call only after incumbent V2 open_request verifies signer and run."""
    base = _spec(body,slot)
    protocol.need(staging.tell()==0 and staging.seek(0,2)==0,"V2_INPUT_STAGING")
    staging.seek(0)
    remaining = base["bytes"]; full = hashlib.sha256()
    try:
        for index in range(base["count"]):
            wire = get(bulk._neutral_name(slot,index))
            protocol.need(type(wire) is bytes and 0<len(wire)<=bulk.MAX_ENVELOPE_BYTES,"V2_INPUT_ENVELOPE")
            envelope = json.loads(wire,object_pairs_hook=protocol._unique)
            raw = open_capsule(envelope,recipient_private_b64=worker_private_b64,
                               expected_run_id=body["binding"]["run_id"],expected_direction="request")
            protocol.need(len(raw)>=4,"V2_INPUT_HEADER")
            length = int.from_bytes(raw[:4],"big")
            protocol.need(0<length<=bulk.HEADER_MAX and len(raw)>=4+length,"V2_INPUT_HEADER")
            header = protocol.parse(raw[4:4+length]); payload = raw[4+length:]
            protocol.need(header==_header(base,index,payload) and len(payload)==min(bulk.CHUNK_BYTES,remaining),"V2_INPUT_CHUNK")
            protocol.need(staging.write(payload)==len(payload),"V2_INPUT_WRITE")
            full.update(payload); remaining -= len(payload)
        protocol.need(remaining==0 and hmac.compare_digest(full.hexdigest(),base["sha256"]),"V2_INPUT_DIGEST")
        staging.flush(); staging.seek(0)
        return {k:base[k] for k in ("slot","bytes","sha256")}
    except BaseException:
        staging.seek(0); staging.truncate(0)
        raise


def run_relay_reader(run_id, *, timeout_seconds=900):
    """Fixed existing public proof relay; returns ciphertext only.
    Caller invokes after signed request verification. One absolute deadline
    applies to all chunks; no caller-controlled host, path, token, or redirect.
    """
    import re
    import time
    from urllib.request import Request, build_opener, HTTPRedirectHandler
    from urllib.error import HTTPError
    protocol.need(type(run_id) is str and run_id.isdigit(),"V2_INPUT_RUN")
    class NoRedirect(HTTPRedirectHandler):
        def redirect_request(self,*args,**kwargs):
            raise ValueError("V2_INPUT_REDIRECT")
    opener=build_opener(NoRedirect())
    deadline=time.monotonic()+timeout_seconds
    def get(name):
        protocol.need(re.fullmatch(r"[0-9]{4}-[0-9]{8}\.json",name) is not None,"V2_INPUT_NAME")
        url=("https://raw.githubusercontent.com/XoticHaze/research-compute-public-/main/proof/live/"
             +run_id+"/inputs/"+name)
        while time.monotonic()<deadline:
            try:
                with opener.open(Request(url,headers={"User-Agent":"cc-reference-v2-input","Cache-Control":"no-cache"}),timeout=30) as resp:
                    raw=resp.read(bulk.MAX_ENVELOPE_BYTES+1)
                protocol.need(0<len(raw)<=bulk.MAX_ENVELOPE_BYTES,"V2_INPUT_ENVELOPE")
                return raw
            except HTTPError as exc:
                if exc.code not in (404,429,500,502,503,504):raise
                time.sleep(2)
        raise TimeoutError("V2_INPUT_RELAY_TIMEOUT")
    return get
