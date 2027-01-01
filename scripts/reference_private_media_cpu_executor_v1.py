"""Fixed Media R19 CPU continuation for existing private V2 / A1 C1.
Review source only. The already admitted controller must authenticate the
same run-bound input reader. No URL from public job data, no provider login,
no private repo token, no private Actions or plaintext artifact.
"""
from __future__ import annotations
import base64,contextlib,hashlib,json,math,os,re,shutil,subprocess
from pathlib import Path
from . import reference_private_placed_job_v2 as protocol
from . import reference_private_media_executor_v1 as media
from . import reference_private_a1_cache_custody_review as c1
from . import reference_private_a1_artifact_v1 as artifact
from . import reference_private_a1_draft_input_transport_v1 as draft

SESSION="incomeengine.private_native_transcription_session.v1"
RECEIPT="incomeengine.transcription_receipt.v1"
ENTRY="scripts/reference_private_media_cpu_executor_v1.py"
PLAN="incomeengine.media_transcription_plan.v1"
MODEL={
    "repository":"Systran/faster-whisper-small.en",
    "revision":"d1d751a5f8271d482d14ca55d9e2deeebbae577f",
    "files":["config.json","model.bin","tokenizer.json","vocabulary.txt"],
    "model_bin_sha256":"62b2a45b05ee59acb4a5341b33ee35e041395d378d418a18acfe4c9e768ee37a",
    "faster_whisper_version":"1.1.1","device":"cpu","compute":"int8",
    "beam_size":3,"vad":True,"word_timestamps":True,
}
ANALYSIS={"source_ref":"c73ad0ac426c3d8256059a4087a3f261b6b07e8c","signals_sha256":"9d67892807a4f629c178e264062f9e0173035a895fc7772069968f2708fe6593","compute_sha256":"695ebfc00620df3538eb7180ca3eb8531661bde5ea86de1a985244e93a407ea0"}
FIELDS={"schema","source_commit","bundle_sha256","bundle_bytes","bundle_b64","plan","analysis","analysis_source_b64","private_bulk_input","private_bulk_transport"}
EXPECTED={"plan_id","workbench_job_id","source_sha256","grant_sha256","model_artifact"}
ID=re.compile(r"[A-Za-z0-9][A-Za-z0-9_-]{2,39}")
JOB=re.compile(r"[a-f0-9]{32}")
SHA=re.compile(r"[a-f0-9]{64}")
SOURCE_COMMIT="09ae3bbbf4da050c8bf25fa2eee32aef1d4cc8cc"
BUNDLE_SHA="3fea2a1fe3366bec54d86581db0175529fee463465e423a16534860184223690"
BUNDLE_BYTES=129391

def need(condition,code):protocol.need(bool(condition),code)
def digest(p):
    with p.open("rb") as f:return hashlib.file_digest(f,"sha256").hexdigest()
def validate_expected(expected):
    need(isinstance(expected,dict) and set(expected)==EXPECTED and ID.fullmatch(expected["plan_id"])
         and JOB.fullmatch(expected["workbench_job_id"]) and SHA.fullmatch(expected["source_sha256"])
         and SHA.fullmatch(expected["grant_sha256"]) and expected["model_artifact"]==MODEL,
         "MEDIA_CPU_EXACT_DESCRIPTOR")
    return expected

def resolve_owner_inputs(cache_root,expected):
    """Only the existing owner's Workbench validated direct import supplies
    inputs. No prior false model SHA; signed fixed public artifact descriptor
    authorizes the worker to derive the exact model identity and R19 plan.
    """
    e=validate_expected(expected)
    work=c1.directory(c1.directory(cache_root)/"workbench-jobs"/e["workbench_job_id"])
    grant=c1.plain(work/"authorization.json",65536);auth=json.loads(grant.read_bytes())
    proof=c1.canonical_file(work/"puller-import.json",65536)
    receipt=c1.canonical_file(work/"receipt.json",65536)
    canonical_grant=hashlib.sha256(json.dumps(auth,sort_keys=True,separators=(",",":")).encode()).hexdigest()
    need(digest(grant)==e["grant_sha256"]
         and auth.get("schema")=="incomeengine.media_authorization.v1"
         and auth.get("owner_approved") is True
         and auth.get("media_kind")=="authorized_video_no_protected_music"
         and proof.get("schema")=="incomeengine.private_puller_stream_import.v1"
         and proof.get("workbench_job_id")==e["workbench_job_id"]
         and proof.get("producer_digest_verified") is True
         and proof.get("source_sha256")==e["source_sha256"]
         and proof.get("receipt",{}).get("source_sha256")==e["source_sha256"]
         and receipt.get("state")=="CACHED_VIDEO_LOCAL"
         and receipt.get("source_sha256")==e["source_sha256"]
         and receipt.get("grant_sha256")==canonical_grant,
         "MEDIA_CPU_OWNER_CACHE_INPUT")
    c1.own_source(cache_root,e,auth)
    return grant,auth

