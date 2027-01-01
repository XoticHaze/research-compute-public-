"""Review-only C1: existing private Media journal as A1 input custody.

No HTTP listener, new credential, public Git object or broker vault. The owning
persistent CC controller must supply its existing current accepted CPU scope,
authentic bound V2 worker principal, and independently verified terminal ACK.
Do not mount this adapter or claim readiness before that runtime is admitted.
"""
from __future__ import annotations
import hashlib, json, os, re, shutil, sqlite3, tempfile
from contextlib import closing
from pathlib import Path
from . import reference_private_a1_input_review as a1
from . import reference_private_placed_job_v2 as protocol

PLAN = "incomeengine.media_transcription_plan.v1"
META = "incomeengine.private_cpu_input_custody_review.v1"
MEMBER = re.compile(r"000[01]-[0-9]{8}\.json")
PLAN_ID = re.compile(r"[A-Za-z0-9][A-Za-z0-9_-]{2,39}")
HEX = re.compile(r"[a-f0-9]{64}")
FOLDER = "media-cpu-input"
RESERVE = 4 * 1024**3  # same existing Workbench cache / R19 reserve

def need(ok, code):
    protocol.need(bool(ok), code)

def digest(path):
    with path.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()

def plain(path, cap):
    path = Path(path).absolute()
    need(path.resolve() == path and path.is_file() and not path.is_symlink()
         and 0 < path.stat().st_size <= cap, "MEDIA_INPUT_EXISTING_FILE")
    return path

def directory(path):
    path = Path(path).absolute()
    need(path.resolve() == path and path.is_dir() and not path.is_symlink(),
         "MEDIA_INPUT_EXISTING_DIRECTORY")
    return path

def canonical_file(path, cap):
    return json.loads(plain(path, cap).read_bytes())

def create(path, raw):
    with path.open("xb") as f:
        if os.name!="nt":os.fchmod(f.fileno(), 0o600)
        f.write(raw)
        f.flush()
        os.fsync(f.fileno())

def sync(path):
    # The Windows owner helper stages ciphertext only beneath its owner
    # profile; files are individually flushed and atomically renamed. Do not
    # change the existing POSIX placement-issuer private journal rules.
    if os.name=="nt":return
    fd = os.open(path, os.O_RDONLY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)

def exact_plan(plan_root, expected):
    """Read the incumbent, already prepared R19 transcription plan; never add
    to its accepted ledger. 'expected' comes from private owner scope, not UI."""
    need(set(expected) == {"plan_id","plan_sha256","source_sha256",
                           "grant_sha256","model_identity_sha256"}
         and PLAN_ID.fullmatch(expected["plan_id"])
         and all(HEX.fullmatch(expected[k]) for k in expected if k != "plan_id"),
         "MEDIA_INPUT_PLAN_IDENTITY")
    root = directory(plan_root)
    p = directory(root / "plans" / expected["plan_id"])
    plan = plain(p / "plan.json", 4096)
    need(digest(plan) == expected["plan_sha256"], "MEDIA_INPUT_PLAN_BYTES")
    row = json.loads(plan.read_bytes())
    need(row == {"schema": PLAN, **{k:expected[k] for k in
          ("source_sha256","grant_sha256","model_identity_sha256")}},
          "MEDIA_INPUT_CPU_PLAN")
    accepted = canonical_file(root / "accepted-plans.json", 65536)
    need(accepted.get("schema") == "incomeengine.accepted_media_plans.v1"
         and isinstance(accepted.get("plans"), list)
         and sum(x == {"plan_id": expected["plan_id"],
                       "plan_sha256": expected["plan_sha256"]}
                 for x in accepted["plans"]) == 1, "MEDIA_INPUT_OWNER_PLAN")
    grant = plain(p / "authorization.json", 65536)
    need(digest(grant) == expected["grant_sha256"], "MEDIA_INPUT_GRANT_BYTES")
    auth = json.loads(grant.read_bytes())
    need(auth.get("schema") == "incomeengine.media_authorization.v1"
         and auth.get("owner_approved") is True
         and auth.get("media_kind") in ("owned_video",
                "authorized_video_no_protected_music"), "MEDIA_INPUT_VIDEO_GRANT")
    return grant, auth

