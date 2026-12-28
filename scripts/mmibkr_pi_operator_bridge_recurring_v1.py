#!/usr/bin/env python3
"""Inert recurring publisher candidate: existing BOT + account count-only roles.

Complete exact commitment/owner approval before activation. No finance or broker
credentials, no request-owned URL or path, no additional provider route.
"""
import base64
import hashlib
import json
import os
import re
from datetime import datetime, timezone
from urllib.parse import quote, urlencode
from urllib.request import Request
from scripts import mmibkr_pi_operator_bridge_v1 as bridge
from scripts.mmibkr_pi_operator_origin_commitment_v1 import ACCOUNT_PREFIX, verify_origin

# Actual exact owner-approved native receipt run 52300343149. The immutable
# producer independently checks this commitment, never a caller value.
APPROVED_ORIGIN_COMMITMENT = "7bbcb6e2b92a9479a463031734b24073587e9944bbcb589606cef1f237d06619"
# Account v2 is the existing root-approved fixed native read-only producer,
# not a detached Ed25519 attestation. Its separate owner-held repo variable is
# read only by the immutable reusable job; no caller input can enable it.
ACCOUNT_COUNT_ORIGIN_ADMISSION_VAR="MMIBKR_PI_ACCOUNT_COUNT_ORIGIN_ENABLED"
RECORD_SCHEMA="commandcenter.pi.account_observation_outbox.v1"
PRODUCER="root_approved_existing_agent_snapshot_reader"
RECORD_KEYS={"schema","node_id","observation_id","observed_at","snapshot_sha256",
             "snapshot","producer","read_only","broker_mutation_attempted"}
SNAPSHOT_KEYS={"schema","node_id","observed_at","read_only","broker_mutation_attempted",
 "historical_fills_complete","canonical_execution_writer_verified","account_numbers_emitted",
 "status","reason","expected_account_matched","managed_account_count","position_count_all_managed",
 "open_order_count_all_managed","recent_execution_count_all_managed","expected_account_position_count",
 "expected_account_open_order_count","expected_account_recent_execution_count","unattributed_record_count",
 "foreign_account_record_count","expected_account_symbol_position_counts",
 "expected_account_symbol_open_order_counts","selected_scope_authority"}
BASE="https://mmibkr-operator-console.slenderiq.workers.dev"
HEX40=re.compile(r"[0-9a-f]{40}")

def require(ok):
    if not ok:
        raise ValueError("ACCOUNT_ORIGIN_HELD")

def exact_account_envelope():
    # verify_origin must precede any private read, including direct invocation.
    verify_origin(APPROVED_ORIGIN_COMMITMENT)
    require(os.environ.get(ACCOUNT_COUNT_ORIGIN_ADMISSION_VAR)=="true")
    token=os.environ["PI_OUTBOX_GITHUB_READ_TOKEN"]
    root="/repos/"+quote(os.environ["PI_OUTBOX_REPO"],safe="/")
    branch=os.environ["PI_OUTBOX_REF"]
    obj=bridge.github(root+"/git/ref/heads/"+quote(branch,safe=""),token)
    head=(obj.get("object") or {}).get("sha")
    require(type(head) is str and HEX40.fullmatch(head))
    commit=bridge.github(root+"/git/commits/"+head,token)
    tree_sha=(commit.get("tree") or {}).get("sha")
    for name in ACCOUNT_PREFIX.split("/"):
        require(type(tree_sha) is str and HEX40.fullmatch(tree_sha))
        tree=bridge.github(root+"/git/trees/"+tree_sha,token)
        require(tree.get("sha")==tree_sha and tree.get("truncated") is False and type(tree.get("tree")) is list)
        rows=[x for x in tree["tree"] if x.get("path")==name]
        require(len(rows)==1 and rows[0].get("type")=="tree")
        tree_sha=rows[0].get("sha")
    require(type(tree_sha) is str and HEX40.fullmatch(tree_sha))
    tree=bridge.github(root+"/git/trees/"+tree_sha,token)
    require(tree.get("sha")==tree_sha and tree.get("truncated") is False and type(tree.get("tree")) is list)
    rows=[x for x in tree["tree"] if x.get("type")=="blob" and
          re.fullmatch(r"piobs-[0-9]{14}-[0-9a-f]{16}\.json",str(x.get("path","")))]
    require(bool(rows))
    row=max(rows,key=lambda x:x["path"])
    blob_sha=row.get("sha")
    require(type(blob_sha) is str and HEX40.fullmatch(blob_sha))
    blob=bridge.github(root+"/git/blobs/"+blob_sha,token)
    require(blob.get("encoding")=="base64")
    raw=base64.b64decode(blob["content"],validate=False)
    require(0<len(raw)<=8192 and hashlib.sha1(b"blob "+str(len(raw)).encode()+b"\0"+raw).hexdigest()==blob_sha)
    record=json.loads(raw)
    require(type(record) is dict and set(record)==RECORD_KEYS and record["schema"]==RECORD_SCHEMA and
            record["node_id"]=="cc-pi4" and record["producer"]==PRODUCER and
            record["read_only"] is True and record["broker_mutation_attempted"] is False)
    snap=record["snapshot"]
    require(type(snap) is dict and set(snap)==SNAPSHOT_KEYS and snap["node_id"]=="cc-pi4" and
            snap["schema"]=="commandcenter.pi.ibkr_account_readonly_snapshot.v1" and
            snap["read_only"] is True and snap["broker_mutation_attempted"] is False and
            snap["historical_fills_complete"] is False and snap["canonical_execution_writer_verified"] is False and
            snap["account_numbers_emitted"] is False and snap["selected_scope_authority"]=="symbol_only_diagnostic_not_strategy_ownership" and
            snap["observed_at"]==record["observed_at"])
    count_keys={"managed_account_count","position_count_all_managed","open_order_count_all_managed",
                "recent_execution_count_all_managed","expected_account_position_count",
                "expected_account_open_order_count","expected_account_recent_execution_count",
                "unattributed_record_count","foreign_account_record_count"}
    groups={"expected_account_symbol_position_counts","expected_account_symbol_open_order_counts"}
    require(snap["status"] in ("readback_complete","readback_complete_unbound","blocked") and
            (snap["reason"] is None or type(snap["reason"]) is str and re.fullmatch(r"[A-Z][A-Z0-9_]{2,79}",snap["reason"])) and
            (snap["expected_account_matched"] is None or type(snap["expected_account_matched"]) is bool) and
            all(snap[k] is None or type(snap[k]) is int and 0<=snap[k]<=1000000 for k in count_keys) and
            all(snap[k] is None or type(snap[k]) is dict and set(snap[k])=={"AMAT","APH","MNQ","OTHER"} and
                all(type(v) is int and 0<=v<=1000000 for v in snap[k].values()) for k in groups))
    observed=datetime.fromisoformat(record["observed_at"].replace("Z","+00:00"))
    require(observed.utcoffset() is not None)
    observed=observed.astimezone(timezone.utc)
    require(-60<=(datetime.now(timezone.utc)-observed).total_seconds()<=420)
    digest=hashlib.sha256(json.dumps(snap,sort_keys=True,separators=(",",":"),ensure_ascii=True).encode("ascii")).hexdigest()
    obs_id="piobs-"+observed.strftime("%Y%m%d%H%M%S")+"-"+digest[:16]
    require(record["snapshot_sha256"]==digest and record["observation_id"]==obs_id and row["path"]==obs_id+".json")
    path=ACCOUNT_PREFIX+"/"+row["path"]
    # Exact immutable first-add path, not mutable ref's current HEAD as a
    # fabricated result receipt. This is private Git custody, not a root signature.
    history=bridge.github(root+"/commits?"+urlencode({"sha":head,"path":path,"per_page":2}),token)
    require(type(history) is list and len(history)==1)
    first=history[0].get("sha")
    require(type(first) is str and HEX40.fullmatch(first))
    detail=bridge.github(root+"/commits/"+first,token)
    files=detail.get("files")
    require(detail.get("sha")==first and type(detail.get("parents")) is list and len(detail["parents"])==1 and
            (detail.get("commit") or {}).get("message")=="pi observation: "+obs_id and
            type(files) is list and len(files)==1 and files[0].get("filename")==path and
            files[0].get("status")=="added" and files[0].get("sha")==blob_sha)
    return {"schema":"mmibkr.pi_account_observation_envelope.v2","node_id":"cc-pi4",
            "producer_kind":PRODUCER,"observation_id":obs_id,"source_path":path,
            "result_commit_sha":first,"record":record},record["observed_at"]