def validate_session(body):
    inv=body["invocation"];s=inv["portable_session"]
    need(inv["repository"]==media.REPO and inv["entrypoint"]==ENTRY
         and inv["expected_receipt_schema"]==RECEIPT
         and set(s)==FIELDS and s["schema"]==SESSION
         and s["source_commit"]==body["source_commit"]==SOURCE_COMMIT
         and s["bundle_bytes"]==BUNDLE_BYTES and s["bundle_sha256"]==BUNDLE_SHA and s["analysis"]==ANALYSIS,
         "MEDIA_CPU_SCOPE")
    expected=validate_expected(s["plan"])
    raw=base64.b64decode(s["bundle_b64"],validate=True)
    need(len(raw)==BUNDLE_BYTES and hashlib.sha256(raw).hexdigest()==BUNDLE_SHA,
         "MEDIA_CPU_SOURCE_BUNDLE")
    signals=base64.b64decode(s["analysis_source_b64"],validate=True)
    need(hashlib.sha256(signals).hexdigest()==ANALYSIS["signals_sha256"],"MEDIA_CPU_ANALYSIS_SOURCE")
    return expected,raw,signals

# This is executed only after the independently issuer-signed CPU scope and
# both source/grant input slots are verified. Package names/model locator are
# fixed source constants, never user or provider instructions.
DRIVER=r'''
import hashlib,json,os,sys
from pathlib import Path
pkg,input_dir,root,model_dir,descriptor_path,status_path=map(Path,sys.argv[1:])
stage="RUNTIME_IMPORT"
def mark(value):
    global stage
    stage=value
    status_path.write_text(json.dumps({"stage":stage,"code":"RUNNING"}),encoding="ascii")
mark(stage)
try:
    sys.path.insert(0,str(pkg))
    from compute_workload import model_identity,prepare,run,write_json
    from huggingface_hub import snapshot_download
    mark("DESCRIPTOR")
    expected=json.loads(descriptor_path.read_bytes())
    m=expected["model_artifact"]
    mark("MODEL_DOWNLOAD")
    snapshot_download(repo_id=m["repository"],revision=m["revision"],local_dir=str(model_dir),
                      allow_patterns=m["files"],token=False,max_workers=2)
    mark("MODEL_FILES")
    for name in m["files"]:
        p=model_dir/name
        if p.is_symlink() or not p.is_file() or p.stat().st_size<=0:raise RuntimeError("model file")
    mark("MODEL_DIGEST")
    with (model_dir/"model.bin").open("rb") as f:
        if hashlib.file_digest(f,"sha256").hexdigest()!=m["model_bin_sha256"]:raise RuntimeError("model bin pin")
    mark("MODEL_IDENTITY")
    identity,pin=model_identity(model_dir)
    if set(identity["files"])!=set(m["files"]) or identity["files"]["model.bin"]!=m["model_bin_sha256"]:
        raise RuntimeError("model member identity")
    for k in ("faster_whisper_version","device","compute","beam_size","vad","word_timestamps"):
        if identity[k]!=m[k]:raise RuntimeError("model profile")
    # The independently signed CPU descriptor authorizes precisely this one
    # derivation using verified source/grant and immutable public model snapshot.
    # R19 still prepares, hashes, records and verifies the actual derived plan.
    mark("NATIVE_PREPARE")
    root.mkdir()
    p=prepare(root,expected["plan_id"],input_dir/"source.mp4",input_dir/"authorization.json",
              expected["source_sha256"],expected["grant_sha256"],model_sha=pin)
    mark("NATIVE_LEDGER")
    write_json(root/"accepted-plans.json",{"schema":"incomeengine.accepted_media_plans.v1",
               "plans":[{"plan_id":p["plan_id"],"plan_sha256":p["plan_sha256"]}]})
    mark("NATIVE_RUN")
    run(root,p["plan_id"],p["plan_sha256"],model=model_dir)
except Exception as exc:
    # Only finite diagnostic data survives; never str(exc), logs or paths.
    code="UNCLASSIFIED_EXCEPTION"
    name=type(exc).__name__
    if stage=="MODEL_DOWNLOAD":
        http=getattr(getattr(exc,"response",None),"status_code",None)
        if http in (401,403,404,429):code="MODEL_HTTP_"+str(http)
        elif isinstance(http,int) and 500<=http<=599:code="MODEL_HTTP_5XX"
        elif name in {"ConnectTimeout","ReadTimeout","Timeout","TimeoutError","PoolTimeout","WriteTimeout"}:code="MODEL_TIMEOUT"
        elif name in {"ConnectError","ConnectionError","ProxyError","SSLError","NetworkError","LocalEntryNotFoundError","OfflineModeIsEnabled"}:code="MODEL_NETWORK_OR_CACHE"
    elif stage=="RUNTIME_IMPORT" and isinstance(exc,ImportError):code="RUNTIME_IMPORT_ERROR"
    elif stage=="MODEL_FILES" and isinstance(exc,RuntimeError) and str(exc)=="model file":code="MODEL_MEMBER_MISSING"
    elif stage=="MODEL_DIGEST" and isinstance(exc,RuntimeError) and str(exc)=="model bin pin":code="MODEL_DIGEST_MISMATCH"
    elif stage=="MODEL_IDENTITY" and isinstance(exc,RuntimeError) and str(exc) in {"model member identity","model profile"}:code="MODEL_IDENTITY_MISMATCH"
    elif stage=="MODEL_IDENTITY" and isinstance(exc,ValueError) and str(exc) in {"existing model snapshot required","incomplete existing model"}:code="MODEL_IDENTITY_MISMATCH"
    elif stage in {"NATIVE_PREPARE","NATIVE_RUN"}:
        exact={"authorization schema":"SOURCE_AUTHORIZATION_SCHEMA",
               "source authorization required":"SOURCE_AUTHORIZATION_REQUIRED",
               "video grant required":"SOURCE_VIDEO_REQUIRED",
               "independently supplied source/grant digest mismatch":"SOURCE_DIGEST_MISMATCH",
               "invalid video duration":"SOURCE_DURATION_INVALID",
               "two-hour source bound":"SOURCE_DURATION_BOUND",
               "audio and exact existing model identity required":"SOURCE_AUDIO_OR_MODEL_IDENTITY_REQUIRED",
               "speech source bounds":"SOURCE_SPEECH_BOUNDS",
               "disk reserve":"DISK_RESERVE",
               "no verified speech segments":"ASR_NO_SPEECH",
               "invalid transcript timestamps":"ASR_TIMESTAMP_INVALID",
               "expected bounded transcript list":"ASR_TRANSCRIPT_BOUND",
               "model pin mismatch":"MODEL_IDENTITY_MISMATCH",
               "source/model changed":"SOURCE_OR_MODEL_CHANGED",
               "exact owner admission required":"NATIVE_LEDGER_INVALID"}
        if isinstance(exc,ValueError):code=exact.get(str(exc),"NATIVE_VALUE_ERROR")
        elif isinstance(exc,ImportError):code="RUNTIME_IMPORT_ERROR"
        elif name=="CalledProcessError":code="NATIVE_SUBPROCESS_ERROR"
        elif isinstance(exc,RuntimeError):code="NATIVE_RUNTIME_ERROR"
        elif isinstance(exc,StopIteration):code="SOURCE_VIDEO_REQUIRED"
    if isinstance(exc,OSError) and getattr(exc,"errno",None)==28:code="DISK_RESERVE"
    try:status_path.write_text(json.dumps({"stage":stage,"code":code}),encoding="ascii")
    except OSError:pass
    raise SystemExit(1)
'''

