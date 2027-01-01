"""Canonical caller of the existing opaque V2 exchange; no new broker or route."""
from __future__ import annotations
import base64, hashlib, json, os, shutil, subprocess, sys, tempfile, time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from scripts import live_reference_harness_v1 as transport
from scripts import reference_private_placed_job_v2 as protocol
from scripts.opaque_bidirectional_capsule_p256_aesgcm_v1 import generate_keypair
from scripts.reference_release_ticket_v1 import verify_ticket, ExpectedRelease

FIRE = "rendezvous/fire/mmibkr-canonical-research-session-bau-r1.json"
REPO = "XoticHaze/research-compute-public-"
BROKER_PUBLIC = "BGyD2DHZ02Y7w4E1X71fpTVuesAnjWwAagQTpf84fsoL8/EYmgvmrLeAyVITkcVHlXjzfd58ycrCXc6t/w26gHI="
BROKER_ID = "sha256:5267c6de5e887766ab9660ca50fe5d14f7bceeb4bb3f89d139b2a4dd6d0143d1"

def put_once(path, node):
    payload = base64.b64encode(protocol.canonical(node) + b"\n").decode("ascii")
    # GitHub create-only, never overwrite offer/result or retry ambiguous writes.
    response = transport._api(f"/repos/{REPO}/contents/{path}", method="PUT",
        node={"message":"ref: encrypted exchange","content":payload,"branch":"main"})
    protocol.need(isinstance(response,dict) and response.get("content",{}).get("path")==path,
                  "V2_PUBLICATION_UNCONFIRMED")

def policy():
    # This file is inside the immutable reusable-harness checkout, not a dispatch input.
    node=json.loads((ROOT/"config/reference-placement-issuer-v2.json").read_text())
    protocol.need(set(node)=={"schema","state","issuer_id","ed25519_public_key_b64"}
        and node["schema"]=="reference-placement-issuer-v2" and node["state"]=="admitted"
        and protocol.valid(protocol.IDENT,node["issuer_id"])
        and len(base64.b64decode(node["ed25519_public_key_b64"],validate=True))==32,
        "V2_ISSUER_UNADMITTED")
    return node

def execute_canonical(body, work):
    inv=body["invocation"]
    protocol.need(inv["repository"]==REPO
        and inv["entrypoint"]=="scripts/mmibkr_canonical_session_runner_v1.py"
        and inv["portable_session"].get("schema")=="mmibkr.canonical_session.v1"
        and inv["expected_receipt_schema"]=="mmibkr.canonical_session_receipt.v1",
        "V2_EXECUTOR_BINDING_UNSUPPORTED")
    (work/"canonical-session.json").write_bytes(protocol.canonical(inv["portable_session"]))
    (work/"source-commit.txt").write_text(body["source_commit"],encoding="ascii")
    env=dict(os.environ,RUNNER_TEMP=str(work),GH_TOKEN=os.environ["GITHUB_TOKEN"],
             FLEET_AUTHORITY_BASE="https://fleet-authority.slenderiq.workers.dev",
             EXCHANGE_REF="rendezvous-exchange",RESPONSE_ROOT="rendezvous/responses",
             RECIPIENT_ROOT="rendezvous/recipients")
    # All source/corpus materialization and workload output remain in the private temp directory.
    with (work/"execution.log").open("wb") as log:
        result=subprocess.run(["bash",str(ROOT/"scripts/mmibkr_canonical_session_v2.sh")],
            cwd=ROOT,env=env,stdout=log,stderr=log,check=False)
    if result.returncode!=0:
        from scripts.reference_private_canonical_failure_v1 import classify_private_log
        raise classify_private_log(work/"execution.log")
    try:
        terminal=json.loads((work/"session-terminal.json").read_text())
    except (OSError,ValueError):
        from scripts.reference_private_canonical_failure_v1 import CanonicalFailure
        raise CanonicalFailure("CANONICAL_SESSION","CANONICAL_TERMINAL_INVALID") from None
    if terminal.get("schema")!=inv["expected_receipt_schema"] or terminal.get("status")!="completed":
        from scripts.reference_private_canonical_failure_v1 import session_failure
        raise session_failure(terminal)
    # Include full owning receipts and generated artifacts, not public summaries.
    files=[]
    size=0
    receipts=work/"receipts"
    for path in sorted(receipts.rglob("*")):
        protocol.need(not path.is_symlink(),"V2_RESULT_SYMLINK")
        if not path.is_file() or path.relative_to(receipts).parts[0]=="session-inputs":
            continue
        size+=path.stat().st_size
        if size>160000:
            from scripts.reference_private_canonical_failure_v1 import CanonicalFailure
            raise CanonicalFailure("CANONICAL_SESSION","CANONICAL_RESULT_SIZE")
        raw=path.read_bytes()
        files.append({"path":path.relative_to(receipts).as_posix(),
                     "sha256":hashlib.sha256(raw).hexdigest(),
                     "content_b64":base64.b64encode(raw).decode("ascii")})
    terminal["job_sha256"]=inv["job_sha256"]
    terminal["private_receipt_files"]=files
    return terminal

