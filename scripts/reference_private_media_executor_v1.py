"""Review-only fixed IncomeEngine native acquisition adapter for shared V2 worker.

Signed A1 body carries the exact small private source bundle + exact request.
No private repository checkout/token, arbitrary commands, media semantics in
public metadata, alternate transport, rendering, or publishing. Future worker
invokes this only after existing broker/issuer/nonce/run admission.
"""
from __future__ import annotations
import base64
import contextlib
import hashlib
import io
import json
import os
import re
import shutil
import stat
import tarfile
import urllib.request
import subprocess
import zipfile
from pathlib import Path
from . import reference_private_placed_job_v2 as protocol
from . import reference_private_a1_artifact_v1 as artifact

REPO="XoticHaze/research-compute-public-"
ENTRY="native_acquisition.py"
RECEIPT="incomeengine.native_source_job_receipt.v1"
SESSION="incomeengine.private_native_acquisition_session.v1"
FILES={"clipper.py","clip_kit.py","media_cache.py","native_plan.py","selection_render.py",
       "review.py","voice_cache.py","compute_workload.py","acquisition_job.py",
       "frameio_acquisition.py","source_puller.py","campaign_discovery.py",
       "native_acquisition.py","workbench/url_jobs.py"}
SCHEMA_FIELDS={"schema","source_commit","bundle_sha256","bundle_bytes","bundle_b64",
               "request_sha256","request_b64","plan_id"}
ID=re.compile(r"[A-Za-z0-9][A-Za-z0-9_-]{2,39}")
JOB_ID=re.compile(r"[a-f0-9]{32}")

FAILURE_CATEGORIES=frozenset({
    "MEDIA_SIGNED_INPUT_REJECTED",
    "MEDIA_PYTHON_RUNTIME_UNAVAILABLE",
    "MEDIA_FFMPEG_BOOTSTRAP_FAILED",
    "MEDIA_NATIVE_DEPENDENCY_IMPORT_FAILED",
    "MEDIA_NATIVE_DEPENDENCY_BOOTSTRAP_FAILED",
    "MEDIA_NATIVE_PRETERMINAL_FAILED",
    "MEDIA_NATIVE_PROVIDER_OR_CACHE_FAILED",
    "MEDIA_ACQ_PROVIDER_RUNTIME_MISSING_OBSERVED",
    "MEDIA_ACQ_PROVIDER_FORMAT_UNAVAILABLE",
    'MEDIA_ACQ_CACHE_CAPACITY_FAILED',
    'MEDIA_ACQ_CACHE_INGEST_FAILED',
    'MEDIA_ACQ_CACHE_LOOKUP_FAILED',
    'MEDIA_ACQ_EXTRACTOR_IMPORT_FAILED',
    'MEDIA_ACQ_EXTRACTOR_INIT_FAILED',
    'MEDIA_ACQ_MEDIA_PROBE_FAILED',
    'MEDIA_ACQ_OUTPUT_MISSING_INVALID',
    'MEDIA_ACQ_PROVIDER_ACCESS_RESTRICTED',
    'MEDIA_ACQ_PROVIDER_EXPECTED_REJECTION',
    'MEDIA_ACQ_PROVIDER_EXTRACTOR_FAILED',
    'MEDIA_ACQ_PROVIDER_HTTP_FAILED',
    'MEDIA_ACQ_PROVIDER_RATE_LIMITED',
    'MEDIA_ACQ_PROVIDER_TRANSPORT_FAILED',
    'MEDIA_ACQ_PROVIDER_UNSUPPORTED',
    'MEDIA_ACQ_RECEIPT_PERSIST_FAILED',
    'MEDIA_ACQ_SOURCE_IDENTITY_MISMATCH',
    'MEDIA_ACQ_SOURCE_NOT_COMPLETED',
    'MEDIA_ACQ_THUMBNAIL_FAILED',
    'MEDIA_ACQ_UNCLASSIFIED',
    'MEDIA_ACQ_VALIDATION_FAILED',
    "MEDIA_NATIVE_TERMINAL_INVALID",
    "MEDIA_ARTIFACT_STAGING_FAILED",
    "MEDIA_EXECUTOR_UNCLASSIFIED",
})

