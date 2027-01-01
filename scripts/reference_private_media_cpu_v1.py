"""Fixed R19 CPU adapter, downstream of existing authenticated V2 open_request.

Only existing compute_workload.py transcription is invoked. Input MP4,
authorization, plan and source ZIP are delivered by signed run-bound A1 slots.
Model snapshot is separately supplied by the runtime and verified by owning
compute_workload's exact model pin. Existing A1 artifact return is reused.
No provider acquisition, shell, publish, or model download.
"""
from __future__ import annotations
import contextlib
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import zipfile
from . import reference_private_placed_job_v2 as protocol
from . import reference_private_a1_input_v1 as ingress
from . import reference_private_a1_artifact_v1 as artifact

SCHEMA = "incomeengine.private_media_cpu_session.v1"
TERMINAL = "incomeengine.private_media_cpu_terminal.v1"
RECEIPT = "incomeengine.transcription_receipt.v1"
REPO = "XoticHaze/research-compute-public-"
ENTRY = "compute_workload.py"
NAMES = ("source.zip","plan.json","source.mp4","authorization.json")
FILES = {"clipper.py","clip_kit.py","media_cache.py","native_plan.py","selection_render.py",
         "review.py","voice_cache.py","compute_workload.py","r19_model.py","r19_signals.py"}
FIELDS = {"schema","source_commit","plan_id","plan_sha256","source_sha256","grant_sha256",
          "model_identity_sha256","selection_sha256","mode","inputs"}
ID = re.compile(r"[A-Za-z0-9][A-Za-z0-9_-]{2,39}")


def need(x,code):
    protocol.need(bool(x),code)


def sha(p):
    with p.open("rb") as f:
        return hashlib.file_digest(f,"sha256").hexdigest()


def session_for(body):
    inv=body["invocation"]; s=inv["portable_session"]
    need(inv["repository"]==REPO and inv["entrypoint"]==ENTRY and
         inv["expected_receipt_schema"]==TERMINAL and set(s)==FIELDS and
         s["schema"]==SCHEMA and s["source_commit"]==body["source_commit"] and
         protocol.valid(protocol.HEX40,s["source_commit"]) and ID.fullmatch(s["plan_id"]),
         "V2_CPU_SESSION")
    for k in ("plan_sha256","source_sha256","grant_sha256"):
        need(protocol.valid(protocol.HEX64,s[k]),"V2_CPU_PIN")
    need(s["mode"] in ("transcription","render"),"V2_CPU_MODE")
    render=s["mode"]=="render"
    need((protocol.valid(protocol.HEX64,s["selection_sha256"]) and s["model_identity_sha256"] is None) if render
         else (s["selection_sha256"] is None and protocol.valid(protocol.HEX64,s["model_identity_sha256"])),"V2_CPU_MODE_PIN")
    need(type(s["inputs"]) is list and len(s["inputs"])==(5 if render else 4),"V2_CPU_INPUT")
    for i,row in enumerate(s["inputs"]):
        need(type(row) is dict and set(row)=={"slot","bytes","sha256"} and type(row["slot"]) is int and
             row["slot"]==i and type(row["bytes"]) is int and 0<row["bytes"]<=
             (4*1024**3 if i==2 else (2*1024**2 if i in (0,4) else 65536)) and
             protocol.valid(protocol.HEX64,row["sha256"]),"V2_CPU_INPUT")
    need([r["sha256"] for r in s["inputs"][1:]]==[s[k] for k in ("plan_sha256","source_sha256","grant_sha256")+(("selection_sha256",) if render else ())],"V2_CPU_INPUT_PIN")
    return s


def unpack(path, target):
    target.mkdir(mode=0o700)
    with zipfile.ZipFile(path) as z:
        infos=z.infolist(); names=[i.filename for i in infos]
        need(len(names)==len(set(names)) and set(names)==FILES|{"manifest.json"},"V2_CPU_BUNDLE_MEMBERS")
        for i in infos:
            need(i.compress_type==zipfile.ZIP_STORED and 0<i.file_size<=path.stat().st_size and
                 stat.S_IFMT(i.external_attr>>16) in (0,stat.S_IFREG) and not i.flag_bits&1,
                 "V2_CPU_BUNDLE_MEMBER")
        m=json.loads(z.read("manifest.json"),object_pairs_hook=protocol._unique)
        need(m["schema"]=="incomeengine.compute_source_bundle.v1" and m["entrypoint"]==ENTRY and
             m["contains_private_input"] is False and m["execution_authority"] is False and
             set(m["files"])==FILES,"V2_CPU_BUNDLE")
        for name in sorted(FILES):
            b=z.read(name)
            need(hashlib.sha256(b).hexdigest()==m["files"][name],"V2_CPU_BUNDLE_HASH")
            with (target/name).open("xb") as f:f.write(b)