CPU_STAGES=frozenset({"RUNTIME_IMPORT","DESCRIPTOR","MODEL_DOWNLOAD","MODEL_FILES","MODEL_DIGEST","MODEL_IDENTITY","NATIVE_PREPARE","NATIVE_LEDGER","NATIVE_RUN","CHILD_PROCESS"})
CPU_CODES=frozenset({"RUNNING","UNCLASSIFIED_EXCEPTION","MODEL_HTTP_401","MODEL_HTTP_403","MODEL_HTTP_404","MODEL_HTTP_429","MODEL_HTTP_5XX","MODEL_TIMEOUT","MODEL_NETWORK_OR_CACHE","RUNTIME_IMPORT_ERROR","MODEL_MEMBER_MISSING","MODEL_DIGEST_MISMATCH","MODEL_IDENTITY_MISMATCH","SOURCE_AUTHORIZATION_SCHEMA","SOURCE_AUTHORIZATION_REQUIRED","SOURCE_VIDEO_REQUIRED","SOURCE_DIGEST_MISMATCH","SOURCE_DURATION_INVALID","SOURCE_DURATION_BOUND","SOURCE_AUDIO_OR_MODEL_IDENTITY_REQUIRED","SOURCE_SPEECH_BOUNDS","DISK_RESERVE","ASR_NO_SPEECH","ASR_TIMESTAMP_INVALID","ASR_TRANSCRIPT_BOUND","SOURCE_OR_MODEL_CHANGED","NATIVE_LEDGER_INVALID","NATIVE_VALUE_ERROR","NATIVE_SUBPROCESS_ERROR","NATIVE_RUNTIME_ERROR","CHILD_NO_STATUS","CHILD_SIGNAL","CHILD_EXIT_NO_EXCEPTION"})
class CpuFailure(protocol.Held):
    def __init__(self,stage,code):
        super().__init__("MEDIA_CPU_TRANSCRIPTION")
        self.stage=stage;self.code=code