class MediaFailure(RuntimeError):
    def __init__(self, category):
        self.category=category if category in FAILURE_CATEGORIES else "MEDIA_EXECUTOR_UNCLASSIFIED"
        super().__init__(self.category)

def safe_failure_category(exc):
    if isinstance(exc,MediaFailure) and exc.category in FAILURE_CATEGORIES:
        return exc.category
    return "MEDIA_EXECUTOR_UNCLASSIFIED"

def failure_terminal(body,category):
    # Exact signed job identity; no raw error strings, URLs, exception text,
    # stdout/stderr, provider responses or account information. This receipt
    # is protected by the same run-bound A1 terminal envelope as success.
    need(category in FAILURE_CATEGORIES,"V2_MEDIA_FAILURE_ENUM")
    inv=body["invocation"];session=inv["portable_session"]
    need(session.get("schema")==SESSION and protocol.valid(protocol.HEX64,session.get("request_sha256"))
         and type(session.get("plan_id")) is str and ID.fullmatch(session["plan_id"]),
         "V2_MEDIA_FAILURE_IDENTITY")
    return {"schema":RECEIPT,"plan_id":session["plan_id"],"request_sha256":session["request_sha256"],
            "job_sha256":inv["job_sha256"],"result":{"state":"failed","failure_category":category}}

def need(ok, code):
    protocol.need(bool(ok),code)

def sha(data):
    return hashlib.sha256(data).hexdigest()

def exact_file(path, *, max_bytes=None):
    note=path.stat()
    need(path.is_file() and not path.is_symlink() and path.resolve()==path.absolute()
         and note.st_size>0 and (max_bytes is None or note.st_size<=max_bytes),
         "V2_MEDIA_PRIVATE_FILE")
    return note.st_size

def unpack_bundle(raw, target):
    """Verify exact source-only bundle manifest and member bytes before execution."""
    target.mkdir(mode=0o700)
    with zipfile.ZipFile(io.BytesIO(raw)) as z:
        infos=z.infolist(); names=[i.filename for i in infos]
        need(len(names)==len(set(names)) and set(names)==FILES|{"manifest.json"},
             "V2_MEDIA_BUNDLE_MEMBERS")
        for i in infos:
            need(i.compress_type==zipfile.ZIP_STORED and 0<i.file_size<=len(raw)
                 and stat.S_IFMT(i.external_attr>>16) in (0,stat.S_IFREG)
                 and not i.flag_bits&1 and not i.is_dir(),"V2_MEDIA_BUNDLE_MEMBER")
        m=json.loads(z.read("manifest.json"),object_pairs_hook=protocol._unique)
        need(m.get("schema")=="incomeengine.compute_source_bundle.v1"
             and m.get("contains_private_input") is False
             and m.get("execution_authority") is False and m.get("python")=="3.12+"
             and m.get("source_side_acquisition",{}).get("entrypoint")==ENTRY
             and m.get("source_side_acquisition",{}).get("adapter")=="acquisition_job.py"
             and set(m.get("files",{}))==FILES,"V2_MEDIA_BUNDLE_MANIFEST")
        for name in sorted(FILES):
            member=z.read(name)
            need(sha(member)==m["files"][name],"V2_MEDIA_BUNDLE_DIGEST")
            path=target/name;path.parent.mkdir(mode=0o700,parents=True,exist_ok=True)
            with path.open("xb") as out:out.write(member)
    return target