def execute(body, work, *, worker_private_b64, get, python_bin, model, cipher_directory):
    """Return terminal for the incumbent V2 encrypted result publisher.
    Caller owns worker cleanup, typed private failure terminal and admission.
    """
    s=session_for(body); work=Path(work).absolute();render=s["mode"]=="render"
    model=Path(model).absolute() if not render else None
    need(work.is_dir() and work.resolve()==work and (render or (model.is_dir() and model.resolve()==model)),"V2_CPU_RUNTIME")
    need(shutil.disk_usage(work).free>4*1024**3+sum(r["bytes"] for r in s["inputs"]),"V2_CPU_DISK")
    pd=work/"plans"/s["plan_id"];pd.mkdir(mode=0o700,parents=True)
    (work/"outputs").mkdir(mode=0o700)
    for i,name in enumerate(NAMES+(("selection.zip",) if render else ())):
        with (pd/name).open("xb+") as f:
            ingress.open_input(body=body,slot=i,worker_private_b64=worker_private_b64,get=get,staging=f)
    plan=json.loads((pd/"plan.json").read_text(),object_pairs_hook=protocol._unique)
    if render:
        need(plan.get("schema")=="incomeengine.media_plan.v3" and
             all(plan[k]==s[k] for k in ("source_sha256","grant_sha256","selection_sha256")),"V2_CPU_RENDER_PLAN")
    else:
        need(plan=={"schema":"incomeengine.media_transcription_plan.v1",
                    **{k:s[k] for k in ("source_sha256","grant_sha256","model_identity_sha256")}},"V2_CPU_PLAN")
    unpack(pd/"source.zip",work/"source")
    # The exact already-verified V2 signature authorizes this isolated plan only.
    with (work/"accepted-plans.json").open("x") as f:
        json.dump({"schema":"incomeengine.accepted_media_plans.v1","plans":[
            {"plan_id":s["plan_id"],"plan_sha256":s["plan_sha256"]}]},f)
    env=dict(os.environ,HF_HUB_OFFLINE="1",TRANSFORMERS_OFFLINE="1")
    # Do not pass provider/CI credentials to private inference subprocess.
    env={k:v for k,v in env.items() if k in {"PATH","HOME","LANG","LC_ALL","LD_LIBRARY_PATH","HF_HUB_OFFLINE","TRANSFORMERS_OFFLINE","TMPDIR","SYSTEMROOT"}}
    from .reference_private_media_executor_v1 import ensure_ffmpeg
    ensure_ffmpeg(work,env)
    with (work/"execution.log").open("xb") as log:
        proc=subprocess.run([str(python_bin),str(work/"source"/ENTRY),"run","--root",str(work),
            "--plan-id",s["plan_id"],"--plan-sha256",s["plan_sha256"]]+([] if render else ["--model",str(model)]),
            cwd=work/"source",env=env,stdout=log,stderr=log,check=False,timeout=7200)
    need(proc.returncode==0,"V2_CPU_WORKLOAD_FAILED")
    out=work/"outputs"/s["plan_id"]
    rpath=out/"receipt.json";tpath=out/"transcript.json"
    receipt=json.loads(rpath.read_text(),object_pairs_hook=protocol._unique)
    if render:
        need(receipt["schema"]=="incomeengine.clip_batch.v1" and all(receipt[k]==s[k] for k in
            ("source_sha256","grant_sha256","selection_sha256")),"V2_CPU_RENDER_RECEIPT")
        clips=receipt.get("clips",[])
        need(1<=len(clips)<=10,"V2_CPU_RENDER_COUNT")
        paths=[rpath]; rows=[]
        for i,c in enumerate(clips,1):
            name=f"clip_{i:02}.mp4";p=out/name
            need(c["file"]==name and p.is_file() and not p.is_symlink() and sha(p)==c["sha256"],"V2_CPU_RENDER_CLIP")
            paths.append(p);rows.append({"slot":i,"sha256":c["sha256"]})
        with contextlib.ExitStack() as stack:
            objects=[(i,stack.enter_context(p.open("rb")),p.stat().st_size,sha(p)) for i,p in enumerate(paths)]
            bulk=artifact.stage_artifact(objects,body=body,directory=cipher_directory)
        return {"schema":TERMINAL,"job_sha256":body["invocation"]["job_sha256"],
                "plan_id":s["plan_id"],"plan_sha256":s["plan_sha256"],"state":"rendered",
                "receipt_sha256":sha(rpath),"clips":rows,**bulk}
    need(receipt["schema"]==RECEIPT and all(receipt[k]==s[k] for k in
         ("plan_id","plan_sha256","source_sha256","grant_sha256","model_identity_sha256")) and
         receipt["transcript_sha256"]==sha(tpath),"V2_CPU_RECEIPT")
    apath=out/"analysis.json"
    need(receipt.get("analysis_sha256")==sha(apath),"V2_CPU_ANALYSIS_RECEIPT")
    with contextlib.ExitStack() as stack:
        objects=[(i,stack.enter_context(p.open("rb")),p.stat().st_size,sha(p))
                 for i,p in enumerate((rpath,tpath,apath))]
        bulk=artifact.stage_artifact(objects,body=body,directory=cipher_directory)
    return {"schema":TERMINAL,"job_sha256":body["invocation"]["job_sha256"],
            "plan_id":s["plan_id"],"plan_sha256":s["plan_sha256"],"state":"transcribed",
            "receipt_sha256":sha(rpath),"transcript_sha256":sha(tpath),"analysis_sha256":sha(apath),**bulk}


