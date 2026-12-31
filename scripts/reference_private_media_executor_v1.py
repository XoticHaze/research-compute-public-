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
import stat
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

def run_adapter(body,work,*,python_bin):
    pkg,request,session=materialize(body,work)
    cache=work/"cache"
    # Exact fixed runtime, existing extractor/bootstrap and tools only. Strip
    # GitHub/OIDC/provider credentials before invoking private package.
    python_bin=Path(python_bin)
    need(python_bin.is_absolute() and python_bin.is_file(),"V2_MEDIA_PYTHON_UNAVAILABLE")
    env={k:v for k,v in os.environ.items() if k in
         {"PATH","LANG","LC_ALL","SSL_CERT_FILE","SSL_CERT_DIR","TMPDIR"}}
    env.update(HOME=str(work),TMPDIR=str(work),PYTHONDONTWRITEBYTECODE="1")
    # Fixed public-runner dependency provisioning only on this authenticated
    # bulk workload. No changes to incumbent MM environment or credentials.
    package=subprocess.run(["/usr/bin/dpkg-query","-W","-f=${Version}","ffmpeg"],
        env=env,cwd=work,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,check=False)
    if package.returncode!=0 or package.stdout.decode().strip()!="7:6.1.1-3ubuntu5":
        for command in (["/usr/bin/sudo","-n","/usr/bin/apt-get","update"],
                        ["/usr/bin/sudo","-n","/usr/bin/apt-get","install","--no-install-recommends",
                         "-y","ffmpeg=7:6.1.1-3ubuntu5"]):
            check=subprocess.run(command,env=env,cwd=work,stdout=subprocess.DEVNULL,
                                  stderr=subprocess.DEVNULL,check=False)
            need(check.returncode==0,"V2_MEDIA_RUNTIME_UNAVAILABLE")
    check=subprocess.run([str(python_bin),"-I","-B","-c",
        "import sys,shutil;assert sys.version_info[:2]==(3,12);assert shutil.which('ffmpeg') and shutil.which('ffprobe')"],
        env=env,cwd=work,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,check=False)
    need(check.returncode==0,"V2_MEDIA_RUNTIME_UNAVAILABLE")
    # Native adapter performs its own exact request digest, permission, existing
    # pinned official extractor bootstrap, provider acquisition and cache receipt.
    with (work/"execution.log").open("xb") as log:
        result=subprocess.run([str(python_bin),"-I","-B",str(pkg/ENTRY),
            "--cache",str(cache),"--plan-id",session["plan_id"],"--request",str(request),
            "--request-sha256",session["request_sha256"],"--bootstrap-ytdlp"],
            cwd=pkg,env=env,stdout=log,stderr=log,check=False)
    need(result.returncode==0,"V2_MEDIA_NATIVE_ACQUISITION_FAILED")
    terminal_path=cache/"native-acquisition-results"/session["plan_id"]/"receipt.json"
    exact_file(terminal_path,max_bytes=120000)
    terminal=json.loads(terminal_path.read_bytes(),object_pairs_hook=protocol._unique)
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

def execute_media(body,work,*,python_bin,cipher_directory):
    terminal,paths=run_adapter(body,work,python_bin=python_bin)
    r=terminal["result"]["receipt"]
    with contextlib.ExitStack() as stack:
        objects=[]
        for slot,path in enumerate(paths):
            size=exact_file(path)
            expected=(r["source_sha256"] if slot==0 else r["thumbnail_sha256"]
                      if slot==1 else sha(path.read_bytes()))
            objects.append((slot,stack.enter_context(path.open("rb")),size,expected))
        manifests=artifact.stage_artifact(objects,body=body,directory=cipher_directory)
    terminal.update(manifests,job_sha256=body["invocation"]["job_sha256"])
    # All native receipt and source identity remains private. Outer incumbent
    # worker cleans plaintext work before staging only the sealed terminal.
    return terminal