def own_source(cache_root, expected, auth):
    """Resolve original from same owning cache index, never arbitrary caller
    path. R19's prepared-copy source is not copied again into the journal."""
    root = directory(cache_root)
    index = plain(root/"index.sqlite3", 2**63-1)
    with closing(sqlite3.connect(index.as_uri()+"?mode=ro", uri=True)) as db:
        g = db.execute("SELECT sha,record FROM grants WHERE grant_sha=?",
                       (hashlib.sha256(json.dumps(auth,sort_keys=True,
                         separators=(",",":")).encode()).hexdigest(),)).fetchone()
        o = db.execute("SELECT bytes FROM objects WHERE sha=?",
                       (expected["source_sha256"],)).fetchone()
    need(g is not None and g[0] == expected["source_sha256"]
         and json.loads(g[1]) == auth and o is not None, "MEDIA_INPUT_CACHE_GRANT")
    sha = expected["source_sha256"]
    source = plain(root/"objects"/sha[:2]/sha, a1.MAX_OBJECT)
    need(source.stat().st_size == o[0], "MEDIA_INPUT_CACHE_LENGTH")
    return source

def identity(body, expected):
    protocol.validate_binding(body["binding"])
    return {"schema": META, "binding": body["binding"],
            "issuer_id": body["issuer_id"], "placement_nonce": body["placement_nonce"],
            "job_sha256": body["invocation"]["job_sha256"],
            "a1_body_binding": a1.binding(body), "expected_plan": expected}

def member_list(manifest):
    return {a1.name(item["slot"], i)
            for item in manifest for i in range(item["count"])}

def verify_stored(folder, stored, body):
    """Allow exact local readback after uncertain publication; never mint a new
    ciphertext set for the same bound body. No caller-selected filename."""
    manifest = stored["manifest"]
    need([m["slot"] for m in manifest] == [0,1], "MEDIA_INPUT_SLOTS")
    expected = stored["identity"]["expected_plan"]
    for slot,key in ((0,"source_sha256"),(1,"grant_sha256")):
        m=manifest[slot];b=a1.base(body,slot,m["bytes"],expected[key])
        need(set(m)==set(b)|{"ciphertext_sequence_sha256"} and
             all(type(m[k]) is type(v) and m[k]==v for k,v in b.items()) and
             HEX.fullmatch(m["ciphertext_sequence_sha256"]),
             "MEDIA_INPUT_STORED_MANIFEST_CHANGED")
    names = member_list(manifest)
    need(set(p.name for p in folder.iterdir()) == names | {"manifest.json"},
         "MEDIA_INPUT_MEMBER_SET")
    for m in manifest:
        h = hashlib.sha256()
        for i in range(m["count"]):
            wire = plain(folder/a1.name(m["slot"],i),a1.MAX_WIRE).read_bytes()
            a1.seq_add(h,wire)
        need(h.hexdigest() == m["ciphertext_sequence_sha256"],
             "MEDIA_INPUT_CIPHERTEXT_CHANGED")
    return manifest

def prepare(*, cache_root, plan_root, existing_work_journal, expected,
            body, worker_public_b64, verify_current_owner_cpu_scope, resolve_owner_inputs=None):
    """Called after actual authenticated worker offer and before signing the
    existing request wrapper. The private executor supplies the same owner scope
    used for issuance, including exact accepted plan/source/grant/model.
    Output is the manifest to include *inside* that signed request."""
    need(verify_current_owner_cpu_scope(body,expected) is True,
         "MEDIA_INPUT_CPU_SCOPE_NOT_ADMITTED")
    row = identity(body,expected)
    work = directory(existing_work_journal)
    folder = work/FOLDER
    if folder.exists():
        folder = directory(folder)
        stored = canonical_file(folder/"manifest.json",65536)
        need(stored.get("identity") == row, "MEDIA_INPUT_ALREADY_PREPARED")
        return verify_stored(folder,stored,body)
    # The incumbent exact R19 plan path remains unchanged. The separately
    # reviewed fixed CPU descriptor may resolve its verified Workbench grant
    # before the public-model file fingerprint is derived inside the same run.
    grant,auth = (exact_plan(plan_root,expected) if resolve_owner_inputs is None
                  else resolve_owner_inputs(cache_root,expected))
    source = own_source(cache_root,expected,auth)
    # Do not consume the owner's existing media-cache reserve when staging the
    # ephemeral base64 ciphertext. Estimate conservative exact chunk upper bound.
    needed = sum(a1.count(p.stat().st_size)*a1.MAX_WIRE for p in (source,grant))
    need(shutil.disk_usage(work).free >= RESERVE+needed, "MEDIA_INPUT_DISK_RESERVE")
    # Stage privately and publish the local complete set atomically. Ordinary
    # prepare errors delete only this invocation's unpublished staging; a kill
    # may leave an isolated .part directory, never a reusable signed manifest.
    part=Path(tempfile.mkdtemp(prefix=FOLDER+".part-",dir=work))
    def put(member, wire):
        need(MEMBER.fullmatch(member) and 0<len(wire)<=a1.MAX_WIRE,
             "MEDIA_INPUT_MEMBER")
        create(part/member,wire)
    manifest=[]
    committed=False
    try:
        for slot,path,sha in ((0,source,expected["source_sha256"]),
                              (1,grant,expected["grant_sha256"])):
            with path.open("rb") as f:
                manifest.append(a1.seal_input(f,body=body,
                    worker_public_b64=worker_public_b64,slot=slot,
                    size=path.stat().st_size,digest=sha,put=put))
        stored={"identity":row,"manifest":manifest}
        create(part/"manifest.json",protocol.canonical(stored))
        sync(part)
        need(not folder.exists(),"MEDIA_INPUT_CURRENT_PREPARATION_CHANGED")
        os.rename(part,folder)
        committed=True
        sync(work)
        return manifest
    finally:
        if not committed and part.is_dir() and not part.is_symlink():
            # Only fresh local staging created by this invocation; no source,
            # other run, existing signed folder or owner-cache deletion.
            for child in part.iterdir():
                need((MEMBER.fullmatch(child.name) or child.name=="manifest.json")
                     and child.is_file() and not child.is_symlink(),
                     "MEDIA_INPUT_UNEXPECTED_STAGING_MEMBER")
                child.unlink()
            part.rmdir()