def child_failure(path,returncode):
    try:
        if path.is_symlink() or not path.is_file() or path.stat().st_size>512:raise ValueError()
        v=json.loads(path.read_bytes())
        if type(v) is not dict or set(v)!={"stage","code"} or v["stage"] not in CPU_STAGES or v["code"] not in CPU_CODES:raise ValueError()
        stage,code=v["stage"],v["code"]
        if code=="RUNNING":code="CHILD_SIGNAL" if returncode<0 else "CHILD_EXIT_NO_EXCEPTION"
    except Exception:stage,code="CHILD_PROCESS","CHILD_SIGNAL" if returncode<0 else "CHILD_NO_STATUS"
    return CpuFailure(stage,code)

def identity_matches(identity,model_pin):
    need(isinstance(identity,dict) and set(identity)=={"files","faster_whisper_version","device","compute","beam_size","vad","word_timestamps"}
         and set(identity["files"])==set(MODEL["files"])
         and all(SHA.fullmatch(x) for x in identity["files"].values())
         and identity["files"]["model.bin"]==MODEL["model_bin_sha256"]
         and all(identity[k]==MODEL[k] for k in ("faster_whisper_version","device","compute","beam_size","vad","word_timestamps"))
         and hashlib.sha256(json.dumps(identity,sort_keys=True,separators=(",",":")).encode()).hexdigest()==model_pin,
         "MEDIA_CPU_ACTUAL_MODEL_IDENTITY")