def materialize(body,work):
    inv=body["invocation"];session=inv["portable_session"]
    need(inv["repository"]==REPO and inv["entrypoint"]==ENTRY
         and inv["expected_receipt_schema"]==RECEIPT and set(session)==SCHEMA_FIELDS
         and session["schema"]==SESSION and session["source_commit"]==body["source_commit"]
         and protocol.valid(protocol.HEX40,session["source_commit"])
         and protocol.valid(protocol.HEX64,session["bundle_sha256"])
         and protocol.valid(protocol.HEX64,session["request_sha256"])
         and isinstance(session["plan_id"],str) and ID.fullmatch(session["plan_id"]),
         "V2_MEDIA_EXECUTOR_BINDING")
    # Both source and exact owner request already lie within signed A1 request cap.
    raw=base64.b64decode(session["bundle_b64"],validate=True)
    req=base64.b64decode(session["request_b64"],validate=True)
    need(type(session["bundle_bytes"]) is int and len(raw)==session["bundle_bytes"]
         and sha(raw)==session["bundle_sha256"] and 0<len(req)<=16000
         and sha(req)==session["request_sha256"],"V2_MEDIA_EXACT_INPUT")
    request=json.loads(req,object_pairs_hook=protocol._unique)
    need(request.get("owner_approved") is True and
         isinstance(request.get("permission_evidence"),str) and
         request["permission_evidence"].strip(),"V2_MEDIA_OWNER_PERMISSION")
    # Only initial fixed watch acquisition is qualified by this candidate. The
    # URL itself remains encrypted; no guest-share/account scope expansion.
    need(isinstance(request.get("source_url"),str)
         and re.fullmatch(r"https://www\.youtube\.com/watch\?v=[A-Za-z0-9_-]{11}",
                          request["source_url"]),"V2_MEDIA_WATCH_SCOPE")
    pkg=unpack_bundle(raw,work/"package")
    path=work/"request.json"
    with path.open("xb") as f:f.write(req)
    return pkg,path,session

# Exact single immutable official FFmpeg-Builds Linux64 LGPL archive. No
# broker/auth material, caller-controlled URL, package manager or elevation.
FFMPEG_ASSET="ffmpeg-n8.1.4-54-gc9f829d653-linux64-lgpl-8.1.tar.xz"
FFMPEG_URL=("https://github.com/FFmpeg-Builds/FFmpeg-Builds/releases/download/"
            "autobuild-2026-12-31-12-43/"+FFMPEG_ASSET)
FFMPEG_SIZE=56997124
FFMPEG_SHA256="935863fe4aa505d11892c08e390f50d73072487528ecaede0d11d03d48311d7b"

def usable_ffmpeg(work,env):
    for tool in ("ffmpeg","ffprobe"):
        path=shutil.which(tool,path=env.get("PATH"))
        if not path:return False
        try:
            run=subprocess.run([path,"-version"],env=env,cwd=work,stdout=subprocess.DEVNULL,
                               stderr=subprocess.DEVNULL,check=False,timeout=10)
        except (OSError,subprocess.TimeoutExpired):return False
        if run.returncode!=0:return False
    return True

def ensure_ffmpeg(work,env):
    # The hosted runner often already has both tools. A functioning binary
    # needs no bootstrap, no forced downgrade and no provider interaction.
    if usable_ffmpeg(work,env):return
    archive=work/FFMPEG_ASSET
    digest=hashlib.sha256();total=0
    with urllib.request.urlopen(FFMPEG_URL,timeout=60) as response, archive.open("xb") as out:
        need(response.geturl().startswith("https://"),"V2_MEDIA_FFMPEG_HTTPS_REQUIRED")
        while chunk:=response.read(1024*1024):
            total+=len(chunk);need(total<=FFMPEG_SIZE,"V2_MEDIA_FFMPEG_ARCHIVE_SIZE")
            digest.update(chunk);out.write(chunk)
    need(total==FFMPEG_SIZE and digest.hexdigest()==FFMPEG_SHA256,
         "V2_MEDIA_FFMPEG_ARCHIVE_DIGEST")
    bin_dir=work/"ffmpeg-bin";bin_dir.mkdir(mode=0o700)
    # Never extract the archive tree or links. The verified archive has a
    # release-named top directory; also allow the same exact bin paths in a
    # flat archive. Each regular binary is copied to a fixed private path.
    prefix=FFMPEG_ASSET.removesuffix(".tar.xz")
    allowed={f"{p}bin/{name}":name for p in ("",prefix+"/", "./"+prefix+"/")
             for name in ("ffmpeg","ffprobe")}
    found=set()
    with tarfile.open(archive,mode="r|xz") as packed:
        for member in packed:
            name=allowed.get(member.name)
            if name is None:continue
            need(name not in found and member.isreg() and 0<member.size<=256*1024*1024,
                 "V2_MEDIA_FFMPEG_ARCHIVE_MEMBER")
            with packed.extractfile(member) as src,(bin_dir/name).open("xb") as dst:
                shutil.copyfileobj(src,dst,length=1024*1024)
            need((bin_dir/name).stat().st_size==member.size,"V2_MEDIA_FFMPEG_MEMBER_SIZE")
            (bin_dir/name).chmod(0o700);found.add(name)
    need(found=={"ffmpeg","ffprobe"},"V2_MEDIA_FFMPEG_ARCHIVE_BINARIES")
    archive.unlink()
    env["PATH"]=str(bin_dir)+os.pathsep+env.get("PATH",os.defpath)
    need(usable_ffmpeg(work,env),"V2_MEDIA_FFMPEG_UNAVAILABLE")

