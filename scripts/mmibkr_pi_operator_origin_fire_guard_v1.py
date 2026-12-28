#!/usr/bin/env python3
"""Admit one fixed existing public-workflow commitment marker; no secrets here."""
import datetime as dt
import json
import os
import re
import subprocess
from pathlib import Path

MARKER="rendezvous/fire/mmibkr-pi-operator-origin-commitment-r1.json"
SCHEMA="mmibkr.pi.observation.origin.commitment.fire.v1"
ACTOR="XoticHaze"
REPOSITORY="XoticHaze/research-compute-public-"
REPO_ID=1358005162
SHA=re.compile(r"[0-9a-f]{40}")

def require(ok):
    if not ok: raise ValueError("ORIGIN_COMMITMENT_FIRE_HELD")

def git(root,*args):
    p=subprocess.run(["git","-C",str(root),*args],check=True,capture_output=True,text=True,timeout=8)
    return p.stdout.strip()

def verify():
    workspace=Path(os.environ["GITHUB_WORKSPACE"])
    trusted=workspace/"trusted-origin"
    event_repo=workspace/"marker-event"
    anchor=os.environ["APPROVED_ORIGIN_SOURCE_ANCHOR"]
    head=os.environ["GITHUB_SHA"]
    require(SHA.fullmatch(anchor) and SHA.fullmatch(head) and
            os.environ.get("GITHUB_EVENT_NAME")=="push" and
            os.environ.get("GITHUB_ACTOR")==ACTOR and os.environ.get("GITHUB_TRIGGERING_ACTOR")==ACTOR and
            os.environ.get("GITHUB_REPOSITORY")==REPOSITORY and os.environ.get("GITHUB_REPOSITORY_ID")==str(REPO_ID) and
            os.environ.get("GITHUB_REF")=="refs/heads/main" and os.environ.get("GITHUB_RUN_ATTEMPT")=="1")
    ev=json.loads(Path(os.environ["GITHUB_EVENT_PATH"]).read_text())
    before=ev.get("before")
    commits=ev.get("commits")
    require(SHA.fullmatch(str(before or "")) and ev.get("after")==head and ev.get("ref")=="refs/heads/main" and
            ev.get("forced") is False and ev.get("created") is False and ev.get("deleted") is False and
            (ev.get("sender") or {}).get("login")==ACTOR and (ev.get("repository") or {}).get("id")==REPO_ID and
            (ev.get("repository") or {}).get("full_name")==REPOSITORY and
            type(commits) is list and len(commits)==1 and commits[0].get("id")==head)
    require(git(trusted,"rev-parse","HEAD")==anchor and git(event_repo,"rev-parse","HEAD")==head and
            git(event_repo,"rev-list","--parents","-n","1",head)==head+" "+before)
    changed=git(event_repo,"diff-tree","--no-commit-id","--name-status","-r",head)
    require(changed in ("A\t"+MARKER,"M\t"+MARKER))
    raw=git(event_repo,"show","HEAD:"+MARKER)
    require(0<len(raw)<=2048)
    doc=json.loads(raw)
    require(type(doc) is dict and set(doc)=={"schema","request_id","operation","approved_source_anchor",
                "created_at","expires_at","provider_mutation_authorized","publisher_enable_authorized"} and
            doc["schema"]==SCHEMA and doc["operation"]=="verify_existing_origin_commitment_only" and
            doc["approved_source_anchor"]==anchor and
            doc["provider_mutation_authorized"] is False and doc["publisher_enable_authorized"] is False and
            type(doc["request_id"]) is str and re.fullmatch(r"[A-Za-z0-9._-]{12,128}",doc["request_id"]))
    created=dt.datetime.fromisoformat(doc["created_at"].replace("Z","+00:00"))
    expires=dt.datetime.fromisoformat(doc["expires_at"].replace("Z","+00:00"))
    now=dt.datetime.now(dt.timezone.utc)
    require(created.utcoffset() is not None and expires.utcoffset() is not None and
            0<(expires-created).total_seconds()<=600 and
            (now-created).total_seconds()>=-60 and now<=expires)
    print(json.dumps({"schema":SCHEMA,"request_id":doc["request_id"],"marker_admission":"PASS",
                      "provider_mutation_authorized":False,"publisher_enable_authorized":False},sort_keys=True))

if __name__=="__main__":
    try: verify()
    except Exception: raise SystemExit("ORIGIN_COMMITMENT_FIRE_HELD") from None