def main():
    os.umask(0o077)
    pinned=policy()
    run_id=os.environ["GITHUB_RUN_ID"]
    protocol.need(os.environ["GITHUB_REPOSITORY"]==REPO
        and os.environ["GITHUB_RUN_ATTEMPT"]=="1"
        and os.environ["GITHUB_EVENT_NAME"]=="push"
        and protocol.valid(protocol.HEX40,os.environ["GITHUB_SHA"]),
        "V2_RUN_CONTEXT")
    # Immutable event commit prevents mutable-fire races.
    fire=transport._api(f"/repos/{REPO}/contents/{FIRE}?ref={os.environ['GITHUB_SHA']}")
    bootstrap=json.loads(base64.b64decode("".join(fire["content"].split()),validate=True))
    protocol.need(set(bootstrap)=={"schema","intent"}
        and bootstrap["schema"]=="reference-live-intent-v1","V2_FIRE_FIELDS")
    intent=json.loads(base64.b64decode(bootstrap["intent"]["payload_b64"],validate=True))
    private,public,key_id=generate_keypair()
    ticket=transport._broker_release(bootstrap["intent"],key_id)
    protocol.need("sha256:"+hashlib.sha256(base64.b64decode(BROKER_PUBLIC)).hexdigest()==BROKER_ID,
                  "V2_BROKER_PIN")
    release_claim=verify_ticket(ticket,signer_public_b64=BROKER_PUBLIC,
        expected=ExpectedRelease(intent["grant_id"],run_id,"1",intent["harness_sha"],key_id))
    binding={"run_id":run_id,"run_attempt":1,"grant_id":intent["grant_id"],
             "harness_sha":intent["harness_sha"],"worker_key_id":key_id}
    base=f"proof/live/{run_id}"
    put_once(base+"/offer.json",{"schema":"reference-live-offer-v1","run_id":run_id,
        "worker_public_b64":public,"worker_key_id":key_id,"ticket":ticket})
    request=None
    # Existing ticket lifetime, not a shorter arbitrary mailbox wait. This
    # allows a run-bound ciphertext input upload before the private bind.
    deadline=time.monotonic()+max(0,min(900,release_claim['admission_not_after']-int(time.time())))
    while time.monotonic()<deadline and request is None:
        request=transport._get_json(base+"/request.json")
        if request is None: time.sleep(2)
    protocol.need(request is not None,"V2_REQUEST_TIMEOUT")
    body=protocol.open_request(request,worker_private_b64=private,expected_binding=binding,
        trusted_issuer_id=pinned["issuer_id"],trusted_ed25519_public_b64=pinned["ed25519_public_key_b64"])
    # Copy pinned, fixed canonical workload adapter only; no caller-selected command.
    work=Path(tempfile.mkdtemp(prefix="cc-v2-",dir=os.environ["RUNNER_TEMP"]))
    # Independently signed fixed media ABI only. Direct MM block below is
    # untouched, including its original cleanup, size cap and terminal route.
    if body["invocation"]["portable_session"].get("schema")=="incomeengine.private_native_transcription_session.v1":
        from scripts.reference_private_media_cpu_executor_v1 import complete_cpu_job
        complete_cpu_job(body,work,python_bin=os.environ.get("REFERENCE_MEDIA_PYTHON",""),
            worker_private_b64=private,expected_head=os.environ["GITHUB_SHA"],
            publish_private_terminal=lambda envelope:put_once(base+"/result.json",envelope))
        return
    if body["invocation"]["portable_session"].get("schema")=="incomeengine.private_native_acquisition_session.v1":
        from scripts.reference_private_worker_completion_v2 import complete_media_job
        complete_media_job(body,work,publish_private_terminal=lambda envelope:put_once(base+"/result.json",envelope))
        return
    try:
        from scripts.reference_private_canonical_failure_v1 import (is_autotuner,
            CanonicalFailure,failure_terminal)
        try:
            terminal=execute_canonical(body,work)
            # Preserve the original direct result size limit.
            if len(protocol.canonical(protocol.terminal_for(body,terminal)))>262144-8:
                raise CanonicalFailure("CANONICAL_SESSION","CANONICAL_RESULT_SIZE")
        except Exception as exc:
            if not is_autotuner(body):raise
            terminal=failure_terminal(body,exc)
    finally:
        shutil.rmtree(work)
    envelope=protocol.seal_terminal(body,terminal)
    # JSON envelope can exceed protocol's inner limit for larger buckets; this
    # direct route only uses the existing <=256 KiB padded bucket.
    put_once(base+"/result.json",envelope)
    print("REFERENCE_V2_PRIVATE_RESULT_PUBLISHED=1")

if __name__=="__main__":
    try:
        main()
    except Exception:
        print("REFERENCE_V2_EXECUTION_HELD=1")
        sys.exit(1)
