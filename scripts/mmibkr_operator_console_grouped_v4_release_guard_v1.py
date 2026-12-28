#!/usr/bin/env python3
"""Fixed route discriminator and reviewed grouped release marker guard; no secrets."""
import datetime as dt
import hashlib
import json
import os
import re
import subprocess
import sys
from pathlib import Path

LEGACY="rendezvous/fire/mmibkr-operator-console-deploy-r1"
GROUPED="rendezvous/fire/mmibkr-operator-console-v4-grouped-release-r1.json"
PLAN="scripts/mmibkr_operator_console_grouped_v4_release_plan.json"
SCHEMA="mmibkr.operator_console.grouped_v4_release.fire.v1"
REPO="XoticHaze/research-compute-public-"
ACTOR="XoticHaze"
REPO_ID=1358005162
SHA40=re.compile(r"[0-9a-f]{40}")
SHA64=re.compile(r"[0-9a-f]{64}")

def require(ok):
    if not ok: raise ValueError("GROUPED_V4_RELEASE_ADMISSION_HELD")

def git(root,*args):
    p=subprocess.run(["git","-C",str(root),*args],check=True,capture_output=True,text=True,timeout=20)
    return p.stdout.strip()

def classify_paths(paths):
    # Preserve the existing legacy marker on multi-commit pushes and unrelated
    # source diffs; a mixed/new marker is never an implicit legacy deployment.
    paths=set(paths)
    if GROUPED in paths:
        return "grouped" if paths=={GROUPED} else "held"
    return "legacy" if LEGACY in paths else "held"

def route_push():
    ev=json.loads(Path(os.environ["GITHUB_EVENT_PATH"]).read_text())
    head=os.environ["GITHUB_SHA"]
    before=ev.get("before")
    require(os.environ.get("GITHUB_EVENT_NAME")=="push" and
            os.environ.get("GITHUB_REF")=="refs/heads/main" and
            SHA40.fullmatch(str(before or "")) and before!="0"*40 and
            SHA40.fullmatch(head) and ev.get("after")==head)
    root=Path(os.environ["GITHUB_WORKSPACE"])
    require(git(root,"rev-parse","HEAD")==head)
    # Exact event endpoints, not only head_commit.modified. Legacy path
    # filters can represent a reviewed multi-commit push.
    try: git(root,"cat-file","-e",before+"^{commit}")
    except subprocess.CalledProcessError:
        git(root,"fetch","--no-tags","--depth=1","origin",before)
    changed=git(root,"diff","--name-only",before,head).splitlines()
    scope=classify_paths(changed)
    with Path(os.environ["GITHUB_OUTPUT"]).open("a",encoding="utf-8") as out:
        out.write("scope="+scope+"\n")
    print("GROUPED_V4_FIXED_FIRE_SCOPE="+scope)

def canonical(value):
    return json.dumps(value,sort_keys=True,separators=(",",":"),ensure_ascii=True,allow_nan=False).encode("ascii")

def load_plan(path):
    doc=json.loads(path.read_text())
    require(type(doc) is dict and doc.get("schema")=="mmibkr.operator_console.grouped_v4_release_review.v1")
    # Inert review source cannot acquire private source or provider access.
    require(doc.get("review_ready") is True and all(type(doc.get(k)) is str and
             SHA64.fullmatch(doc[k]) and doc[k]!="0"*64 for k in (
             "private_source_pin_sha256","private_asset_manifest_sha256","fleet_v4_review_admission_receipt_sha256",
             "current_production_version_sha256","current_production_deployment_sha256",
             "publisher_origin_commitment_sha256")) and
            doc.get("source_transport")=="fleet_authority_oidc_private_archive_stream" and
            doc.get("private_vault_manifest_sha256")=="0"*64 and
            type(doc.get("private_asset_count")) is int and 0<doc["private_asset_count"]<=20000 and
            type(doc.get("private_asset_bytes")) is int and 0<doc["private_asset_bytes"]<=64*1024**2 and
            doc.get("consumer_signed_pair_verification")=="LATEST_FRESH_EXISTING_ENROLLED_KEY_READ_ONLY_GROUPED_STATUS_COUNTS" and
            doc.get("reader_admission_approved") is False and doc.get("visual_only") is False and
            doc.get("publisher_binding_policy")=="REPLACE_EXACT_REUSABLE_STATUS_COUNTS_ONLY" and
            doc.get("publisher_enable_authorized") is True and doc.get("account_count_enable_authorized") is True and
            doc.get("finance_enable_authorized") is False)
    return doc

