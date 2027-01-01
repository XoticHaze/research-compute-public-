"""Inert A1 request-direction bulk input review, no transport/admission.
Sender uses actual authenticated worker offer and owner data; receiver runs only
after existing signed request verification. Existing approved object custody
must supply create-only PUT / exact GET operations. No provider calls here.
"""
import hashlib,hmac,json
from . import reference_private_placed_job_v2 as protocol
from .opaque_bidirectional_capsule_p256_aesgcm_v1 import seal,open_capsule

CHUNK_BYTES=1048576-8-4-2048
MAX_OBJECT=4*1024**3
MAX_HEADER=2048
MAX_WIRE=1400000
SCHEMA="commandcenter.private_a1_bulk_input.v1"

def need(ok,code):protocol.need(bool(ok),code)
def sha(b):return hashlib.sha256(b).hexdigest()
def binding(body):
    # Exclude only the future authenticated manifest to avoid hash circularity.
    # Existing signed request wrapper signs full body INCLUDING manifest.
    inv=dict(body["invocation"]);session=dict(inv["portable_session"])
    session.pop("private_bulk_input",None)
    # Fixed CPU draft input only: final asset IDs and authorization times
    # are established after sealing/upload; the signed wrapper binds them.
    cpu=session.get("schema")=="incomeengine.private_native_transcription_session.v1"
    if cpu:session.pop("private_bulk_transport",None)
    inv["portable_session"]=session
    projection=dict(body,invocation=inv)
    if cpu:projection.pop("issued_at",None);projection.pop("not_after",None)
    return sha(protocol.canonical(projection))
def count(size):return (size+CHUNK_BYTES-1)//CHUNK_BYTES
def name(slot,i):return f"{slot:04d}-{i:08d}.json"
def seq_add(h,wire):h.update(len(wire).to_bytes(8,"big"));h.update(wire)
def base(body,slot,size,digest):
    need(type(slot)is int and 0<=slot<=9999 and type(size)is int and 0<size<=MAX_OBJECT
         and protocol.valid(protocol.HEX64,digest),"V2_INPUT_OBJECT")
    return {"schema":SCHEMA,"binding_sha256":binding(body),"slot":slot,"bytes":size,
            "sha256":digest,"count":count(size),"chunk_bytes":CHUNK_BYTES}
def header(m,i,p):
    return {"schema":SCHEMA,"binding_sha256":m["binding_sha256"],"slot":m["slot"],
            "index":i,"count":m["count"],"chunk_sha256":sha(p)}
def seal_input(source,*,body,worker_public_b64,slot,size,digest,put):
    """put(neutral member, ciphertext) only to independently admitted custody.
    No signed request publication until all objects and exact manifests complete.
    """
    need(protocol.public_key_id(worker_public_b64)==body["binding"]["worker_key_id"],"V2_INPUT_WORKER_OFFER")
    m=base(body,slot,size,digest);full=hashlib.sha256();seq=hashlib.sha256();left=size
    for i in range(m["count"]):
        p=source.read(min(CHUNK_BYTES,left))
        need(isinstance(p,bytes) and len(p)==min(CHUNK_BYTES,left),"V2_INPUT_SHORT")
        h=protocol.canonical(header(m,i,p));need(len(h)<=MAX_HEADER,"V2_INPUT_HEADER")
        wire=json.dumps(seal(len(h).to_bytes(4,"big")+h+p,recipient_public_b64=worker_public_b64,
                 run_id=body["binding"]["run_id"],direction="request"),sort_keys=True,separators=(",",":")).encode()
        need(len(wire)<=MAX_WIRE,"V2_INPUT_WIRE")
        put(name(slot,i),wire);seq_add(seq,wire);full.update(p);left-=len(p)
    need(left==0 and source.read(1)==b"" and hmac.compare_digest(full.hexdigest(),digest),"V2_INPUT_SOURCE_CHANGED")
    return dict(m,ciphertext_sequence_sha256=seq.hexdigest())
def open_input(*,verified_body,worker_private_b64,slot,get,staging):
    """verified_body only from incumbent open_request, after ticket/issuer proof.
    get must be authenticated exact same-run object custody, not caller URL.
    staging empty private stream; no import/execution until all slots verified.
    """
    listed=verified_body["invocation"]["portable_session"]["private_bulk_input"]
    need(isinstance(listed,list) and listed,"V2_INPUT_MANIFEST")
    seen=set();m=None
    for item in listed:
        b=base(verified_body,item["slot"],item["bytes"],item["sha256"])
        need(set(item)==set(b)|{"ciphertext_sequence_sha256"}
             and all(type(item[k]) is type(v) and item[k]==v for k,v in b.items())
             and protocol.valid(protocol.HEX64,item["ciphertext_sequence_sha256"])
             and item["slot"] not in seen,"V2_INPUT_MANIFEST_IDENTITY")
        seen.add(item["slot"])
        if item["slot"]==slot:m=item
    need(m is not None and staging.tell()==0 and staging.seek(0,2)==0,"V2_INPUT_SLOT")
    staging.seek(0);full=hashlib.sha256();seq=hashlib.sha256();left=m["bytes"]
    try:
        for i in range(m["count"]):
            wire=get(name(slot,i));need(isinstance(wire,bytes) and 0<len(wire)<=MAX_WIRE,"V2_INPUT_WIRE")
            seq_add(seq,wire)
            raw=open_capsule(json.loads(wire,object_pairs_hook=protocol._unique),
                 recipient_private_b64=worker_private_b64,expected_run_id=verified_body["binding"]["run_id"],expected_direction="request")
            need(len(raw)>=4,"V2_INPUT_HEADER");n=int.from_bytes(raw[:4],"big")
            need(0<n<=MAX_HEADER and len(raw)>=4+n,"V2_INPUT_HEADER")
            h=protocol.parse(raw[4:4+n]);p=raw[4+n:]
            expected=header(m,i,p)
            need(h==expected and all(type(h[k]) is type(v) for k,v in expected.items()) and len(p)==min(CHUNK_BYTES,left),"V2_INPUT_ORDER")
            need(staging.write(p)==len(p),"V2_INPUT_WRITE");full.update(p);left-=len(p)
        need(left==0 and hmac.compare_digest(full.hexdigest(),m["sha256"]) and hmac.compare_digest(seq.hexdigest(),m["ciphertext_sequence_sha256"]),"V2_INPUT_DIGEST")
        staging.flush();staging.seek(0);return {"slot":slot,"bytes":m["bytes"],"sha256":m["sha256"]}
    except BaseException:
        staging.seek(0);staging.truncate(0);raise