def prepare_runtime(work,session):
    """Provision the pinned public CPU model without exposing private media or CI credentials."""
    from . import r19_model
    import sys
    if session["model_identity_sha256"]!=r19_model.expected_identity()[1]:
        raise ValueError("V2_CPU_MODEL_NOT_PREPROVISIONED")
    root=Path(work)/"runtime";root.mkdir(mode=0o700)
    python=Path(os.environ.get("REFERENCE_MEDIA_PYTHON") or sys.executable)
    if not python.is_absolute():
        python=Path(shutil.which(str(python)) or "")
    need(python.is_file(),"V2_CPU_PYTHON")
    env={k:v for k,v in os.environ.items() if k in {"PATH","HOME","LANG","LC_ALL","LD_LIBRARY_PATH","TMPDIR","SYSTEMROOT"}}
    env.update(PIP_CONFIG_FILE=os.devnull,PIP_DISABLE_PIP_VERSION_CHECK="1",PIP_NO_INPUT="1",
               HF_HUB_DISABLE_IMPLICIT_TOKEN="1",HF_HUB_DISABLE_TELEMETRY="1",HF_HOME=str(root/"hf"))
    with (root/"bootstrap.log").open("xb") as log:
        subprocess.run([str(python),"-m","venv",str(root/"venv")],env=env,stdout=log,stderr=log,check=True,timeout=120)
        venv=root/"venv"/"bin"/"python"
        subprocess.run([str(venv),"-m","pip","install","--index-url","https://pypi.org/simple",
                        "--no-input","--only-binary=:all:","faster-whisper=="+r19_model.VERSION],
                       env=env,stdout=log,stderr=log,check=True,timeout=600)
        model=root/"model"
        subprocess.run([str(venv),str(Path(r19_model.__file__).absolute()),"--provision",str(model)],
                       env=env,stdout=log,stderr=log,check=True,timeout=900)
    return str(venv),str(model)


def complete_cpu_job(body,work,*,worker_private_b64,publish_private_terminal):
    """Existing workflow's ciphertext-only artifact/terminal completion path."""
    from .reference_private_a1_input_v1 import run_relay_reader
    root=Path(os.environ["RUNNER_TEMP"])
    cipher=root/"cc-v2-bulk-ciphertext"
    s=session_for(body)
    failed=False
    category="MEDIA_CPU_RUNTIME_OR_INPUT_FAILED"
    try:
        try:
            model=os.environ.get("REFERENCE_MEDIA_MODEL_DIR","")
            python=os.environ.get("REFERENCE_MEDIA_PYTHON","")
            if s["mode"]=="render":
                import sys
                python=os.environ.get("REFERENCE_MEDIA_PYTHON") or sys.executable
                model=None
            elif not model or not Path(model).is_dir() or not python or not Path(python).is_file():
                category="MEDIA_CPU_MODEL_RUNTIME_UNAVAILABLE"
                python,model=prepare_runtime(work,s)
            category="MEDIA_CPU_RUNTIME_OR_INPUT_FAILED"
            terminal=execute(body,work,worker_private_b64=worker_private_b64,
                get=run_relay_reader(body["binding"]["run_id"]),python_bin=python,
                model=model,cipher_directory=cipher)
            need(len(protocol.canonical(protocol.terminal_for(body,terminal)))<=262144-8,"V2_CPU_TERMINAL_SIZE")
        except Exception:
            failed=True
            terminal={"schema":TERMINAL,"job_sha256":body["invocation"]["job_sha256"],
                "plan_id":s["plan_id"],"plan_sha256":s["plan_sha256"],"state":"failed",
                "failure_category":category}
            if cipher.exists():shutil.rmtree(cipher)
    finally:
        shutil.rmtree(work)
    envelope=protocol.seal_terminal(body,terminal)
    if failed:
        publish_private_terminal(envelope)
        print("REFERENCE_V2_PRIVATE_RESULT_PUBLISHED=1")
        return
    with (root/"cc-v2-bulk-pending-terminal.json").open("xb") as f:
        f.write(protocol.canonical(envelope))
    with Path(os.environ["GITHUB_OUTPUT"]).open("a",encoding="utf-8") as f:
        f.write("bulk_artifact_ready=true\n")
    print("REFERENCE_V2_BULK_CIPHERTEXT_READY=1")