def admit():
    workspace=Path(os.environ["GITHUB_WORKSPACE"])
    trusted=workspace/"trusted-v4-release"
    event_repo=workspace/"marker-event"
    anchor=os.environ["APPROVED_GROUPED_SOURCE_ANCHOR"]
    head=os.environ["GITHUB_SHA"]
    require(SHA40.fullmatch(anchor) and SHA40.fullmatch(head) and
            os.environ.get("GITHUB_EVENT_NAME")=="push" and
            os.environ.get("GITHUB_ACTOR")==ACTOR and os.environ.get("GITHUB_TRIGGERING_ACTOR")==ACTOR and
            os.environ.get("GITHUB_REPOSITORY")==REPO and os.environ.get("GITHUB_REPOSITORY_ID")==str(REPO_ID) and
            os.environ.get("GITHUB_REF")=="refs/heads/main" and os.environ.get("GITHUB_RUN_ATTEMPT")=="1")
    ev=json.loads(Path(os.environ["GITHUB_EVENT_PATH"]).read_text())
    before=ev.get("before"); commits=ev.get("commits")
    require(SHA40.fullmatch(str(before or "")) and ev.get("after")==head and ev.get("ref")=="refs/heads/main" and
            ev.get("forced") is False and ev.get("created") is False and ev.get("deleted") is False and
            (ev.get("sender") or {}).get("login")==ACTOR and (ev.get("repository") or {}).get("id")==REPO_ID and
            (ev.get("repository") or {}).get("full_name")==REPO and type(commits) is list and len(commits)==1 and commits[0].get("id")==head)
    require(git(trusted,"rev-parse","HEAD")==anchor and git(event_repo,"rev-parse","HEAD")==head and
            git(event_repo,"rev-list","--parents","-n","1",head)==head+" "+before)
    require(git(event_repo,"diff-tree","--no-commit-id","--name-status","-r",head) in ("A\t"+GROUPED,"M\t"+GROUPED))
    raw=git(event_repo,"show","HEAD:"+GROUPED); require(0<len(raw)<=4096)
    doc=json.loads(raw); plan=load_plan(trusted/PLAN)
    plan_hash=hashlib.sha256(canonical(plan)).hexdigest()
    require(type(doc) is dict and set(doc)=={"schema","request_id","operation","approved_source_anchor",
                "approved_plan_sha256","publisher_origin_commitment_sha256","private_review_selector_sha256","created_at","expires_at",
                "stage_authorized","production_promote_authorized","reader_admission_authorized",
                "publisher_enable_authorized","finance_enable_authorized","account_count_enable_authorized"} and
            doc["schema"]==SCHEMA and doc["operation"]=="stage_and_conditionally_promote_exact_reviewed_v4" and
            doc["approved_source_anchor"]==anchor and doc["approved_plan_sha256"]==plan_hash and
            doc["publisher_origin_commitment_sha256"]==plan["publisher_origin_commitment_sha256"] and
            type(doc["private_review_selector_sha256"]) is str and SHA64.fullmatch(doc["private_review_selector_sha256"]) and
            doc["private_review_selector_sha256"]!="0"*64 and
            doc["stage_authorized"] is True and doc["production_promote_authorized"] is True and
            doc["reader_admission_authorized"] is plan["reader_admission_approved"] and
            doc["publisher_enable_authorized"] is plan["publisher_enable_authorized"] is True and
            doc["account_count_enable_authorized"] is plan["account_count_enable_authorized"] is True and
            doc["finance_enable_authorized"] is False and
            type(doc["request_id"]) is str and re.fullmatch(r"[A-Za-z0-9._-]{12,128}",doc["request_id"]))
    created=dt.datetime.fromisoformat(doc["created_at"].replace("Z","+00:00"))
    expires=dt.datetime.fromisoformat(doc["expires_at"].replace("Z","+00:00"))
    now=dt.datetime.now(dt.timezone.utc)
    require(created.utcoffset() is not None and expires.utcoffset() is not None and
            0<(expires-created).total_seconds()<=600 and (now-created).total_seconds()>=-60 and now<=expires)
    # Trusted immutable job consumes this local proof; no provider/source
    # secrets have been made available at this point.
    proof={"schema":"mmibkr.operator_console.grouped_v4_release.admission.v1","request_id":doc["request_id"],
           "public_source_anchor":anchor,"head":head,"plan_sha256":plan_hash,"reader_admission_authorized":doc["reader_admission_authorized"],
           "publisher_enable_authorized":doc["publisher_enable_authorized"],"account_count_enable_authorized":doc["account_count_enable_authorized"],
           "finance_enable_authorized":False,
           "run_id":os.environ["GITHUB_RUN_ID"],"run_attempt":os.environ["GITHUB_RUN_ATTEMPT"],"admitted_at":now.isoformat(),
           "private_review_selector_sha256":doc["private_review_selector_sha256"]}
    out=Path(os.environ["RUNNER_TEMP"])/"mmibkr-grouped-v4-admission.json"
    out.write_text(json.dumps(proof,sort_keys=True)+"\n")
    print("GROUPED_V4_EXACT_OWNER_MARKER=PASS")

if __name__=="__main__":
    try:
        require(len(sys.argv)==2 and sys.argv[1] in ("--route","--admit"))
        route_push() if sys.argv[1]=="--route" else admit()
    except Exception: raise SystemExit("GROUPED_V4_RELEASE_ADMISSION_HELD") from None