def read_member(*, existing_work_journal, verified_body, verified_worker_principal,
                member, verify_active_bound_worker):
    """Private controller's already authenticated run-bound V2 machine ingress
    calls this. The verifier must use incumbent provider OIDC/native signed
    binding/current claim/worker key and reject browser headers, expired or
    unrelated runs. A claimed public run ID is not authentication."""
    need(verify_active_bound_worker(verified_worker_principal,verified_body) is True,
         "MEDIA_INPUT_MACHINE_SCOPE_NOT_ADMITTED")
    folder = directory(directory(existing_work_journal)/FOLDER)
    stored = canonical_file(folder/"manifest.json",65536)
    row = stored["identity"]
    need(row == identity(verified_body,row["expected_plan"]) and
         verified_body["invocation"]["portable_session"]["private_bulk_input"]
         == stored["manifest"], "MEDIA_INPUT_SIGNED_MANIFEST_CHANGED")
    need(MEMBER.fullmatch(member) and member in member_list(stored["manifest"]),
         "MEDIA_INPUT_MEMBER")
    return plain(folder/member,a1.MAX_WIRE).read_bytes()

def stage_inputs(*, verified_body, worker_private_b64, expected, existing_private_stage, get):
    """Public worker's admitted fixed CPU branch after open_request. 'get' is
    the exact authenticated call to read_member; never a caller URL.
    Materialize the two existing R19 input members; executor still consumes
    the independently signed existing R19 plan and model pin."""
    directory_path = directory(existing_private_stage)
    # 'expected' comes from the already verified signed CPU invocation/plan.
    listed=verified_body["invocation"]["portable_session"]["private_bulk_input"]
    need([m["slot"] for m in listed] == [0,1] and
         listed[0]["sha256"]==expected["source_sha256"] and
         listed[1]["sha256"]==expected["grant_sha256"], "MEDIA_INPUT_SLOTS")
    paths=[]
    try:
        results=[]
        for slot,name in ((0,"source.mp4"),(1,"authorization.json")):
            path=directory_path/name
            with path.open("xb+") as f:
                paths.append(path)
                results.append(a1.open_input(verified_body=verified_body,
                    worker_private_b64=worker_private_b64,slot=slot,get=get,staging=f))
                f.flush();os.fsync(f.fileno())
        sync(directory_path)
        return results
    except BaseException:
        for path in paths:
            path.unlink(missing_ok=True)
        raise

def cleanup_after_ack(*, existing_work_journal, verify_private_terminal_ack):
    """Only after the existing private V2 result consumer verified its exact
    terminal ACK; do not touch the original cache, R19 plan or other journal."""
    work=directory(existing_work_journal)
    if not (work/FOLDER).exists():
        return {"status":"NO_CIPHERTEXT_STAGE_PRESENT"}
    folder=directory(work/FOLDER)
    stored=canonical_file(folder/"manifest.json",65536)
    need(verify_private_terminal_ack(stored["identity"]) is True,
         "MEDIA_INPUT_PRIVATE_ACK_REQUIRED")
    names=member_list(stored["manifest"])
    present=set(p.name for p in folder.iterdir())
    need("manifest.json" in present and present <= names | {"manifest.json"},
         "MEDIA_INPUT_MEMBER_SET")
    for member in sorted(present-{"manifest.json"}):
        p=plain(folder/member,a1.MAX_WIRE)
        p.unlink()
    plain(folder/"manifest.json",65536).unlink()
    folder.rmdir();sync(work)