def execute_cpu(body,work,*,python_bin,worker_private_b64,get,cipher_directory):
    """Existing authenticated worker reader is mandatory; caller cannot
    supply a URL, local path, package or provider credential in job fields.
    """
    expected,bundle,signals=validate_session(body)
    pkg=media.unpack_bundle(bundle,work/"pkg")
    # Exact existing private R19 optional signal source, never a public source blob.
    (pkg/"r19_signals.py").write_bytes(signals)
    target=pkg/"compute_workload.py";raw=target.read_text(encoding="utf-8")
    old="    write_json(out/'receipt.json',receipt);print(json.dumps({'state':'TRANSCRIPTION_COMPLETE'"
    new="    if (Path(__file__).resolve().parent/'r19_signals.py').is_file():\n        try:\n            from r19_signals import analyze\n            analysis=analyze(source,segments,duration)\n            write_json(out/'analysis.json',analysis)\n            receipt['analysis_sha256']=sha(out/'analysis.json')\n        except Exception:\n            # Optional existing analysis may fail independently; verified ASR\n            # remains a real usable transcript and no analysis is claimed.\n            receipt['analysis_state']='failed_optional'\n    write_json(out/'receipt.json',receipt);print(json.dumps({'state':'TRANSCRIPTION_COMPLETE'"
    need(raw.count(old)==1,"MEDIA_CPU_ANALYSIS_SOURCE")
    candidate=raw.replace(old,new).encode("utf-8")
    need(hashlib.sha256(candidate).hexdigest()==ANALYSIS["compute_sha256"],"MEDIA_CPU_ANALYSIS_SOURCE")
    target.write_bytes(candidate)
    input_dir=work/"input";input_dir.mkdir(mode=0o700)
    c1.stage_inputs(verified_body=body,worker_private_b64=worker_private_b64,
                    expected=expected,existing_private_stage=input_dir,get=get)
    env={k:v for k,v in os.environ.items() if k in {"PATH","LANG","LC_ALL","SSL_CERT_FILE","SSL_CERT_DIR","TMPDIR"}}
    env.update(HOME=str(work),TMPDIR=str(work),PYTHONDONTWRITEBYTECODE="1",
               HF_HOME=str(work/"hf-home"),HF_HUB_DISABLE_IMPLICIT_TOKEN="1",HF_HUB_DISABLE_TELEMETRY="1")
    python_bin=Path(python_bin)
    need(python_bin.is_absolute() and python_bin.is_file(),"MEDIA_CPU_PYTHON")
    # Same secondary 3.12 runtime as native Media; install only in this fixed
    # admitted CPU branch, not all unrelated V2 jobs. No user-supplied package.
    p=subprocess.run([str(python_bin),"-I","-B","-c","import sys;assert sys.version_info[:2]==(3,12)"],
                     env=env,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
    need(p.returncode==0,"MEDIA_CPU_PYTHON")
    try:media.ensure_ffmpeg(work,env)
    except Exception:raise protocol.Held("MEDIA_CPU_FFMPEG") from None
    p=subprocess.run([str(python_bin),"-I","-B","-m","pip","--isolated","install","--disable-pip-version-check","--no-input","faster-whisper==1.1.1"],
                     env=env,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=900)
    need(p.returncode==0,"MEDIA_CPU_DEPENDENCY")
    descriptor=work/"cpu-descriptor.json";descriptor.write_bytes(protocol.canonical(expected))
    root=work/"r19";model=work/"model"
    log=work/"cpu-execution.log";status=work/"cpu-status.json"
    with log.open("xb") as out:
        p=subprocess.run([str(python_bin),"-I","-B","-c",DRIVER,str(pkg),str(input_dir),str(root),str(model),str(descriptor),str(status)],
                         cwd=pkg,env=env,stdout=out,stderr=out,check=False)
    if p.returncode!=0:raise child_failure(status,p.returncode)
    folder=root/"outputs"/expected["plan_id"]
    transcript=folder/"transcript.json";receipt=folder/"receipt.json"
    native=json.loads(receipt.read_bytes())
    need(native.get("schema")==RECEIPT and native.get("plan_id")==expected["plan_id"]
         and native.get("source_sha256")==expected["source_sha256"]
         and native.get("grant_sha256")==expected["grant_sha256"]
         and native.get("transcript_sha256")==digest(transcript)
         and type(native.get("segments")) is int and native["segments"]>0,
         "MEDIA_CPU_NATIVE_RECEIPT")
    identity_matches(native["asr_identity"],native["model_identity_sha256"])
    # Existing same-run A1 encrypted result artifact, two concrete outputs.
    with contextlib.ExitStack() as stack:
        paths=[(0,transcript),(1,receipt)]
        if native.get("analysis_sha256"):
            analysis=folder/"analysis.json"
            need(media.exact_file(analysis,max_bytes=32*1024*1024)>0 and digest(analysis)==native["analysis_sha256"],"MEDIA_CPU_ANALYSIS_RECEIPT")
            paths.append((2,analysis))
        objects=[(slot,stack.enter_context(path.open("rb")),media.exact_file(path),digest(path)) for slot,path in paths]
        payload=artifact.stage_artifact(objects,body=body,directory=cipher_directory)
    return {**native,**payload,"job_sha256":body["invocation"]["job_sha256"],
            "status":"completed","model_artifact":MODEL,"workbench_job_id":expected["workbench_job_id"],
            "native_receipt_sha256":digest(receipt)}

def owner_persist(cache_root,expected,terminal,transcript,native_receipt,verify_private_terminal,cache_factory,analysis=None):
    """Consume only the existing independently authenticated A1 result and
    stage the actual transcript derivative in the owning cache. No public
    artifact path, raw provider error or new media source accepted."""
    e=validate_expected(expected)
    need(verify_private_terminal(terminal) is True and terminal.get("status")=="completed"
         and terminal.get("schema")==RECEIPT and terminal.get("workbench_job_id")==e["workbench_job_id"]
         and terminal.get("model_artifact")==MODEL,"MEDIA_CPU_RESULT_SCOPE")
    resolve_owner_inputs(cache_root,e)
    transcript=c1.plain(transcript,32*1024*1024);native_receipt=c1.plain(native_receipt,65536)
    n=json.loads(native_receipt.read_bytes())
    need(digest(native_receipt)==terminal["native_receipt_sha256"]
         and all(terminal.get(k)==v for k,v in n.items())
         and n.get("schema")==RECEIPT and n.get("plan_id")==e["plan_id"]
         and n.get("source_sha256")==e["source_sha256"] and n.get("grant_sha256")==e["grant_sha256"]
         and digest(transcript)==n["transcript_sha256"],"MEDIA_CPU_RESULT_IDENTITY")
    identity_matches(n["asr_identity"],n["model_identity_sha256"])
    plan={"schema":PLAN,"source_sha256":e["source_sha256"],"grant_sha256":e["grant_sha256"],
          "model_identity_sha256":n["model_identity_sha256"]}
    raw=(json.dumps(plan,sort_keys=True,separators=(",",":"))+"\n").encode()
    need(hashlib.sha256(raw).hexdigest()==n["plan_sha256"],"MEDIA_CPU_RESULT_DERIVED_PLAN")
    segments=json.loads(transcript.read_bytes())
    duration=float(n["duration_seconds"])
    need(math.isfinite(duration) and 0<duration<=7200 and isinstance(segments,list) and len(segments)==n["segments"] and 0<len(segments)<=20000,
         "MEDIA_CPU_RESULT_SEGMENTS")
    for segment in segments:
        a,b=float(segment["start"]),float(segment["end"])
        need(math.isfinite(a) and math.isfinite(b) and 0<=a<b<=duration+.5 and isinstance(segment["text"],str) and bool(segment["text"].strip()),"MEDIA_CPU_RESULT_SEGMENTS")
    c=cache_factory(cache_root)
    try:
        recipe="r19-small.en-"+n["model_identity_sha256"]
        result=c.derivative(e["source_sha256"],"transcript",recipe,transcript)
        need(result==n["transcript_sha256"],"MEDIA_CPU_RESULT_CACHE")
        analysis_sha=None
        if n.get("analysis_sha256"):
            analysis=c1.plain(analysis,32*1024*1024)
            report=json.loads(analysis.read_bytes())
            need(digest(analysis)==n["analysis_sha256"] and report.get("schema")=="incomeengine.r19_signals.v1" and report.get("recipe")=="r19-cpu-acoustic-lexical-scene-v1" and abs(float(report["duration_seconds"])-duration)<=.5,"MEDIA_CPU_ANALYSIS_RECEIPT")
            analysis_sha=c.derivative(e["source_sha256"],"metadata","r19-cpu-acoustic-lexical-scene-v1-"+n["model_identity_sha256"],analysis)
            need(analysis_sha==n["analysis_sha256"],"MEDIA_CPU_ANALYSIS_CACHE")
    finally:c.db.close()
    proof={"schema":"incomeengine.private_cpu_transcription_import.v1","workbench_job_id":e["workbench_job_id"],
            "source_sha256":e["source_sha256"],"grant_sha256":n["grant_sha256"],"transcript_sha256":result,
            "model_identity_sha256":n["model_identity_sha256"],"plan_sha256":n["plan_sha256"],
            "segments":n["segments"],"native_receipt_sha256":digest(native_receipt),
            "state":"TRANSCRIPT_CACHED"}
    if analysis_sha:proof["analysis_sha256"]=analysis_sha
    elif n.get("analysis_state")=="failed_optional":proof["analysis_state"]="failed_optional"
    work=c1.directory(c1.directory(cache_root)/"workbench-jobs"/e["workbench_job_id"])
    path=work/"cpu-transcription-receipt.json";raw=protocol.canonical(proof)
    if path.exists():need(c1.plain(path,65536).read_bytes()==raw,"MEDIA_CPU_EXISTING_RECEIPT")
    else:c1.create(path,raw)
    return proof

FAILURES=frozenset({"MEDIA_CPU_EXACT_DESCRIPTOR","MEDIA_CPU_SCOPE","MEDIA_CPU_SOURCE_BUNDLE",
                   "MEDIA_CPU_PYTHON","MEDIA_CPU_DEPENDENCY","MEDIA_CPU_FFMPEG","MEDIA_CPU_TRANSCRIPTION",
                   "MEDIA_CPU_NATIVE_RECEIPT","MEDIA_CPU_ACTUAL_MODEL_IDENTITY",
                   "MEDIA_CPU_TERMINAL_SIZE","MEDIA_CPU_ANALYSIS_SOURCE","MEDIA_CPU_ANALYSIS_RECEIPT","MEDIA_CPU_UNCLASSIFIED","DRAFT_INPUT_TRANSPORT","DRAFT_INPUT_RELEASE_NOT_PRIVATE",
                   "DRAFT_INPUT_RELEASE_ASSET_CHANGED","DRAFT_INPUT_DOWNLOAD_REDIRECT","DRAFT_INPUT_ASSET_SIZE","DRAFT_INPUT_ASSET_DIGEST",
                   "DRAFT_INPUT_ZIP_MEMBERS","DRAFT_INPUT_ZIP_MEMBER","DRAFT_INPUT_ALL_CHUNKS","V2_INPUT_WIRE","V2_INPUT_MANIFEST_IDENTITY"})
def failure_terminal(body,exc):
    category=str(exc) if isinstance(exc,protocol.Held) and str(exc) in FAILURES else "MEDIA_CPU_UNCLASSIFIED"
    inv=body["invocation"];s=inv["portable_session"]
    result={"schema":RECEIPT,"job_sha256":inv["job_sha256"],"status":"failed",
            "plan_id":s.get("plan",{}).get("plan_id"),"failure_category":category}
    if isinstance(exc,CpuFailure):result.update(failure_stage=exc.stage,failure_code=exc.code)
    return result

def complete_cpu_job(body,work,*,python_bin,worker_private_b64,expected_head,publish_private_terminal):
    """Same incumbent encrypted bulk result publication and plaintext cleanup.
    Worker supplies the already-authenticated C1 get callback, not a URL field.
    """
    root=Path(os.environ["RUNNER_TEMP"]);cipher=root/"cc-v2-bulk-ciphertext";failed=False
    try:
        try:
            with draft.open_reader(body,work,expected_head=expected_head) as get:
                terminal=execute_cpu(body,work,python_bin=python_bin,worker_private_b64=worker_private_b64,
                                     get=get,cipher_directory=cipher)
            need(len(protocol.canonical(protocol.terminal_for(body,terminal)))<=262144-8,
                 "MEDIA_CPU_TERMINAL_SIZE")
        except Exception as exc:
            failed=True;terminal=failure_terminal(body,exc)
            if cipher.exists():shutil.rmtree(cipher)
    finally:shutil.rmtree(work)
    envelope=protocol.seal_terminal(body,terminal)
    if failed:
        publish_private_terminal(envelope);return
    with (root/"cc-v2-bulk-pending-terminal.json").open("xb") as f:f.write(protocol.canonical(envelope))
    with Path(os.environ["GITHUB_OUTPUT"]).open("a",encoding="utf-8") as f:f.write("bulk_artifact_ready=true\n")
