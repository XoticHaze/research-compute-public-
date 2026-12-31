"""Same-run GitHub ciphertext artifact bridge for the existing A1 V2 bulk codec.

Review-only shared library. The worker stages only ciphertext files; the existing
workflow uploader publishes that directory. The private coordinator invokes its
authenticated GitHub artifact listing/download and passes those native metadata
and ZIP bytes here. No credentials, requests, dispatch, or policy changes.
"""
from __future__ import annotations

import hashlib
import hmac
import stat
import zipfile
from pathlib import Path

from . import reference_private_placed_job_v2 as protocol
from . import reference_private_a1_bulk_v1 as bulk

NAME = "reference-v2-bulk"
SCHEMA = "commandcenter.private_a1_bulk_artifact.v1"
REPO_ID = 1358005162

def need(ok, code):
    protocol.need(bool(ok), code)

def stage_artifact(objects, *, body, directory):
    """objects: (numeric slot, readable source stream, expected size, SHA256).

    The caller creates the encrypted terminal with returned private manifest.
    Only this directory is eligible for upload-artifact, never its parent.
    On failure delete the entire stage; no terminal may be published.
    """
    directory = Path(directory)
    need(directory.parent.resolve() == directory.parent.absolute()
         and not directory.exists(), "V2_BULK_STAGE_PATH")
    directory.mkdir(mode=0o700)
    def put(name, wire):
        with (directory / name).open("xb") as f:
            f.write(wire)
    return seal_artifact(objects,body=body,put=put)

def seal_artifact(objects, *, body, put):
    """Common ciphertext packer for the existing artifact staging writer."""
    manifests = []
    slots = set()
    for slot, source, size, digest in objects:
        need(slot not in slots, "V2_BULK_SLOT_DUPLICATE")
        slots.add(slot)
        manifests.append(bulk.seal_object(source, body=body, slot=slot,
                                          size=size, digest=digest, put=put))
    need(bool(manifests), "V2_BULK_EMPTY_ARTIFACT")
    return {"private_bulk_artifact":{"schema":SCHEMA,"name":NAME},
            "private_bulk_objects":manifests}

def authenticated_artifact(artifacts, *, body, expected_head_sha):
    """Consume authenticated, same-run GitHub artifact listing metadata.

    Caller must use the existing authenticated connector, not browser metadata,
    request-supplied records or a remote URL. Prior verified same-run/attempt
    context supplies expected_head_sha. Locate the unique fixed-name artifact.
    """
    need(body["binding"]["run_attempt"] == 1 and
         protocol.valid(protocol.HEX40, expected_head_sha), "V2_BULK_ARTIFACT_RUN")
    matches = [x for x in artifacts if isinstance(x, dict) and x.get("name")==NAME]
    need(len(matches)==1, "V2_BULK_ARTIFACT_UNIQUE")
    item=matches[0]; run=item.get("workflow_run")
    need(isinstance(run,dict) and type(run.get("id")) is int
         and str(run["id"])==body["binding"]["run_id"]
         and run.get("repository_id")==REPO_ID and run.get("head_repository_id")==REPO_ID
         and run.get("head_branch")=="main" and run.get("head_sha")==expected_head_sha
         and type(item.get("id")) is int and item["id"]>0 and item.get("expired") is False
         and type(item.get("size_in_bytes")) is int and item["size_in_bytes"]>0
         and protocol.valid(protocol.KEY,item.get("digest")), "V2_BULK_ARTIFACT_IDENTITY")
    return item

def receive_artifact(terminal, *, body, return_private_b64, artifact_metadata,
                     expected_head_sha, zip_stream, create_staging):
    """Verify entire artifact then each A1 object; import only after return.

    artifact_metadata is the real authenticated same-run listing (not an
    untrusted input). zip_stream is a private seekable stream from the exact
    authenticated artifact ID download. create_staging(slot) returns an empty
    private seekable stream. On any failure all created staging is truncated.
    """
    receipt=protocol.open_terminal(terminal,body=body,return_private_b64=return_private_b64)
    need(receipt.get("private_bulk_artifact")=={"schema":SCHEMA,"name":NAME},
         "V2_BULK_ARTIFACT_MANIFEST")
    manifests=receipt.get("private_bulk_objects")
    need(isinstance(manifests,list) and bool(manifests),"V2_BULK_MANIFESTS")
    expected={}
    for m in manifests:
        need(isinstance(m,dict) and type(m.get("slot")) is int,"V2_BULK_MANIFEST")
        selected=bulk._validated_manifest(body,receipt,m["slot"])
        for i in range(selected["count"]):
            n=bulk._neutral_name(selected["slot"],i)
            need(n not in expected,"V2_BULK_ARTIFACT_DUPLICATE")
            expected[n]=bulk.MAX_ENVELOPE_BYTES
    item=authenticated_artifact(artifact_metadata,body=body,expected_head_sha=expected_head_sha)
    # ZIP size is bounded by exact expected ciphertext members and ZIP overhead,
    # not by a second media transport/object ceiling. Verify provider ZIP digest.
    total_limit=sum(expected.values())+len(expected)*512+65536
    need(item["size_in_bytes"]<=total_limit,"V2_BULK_ARTIFACT_SIZE")
    zip_stream.seek(0); digest=hashlib.sha256(); size=0
    while chunk:=zip_stream.read(1024*1024):
        size+=len(chunk)
        need(size<=total_limit,"V2_BULK_ARTIFACT_SIZE")
        digest.update(chunk)
    need(size==item["size_in_bytes"] and hmac.compare_digest(
        "sha256:"+digest.hexdigest(),item["digest"]),"V2_BULK_ARTIFACT_DIGEST")
    zip_stream.seek(0)
    staging={}
    try:
        with zipfile.ZipFile(zip_stream) as z:
            infos=z.infolist(); names=set()
            for info in infos:
                name=info.filename
                need(name in expected and name not in names and not info.is_dir()
                    and 0<info.file_size<=expected[name]
                    and not info.flag_bits&1
                    and stat.S_IFMT(info.external_attr>>16) in (0,stat.S_IFREG)
                    and info.compress_type in (zipfile.ZIP_STORED,zipfile.ZIP_DEFLATED),
                    "V2_BULK_ARTIFACT_MEMBER")
                names.add(name)
            need(names==set(expected),"V2_BULK_ARTIFACT_MEMBERS")
            def get(name):
                with z.open(name,"r") as f:
                    wire=f.read(expected[name]+1)
                need(0<len(wire)<=expected[name],"V2_BULK_ARTIFACT_MEMBER_SIZE")
                return wire
            verified={}
            for m in manifests:
                slot=m["slot"]; sink=create_staging(slot)
                staging[slot]=sink
                verified[slot]=bulk.open_object(terminal,body=body,
                    return_private_b64=return_private_b64,slot=slot,get=get,staging=sink)
        return {"receipt":receipt,"artifact_id":item["id"],"verified":verified,
                "staging":staging}
    except BaseException:
        for sink in staging.values():
            sink.seek(0);sink.truncate(0)
        raise