def publish_account():
    envelope,observed=exact_account_envelope()
    run_id=os.environ["GITHUB_RUN_ID"]
    require(re.fullmatch(r"[0-9]{4,24}",run_id))
    payload=json.dumps(envelope,separators=(",",":"),ensure_ascii=True).encode("ascii")
    require(len(payload)<=8192)
    req=Request(BASE+"/v1/pi-account-observation",method="POST",data=payload,
                headers={"Authorization":"Bearer "+bridge.oidc(),"Content-Type":"application/json",
                         "Accept":"application/json","X-MMIBKR-Caller-Run-Id":run_id})
    with bridge.NO_REDIRECT.open(req,timeout=20) as response:
        require(response.status==201)
        result=json.load(response)
    require(result.get("schema")=="mmibkr.pi_operator_publish_receipt.v1" and
            result.get("ok") is True and result.get("observed_at")==observed and
            result.get("durable_readback_verified") is True and result.get("broker_mutation_authority") is False and
            result.get("live_execution_allowed") is False)

def main():
    if os.environ.get("MMIBKR_PI_BRIDGE_OWNER_ENABLED")!="true" or os.environ.get("OPERATOR_CONSOLE_URL")!=BASE:
        raise SystemExit("PI_RECURRING_PUBLISHER_OWNER_HELD")
    try:
        verify_origin(APPROVED_ORIGIN_COMMITMENT)
    except Exception:
        raise SystemExit("PI_RECURRING_PUBLISHER_ORIGIN_HELD") from None
    # No one stale/held role blocks the other fresh role. Never publish stale
    # observations or substitute synthetic data. Safe partial receipt only.
    account_admitted=os.environ.get(ACCOUNT_COUNT_ORIGIN_ADMISSION_VAR)=="true"
    flags={"bot":"HELD","account":"HELD" if account_admitted else "OWNER_HELD"}
    roles=[("bot",bridge.main)]
    if account_admitted:
        roles.append(("account",publish_account))
    for name,fn in roles:
        try:
            fn()
            flags[name]="DURABLE_READBACK_VERIFIED"
        except (Exception,SystemExit):
            pass
    print(json.dumps({"schema":"mmibkr.pi.recurring.owner_observation_receipt.v1",
                      "roles":flags,"finance_published":False,"broker_mutation_authority":False},
                     sort_keys=True))
    if "HELD" in flags.values():
        raise SystemExit("PI_RECURRING_PUBLISHER_PARTIAL_HELD")

if __name__=="__main__":
    main()