def run_adapter(body,work,*,python_bin):
    try:
        pkg,request,session=materialize(body,work)
    except Exception:
        raise MediaFailure("MEDIA_SIGNED_INPUT_REJECTED") from None
    cache=work/"cache"
    # Preserve the reviewed Python ABI. The private source still executes only
    # its fixed native entrypoint, with the same stripped task environment.
    python_bin=Path(python_bin)
    env={k:v for k,v in os.environ.items() if k in
         {"PATH","LANG","LC_ALL","SSL_CERT_FILE","SSL_CERT_DIR","TMPDIR"}}
    env.update(HOME=str(work),TMPDIR=str(work),PYTHONDONTWRITEBYTECODE="1")
    try:
        need(python_bin.is_absolute() and python_bin.is_file(),"V2_MEDIA_PYTHON_UNAVAILABLE")
        check=subprocess.run([str(python_bin),"-I","-B","-c",
            "import sys;assert sys.version_info[:2]==(3,12)"],
            env=env,cwd=work,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,check=False)
        need(check.returncode==0,"V2_MEDIA_PYTHON_UNAVAILABLE")
    except Exception:
        raise MediaFailure("MEDIA_PYTHON_RUNTIME_UNAVAILABLE") from None

    try:
        ensure_ffmpeg(work,env)
    except Exception:
        raise MediaFailure("MEDIA_FFMPEG_BOOTSTRAP_FAILED") from None

    # Invoke the existing exact native source module's original run() function
    # once. Separate its already-existing pinned extractor bootstrap from its
    # native request/cache/provider stage in the SAME process. No duplicate
    # dependency download, changed package bytes, alternate provider, log
    # parsing, untrusted executable arguments or extra source acquisition.
    driver = ("import sys; from pathlib import Path\n"
              "pkg,cache,plan,request,digest=sys.argv[1:]\n"
              "sys.path.insert(0,pkg)\n"
              "try:\n import native_acquisition as n\n"
              "except Exception: sys.exit(20)\n"
              "try:\n Path(cache).mkdir(mode=0o700,exist_ok=True); n.ensure_ytdlp(Path(cache))\n"
              "except Exception: sys.exit(21)\n"
              "try:\n terminal=n.run(Path(cache),plan,Path(request),digest,bootstrap=False)\n"
              "except Exception: sys.exit(22)\n"
              "sys.exit(0 if terminal.get('result',{}).get('state')=='cached' else 23)\n")
    try:
        with (work/"execution.log").open("xb") as log:
            result=subprocess.run([str(python_bin),"-I","-B","-c",driver,str(pkg),str(cache),
                session["plan_id"],str(request),session["request_sha256"]],
                cwd=pkg,env=env,stdout=log,stderr=log,check=False)
    except Exception:
        raise MediaFailure("MEDIA_NATIVE_PRETERMINAL_FAILED") from None
    codes={20:"MEDIA_NATIVE_DEPENDENCY_IMPORT_FAILED",21:"MEDIA_NATIVE_DEPENDENCY_BOOTSTRAP_FAILED",
           22:"MEDIA_NATIVE_PRETERMINAL_FAILED"}
    if result.returncode in codes:raise MediaFailure(codes[result.returncode])
    terminal_path=cache/"native-acquisition-results"/session["plan_id"]/"receipt.json"
    try:
        exact_file(terminal_path,max_bytes=120000)
        terminal=json.loads(terminal_path.read_bytes(),object_pairs_hook=protocol._unique)
        need(terminal.get("schema")==RECEIPT and terminal.get("plan_id")==session["plan_id"]
             and terminal.get("request_sha256")==session["request_sha256"],
             "V2_MEDIA_NATIVE_TERMINAL_IDENTITY")
    except Exception:
        raise MediaFailure("MEDIA_NATIVE_TERMINAL_INVALID" if result.returncode==0
                           else "MEDIA_NATIVE_PRETERMINAL_FAILED") from None
    row=terminal.get("result")
    if not isinstance(row,dict):raise MediaFailure("MEDIA_NATIVE_TERMINAL_INVALID")
    if result.returncode==23 and row.get("state")=="failed":
        # Only the owner's native bounded category, never raw detail, log,
        # URL, exception message, content, or credentials, crosses ciphertext.
        category=row.get("failure_category")
        if isinstance(category,str) and category in FAILURE_CATEGORIES and category.startswith("MEDIA_ACQ_"):
            raise MediaFailure(category)
        raise MediaFailure("MEDIA_NATIVE_PROVIDER_OR_CACHE_FAILED")
    if result.returncode!=0:raise MediaFailure("MEDIA_NATIVE_TERMINAL_INVALID")
    try:
        row=terminal.get("result",{});r=row.get("receipt",{});id=row.get("id")
        need(terminal.get("schema")==RECEIPT and terminal.get("plan_id")==session["plan_id"]
             and terminal.get("request_sha256")==session["request_sha256"]
             and row.get("state")=="cached" and isinstance(id,str) and JOB_ID.fullmatch(id)
             and r.get("schema")=="incomeengine.source_pull_receipt.v1"
             and r.get("state")=="CACHED_VIDEO_LOCAL" and r.get("acquisition_mode")=="youtube_watch"
             and r.get("provider_download_observed") is True
             and protocol.valid(protocol.HEX64,r.get("source_sha256"))
             and protocol.valid(protocol.HEX64,r.get("thumbnail_sha256"))
             and protocol.valid(protocol.HEX64,r.get("grant_sha256")),
             "V2_MEDIA_NATIVE_RECEIPT")
        source=cache/"objects"/r["source_sha256"][:2]/r["source_sha256"]
        thumb=cache/"objects"/r["thumbnail_sha256"][:2]/r["thumbnail_sha256"]
        grant=cache/"workbench-jobs"/id/"authorization.json"
        need(type(r.get("bytes")) is int and exact_file(source)==r["bytes"],
             "V2_MEDIA_SOURCE_BYTES")
        exact_file(thumb);exact_file(grant,max_bytes=16000)
        # Grant SHA comes from incumbent canonical grant JSON, not file formatting.
        g=json.loads(grant.read_bytes(),object_pairs_hook=protocol._unique)
        need(sha(json.dumps(g,sort_keys=True,separators=(",",":")).encode())==r["grant_sha256"],
             "V2_MEDIA_GRANT_IDENTITY")
        return terminal,(source,thumb,grant)
    except Exception:
        raise MediaFailure("MEDIA_NATIVE_TERMINAL_INVALID") from None

def execute_media(body,work,*,python_bin,cipher_directory):
    terminal,paths=run_adapter(body,work,python_bin=python_bin)
    r=terminal["result"]["receipt"]
    try:
        with contextlib.ExitStack() as stack:
            objects=[]
            for slot,path in enumerate(paths):
                size=exact_file(path)
                expected=(r["source_sha256"] if slot==0 else r["thumbnail_sha256"]
                          if slot==1 else sha(path.read_bytes()))
                objects.append((slot,stack.enter_context(path.open("rb")),size,expected))
            manifests=artifact.stage_artifact(objects,body=body,directory=cipher_directory)
        terminal.update(manifests,job_sha256=body["invocation"]["job_sha256"])
    except Exception:
        raise MediaFailure("MEDIA_ARTIFACT_STAGING_FAILED") from None
    # All native receipt and source identity remains private. Outer incumbent
    # worker cleans plaintext work before staging only the sealed terminal.
    return terminal
