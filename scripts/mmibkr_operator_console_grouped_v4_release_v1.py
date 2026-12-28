#!/usr/bin/env python3
"""Exact grouped V4 visual + read-only BOT/count publisher binding stage.
Role settings stay disabled until the verified candidate is active.

Reuse exact existing R2 stage/Access/deployment helpers. The immutable plan is
held until visual/source/asset review fills exact hashes and owner admission.
"""
import base64
import hashlib
import json
import os
import re
import sys
from datetime import datetime, timezone
from pathlib import Path
from scripts import mmibkr_operator_console_direct_stage_v1 as m
from scripts import mmibkr_operator_console_direct_promote_v1 as p
from scripts.mmibkr_operator_console_grouped_v4_release_guard_v1 import load_plan, canonical, PLAN

SHA64=re.compile(r"[0-9a-f]{64}")
SHA40=re.compile(r"[0-9a-f]{40}")
CURRENT_VERSION="9ffa315438a5583e8fdc26ba6a10ceaea849cb76611389f040037a3c2cd2618e"
CURRENT_DEPLOYMENT="3bcb37074110e77ad60eda97f33358ca36192e9deacd18824d519bf33b27f43b"
PUBLISHER_R="9cb00c97d30b3bde627eb90052e745003a69a578"
REVIEWED_PUBLISHER_INDEX_BLOB="2f849fe30abc2f0b319de44de1cad9b3032f80ce"
READER_R="032fefe4cb3a0e24ef7d6d43676cbe9384b20f20"
ORIGIN_COMMITMENT="7bbcb6e2b92a9479a463031734b24073587e9944bbcb589606cef1f237d06619"
CURRENT_ADDITIONS=[("MMIBKR_FULL_V4_ROUTES_ADMITTED","plain_text"),
                   ("PI_BOT_OPAQUE_SOURCE_BINDING_ID","secret_text"),
                   ("PI_OBSERVATION_PUBLISHER_APPROVED_SHA","secret_text")]
READER_ADDITIONS=[("MMIBKR_AGENT_LIVE_READ_ACTOR_ID","plain_text"),
                  ("MMIBKR_AGENT_LIVE_READ_ENABLED","plain_text"),
                  ("MMIBKR_AGENT_LIVE_READ_REUSABLE_SHA","plain_text")]
HUMAN_PATHS=("/","/bot-console","/index.html","/operator/forward-execution","/operator/promotion-review")

def require(ok,reason):
    m.require(ok,reason)

def admission(workspace):
    plan=load_plan(workspace/PLAN)
    require(plan["current_production_version_sha256"]==CURRENT_VERSION and
            plan["current_production_deployment_sha256"]==CURRENT_DEPLOYMENT and
            plan["publisher_reusable_sha"]==PUBLISHER_R and plan["reader_reusable_sha"]==READER_R and
            plan["publisher_origin_commitment_sha256"]==ORIGIN_COMMITMENT and plan["reader_actor_id"]=="152584286" and
            plan["reader_admission_approved"] is False and plan["visual_only"] is False and
            plan["publisher_binding_policy"]=="REPLACE_EXACT_REUSABLE_STATUS_COUNTS_ONLY" and
            plan["publisher_enable_authorized"] is True and plan["account_count_enable_authorized"] is True and
            plan["finance_enable_authorized"] is False,
            "GROUPED_PLAN_PIN_DRIFT")
    proof=json.loads((Path(os.environ["RUNNER_TEMP"])/"mmibkr-grouped-v4-admission.json").read_text())
    require(type(proof) is dict and set(proof)=={"schema","request_id","public_source_anchor","head","plan_sha256",
            "reader_admission_authorized","publisher_enable_authorized","account_count_enable_authorized","finance_enable_authorized",
            "run_id","run_attempt","admitted_at","private_review_selector_sha256"} and
            proof["schema"]=="mmibkr.operator_console.grouped_v4_release.admission.v1" and
            proof["public_source_anchor"]==os.environ["APPROVED_GROUPED_SOURCE_ANCHOR"] and
            proof["head"]==os.environ["GITHUB_SHA"] and proof["run_id"]==os.environ["GITHUB_RUN_ID"] and
            proof["run_attempt"]==os.environ["GITHUB_RUN_ATTEMPT"]=="1" and
            proof["plan_sha256"]==hashlib.sha256(canonical(plan)).hexdigest() and
            proof["reader_admission_authorized"] is plan["reader_admission_approved"] is False and
            proof["publisher_enable_authorized"] is plan["publisher_enable_authorized"] is True and
            proof["account_count_enable_authorized"] is plan["account_count_enable_authorized"] is True and
            proof["finance_enable_authorized"] is False and
            type(proof["private_review_selector_sha256"]) is str and SHA64.fullmatch(proof["private_review_selector_sha256"]) and
            proof["private_review_selector_sha256"]!="0"*64,
            "GROUPED_OWNER_ADMISSION_PROOF_HELD")
    at=datetime.fromisoformat(proof["admitted_at"])
    require(at.utcoffset() is not None and 0<=(datetime.now(timezone.utc)-at).total_seconds()<=1500,
            "GROUPED_ADMISSION_EXECUTION_WINDOW_HELD")
    return plan,proof

def exact_module_blobs(candidate,expected):
    rows=candidate.get("modules")
    require(type(rows) is list and len(rows)==len(expected),"GROUPED_MODULE_COUNT_HELD")
    observed={}
    for row in rows:
        require(type(row) is dict and row.get("name") in expected and row["name"] not in observed and
                row.get("content_type")=="application/javascript+module","GROUPED_MODULE_SHAPE_HELD")
        raw=base64.b64decode(row["content_base64"],validate=True)
        observed[row["name"]]=hashlib.sha1(b"blob "+str(len(raw)).encode()+b"\0"+raw).hexdigest()
    require(observed==expected,"GROUPED_MODULE_BYTES_HELD")

def catalog(token,active,candidate=None):
    rows=m.api("GET",m.LEGACY+"/versions?deployable=true",token).get("items")
    require(type(rows) is list and 1<=len(rows)<=100 and all(type(row) is dict and
            m.uid(row.get("id")) and type(row.get("number")) is int for row in rows),"GROUPED_VERSION_CATALOG_HELD")
    ids={row["id"] for row in rows}
    require(active in ids and (candidate is None or candidate in ids),"GROUPED_ROLLBACK_CATALOG_HELD")
    return rows

def preflight(token):
    active=m.active_deployment(token)
    rows=catalog(token,active)
    prior_latest=m.api("GET",m.MODERN+"/versions/latest",token).get("id")
    require(m.uid(prior_latest) and prior_latest in {row["id"] for row in rows},"GROUPED_CURRENT_LATEST_NOT_DEPLOYABLE_HELD")
    prior_rollback=[row["id"] for row in rows if m.digest(row["id"])=="18981ecec64dffa5d41bb0ee2926b6fac21c9a6fb359135842a49a884d851ace"]
    require(len(prior_rollback)==1,"GROUPED_PRIOR_ROLLBACK_HELD")
    preserved={active,prior_latest,prior_rollback[0]}
    require(len(rows)<100 or all(row["number"]>min(x["number"] for x in rows) for row in rows if row["id"] in preserved),"GROUPED_ROLLBACK_WINDOW_HELD")
    legacy=m.api("GET",m.LEGACY+"/versions/"+active,token)
    require(legacy.get("id")==active and type(legacy.get("resources")) is dict,"GROUPED_ACTIVE_METADATA_HELD")
    res=legacy["resources"]
    found,shape=m.binding_shape(res.get("bindings"))
    base_shape=[x for x in shape if x[0] not in {n for n,_ in CURRENT_ADDITIONS}]
    require(len(shape)==9 and sorted(x for x in shape if x[0] in {n for n,_ in CURRENT_ADDITIONS})==CURRENT_ADDITIONS and
            m.digest(base_shape)==m.BINDINGS and m.namespace_hash(found)==m.NAMESPACES and
            m.digest(res.get("script_runtime"))==m.RUNTIME,"GROUPED_ACTIVE_BINDINGS_OR_RUNTIME_DRIFT")
    modern=m.api("GET",m.MODERN+"/versions/"+active+"?include=modules",token)
    f,modern_shape=m.binding_shape(modern.get("bindings"))
    require(modern.get("id")==active and modern_shape==shape and m.namespace_hash(f)==m.NAMESPACES and
            f["MMIBKR_FULL_V4_ROUTES_ADMITTED"].get("text")=="1","GROUPED_ACTIVE_MODERN_DRIFT")
    exact_module_blobs(modern,m.MODULE_BLOBS)
    config,assets=m.version_config(modern)
    access_host,access_identity=p.exact_access()
    require(all(p.canonical_denial(access_host,path) for path in HUMAN_PATHS),"GROUPED_ACTIVE_CANONICAL_ACCESS_HELD")
    return active,shape,config,assets,access_host,access_identity,prior_latest,preserved

def source_pin(plan):
    pin=os.environ.get("CANONICAL_PRIVATE_SOURCE_SHA","")
    require(SHA40.fullmatch(pin) and m.digest(pin)==plan["private_source_pin_sha256"] and
            os.environ.get("MMIBKR_OPERATOR_CONSOLE_OWNER_PIN_MATCH","").lower()=="true" and
            os.environ.get("MMIBKR_OPERATOR_CONSOLE_RELEASE_PIN_MATCH","").lower()=="true" and
            os.environ.get("CC_BRIDGE_OWNER_ENABLED","").lower()!="true" and
            os.environ.get("CC_ACCOUNT_COUNT_OWNER_ENABLED","").lower()!="true" and
            os.environ.get("CC_PRIVATE_WEB_RELEASE_REQUESTED")!="1" and
            not os.environ.get("CC_PRIVATE_WEB_OPAQUE_CAPSULE_ID"),"GROUPED_SOURCE_OWNER_PINS_HELD")
    return pin

def prebuild_pins():
    workspace=Path(os.environ["GITHUB_WORKSPACE"])/"trusted-v4-release"
    plan,_=admission(workspace)
    pin=source_pin(plan)
    print("::add-mask::"+pin)
    with Path(os.environ["GITHUB_ENV"]).open("a",encoding="utf-8") as out:
        out.write("REQUEST_SOURCE_SHA="+pin+"\n")
    print("GROUPED_V4_EXACT_SOURCE_OWNER_PINS=PASS")

def source_materialization(plan,proof):
    pin=source_pin(plan)
    tmp=Path(os.environ["RUNNER_TEMP"])/"mmibkr-operator-console-source"
    node=json.loads((tmp/"materialization.json").read_text())
    root=tmp/"extracted"/"mm-ibkr"; ui=root/"ui-react"
    expected={"selector_sha256":proof["private_review_selector_sha256"],
       "source_pin_sha256":plan["private_source_pin_sha256"],
       "asset_manifest_sha256":plan["private_asset_manifest_sha256"],
       "asset_count":plan["private_asset_count"],"asset_bytes":plan["private_asset_bytes"]}
    require(node.get("schema")=="mmibkr.attested_source_materialization.v3" and node.get("ok") is True and
            node.get("source_sha")==pin and node.get("source_ref")==pin and
            node.get("source_transport")==plan["source_transport"]=="fleet_authority_oidc_private_archive_stream" and
            node.get("private_source_attestation_verified") is True and node.get("caller_run_id")==os.environ["GITHUB_RUN_ID"] and
            node.get("runtime_private_repository_token_used") is False and node.get("broker_credentials_used") is False and
            node.get("fleet_private_source_credential_exposed") is False and node.get("public_plaintext_emitted") is False and
            node.get("live_execution_allowed") is False and node.get("v4_review_selector")==expected and
            SHA64.fullmatch(str(node.get("source_archive_sha256",""))) and
            type(node.get("source_archive_bytes")) is int and 0<node["source_archive_bytes"]<=150*1024**2 and
            Path(node["source_root"])==root and not any(path.is_symlink() for path in (tmp,tmp/"extracted",root,ui)),
            "GROUPED_EXACT_PRIVATE_SOURCE_STREAM_HELD")
    manifest,files,total=m.asset_manifest(ui/"dist")
    require(m.digest(manifest)==plan["private_asset_manifest_sha256"] and
            len(manifest)==plan["private_asset_count"] and total==plan["private_asset_bytes"],
            "GROUPED_REVIEWED_ASSET_MANIFEST_DRIFT")
    return manifest,files,total

def main():
    r={"schema":"mmibkr.operator_console.grouped_v4_release.receipt.v1","status":"HELD",
       "predecessor_version_sha256":CURRENT_VERSION,"predecessor_deployment_sha256":CURRENT_DEPLOYMENT,
       "asset_session_attempted":False,"asset_upload_completed":False,"version_create_attempted":False,
       "production_deployment_attempted":False,"access_mutation_attempted":False,"publisher_enable_attempted":False,
       "account_count_enable_attempted":False,"finance_enable_attempted":False,"actual_ui_served_verified":False,
       "publisher_binding_update_attempted":False,"publisher_activation_pending":True,"reader_admission_approved":False}
    active=vid=token=did=None
    r["signed_bot_consumer_verification"]="HELD"
    try:
        workspace=Path(os.environ["GITHUB_WORKSPACE"])/"trusted-v4-release"
        plan,proof=admission(workspace)
        verify_path=Path(os.environ["RUNNER_TEMP"])/"mmibkr-grouped-v4-signed-bot-verification.json"
        try:
            check=json.loads(verify_path.read_text())
            if (type(check) is dict and set(check)=={"schema","run_id","run_attempt","status","producer_enable_attempted","provider_post_attempted"} and
                    check["schema"]=="mmibkr.operator_console.grouped_signed_bot_verification.v1" and
                    check["run_id"]==os.environ["GITHUB_RUN_ID"] and check["run_attempt"]=="1" and
                    check["status"] in ("VERIFIED","HELD") and check["producer_enable_attempted"] is False and
                    check["provider_post_attempted"] is False):
                r["signed_bot_consumer_verification"]=check["status"]
        except Exception:
            pass
        require(r["signed_bot_consumer_verification"]=="VERIFIED","GROUPED_EXISTING_ROOT_SIGNATURE_VERIFICATION_HELD")
        token=os.environ.get("CC_CF_R2_TOKEN","")
        require(os.environ.get("CC_CF_ORIGINAL_ACCOUNT")==m.ACCOUNT and bool(token) and
                not os.environ.get("CLOUDFLARE_API_TOKEN") and not os.environ.get("CC_CF_LEGACY_TOKEN"),
                "GROUPED_SCOPED_R2_BOUNDARY_HELD")
        manifest,files,total=source_materialization(plan,proof)
        # Exact prior production identity, access and module bytes before any
        # Cloudflare stage mutation. Existing prior production is rollback.
        m.ACTIVE=CURRENT_VERSION; m.DEPLOYMENT=CURRENT_DEPLOYMENT
        active,shape,config,assets,access_host,access_identity,prior_latest,preserved=preflight(token)
        old_modules=dict(m.MODULE_BLOBS)
        expected_modules={**old_modules,"index.js":REVIEWED_PUBLISHER_INDEX_BLOB}
        require(plan["public_module_blobs"]==expected_modules,"GROUPED_EXACT_PUBLISHER_MODULE_DRIFT")
        # Active predecessor was verified against old modules before moving the
        # exact expected map to the reviewed publisher-only successor.
        m.MODULE_BLOBS=expected_modules
        modules=m.modules(workspace/"cloudflare/operator-console/src")
        r.update(status="EXACT_OWNER_PRIVATE_STREAM_ASSET_PREDECESSOR_VERIFIED",
                 private_source_stream_attestation_verified=True,private_asset_manifest_sha256=m.digest(manifest),
                 private_asset_count=len(manifest),private_asset_bytes=total,existing_access_verified=True,
                 reader_admission_approved=False,publisher_binding_replacement_authorized=True,
                 publisher_reusable_sha=PUBLISHER_R,visual_only=False,finance_enable_authorized=False)
        r["asset_session_attempted"]=True
        completion=m.upload_assets(token,manifest,files)
        r["asset_upload_completed"]=True
        require(m.active_deployment(token)==active and m.api("GET",m.MODERN+"/versions/latest",token).get("id")==prior_latest and
                preserved<={row["id"] for row in catalog(token,active)},"GROUPED_PRECREATE_DRIFT_HELD")
        # Replace only the reviewed publisher pin and assets. Trust/opaque/DO
        # bindings stay inherited; no reader, finance or trading role added.
        bindings=[{"name":name,"type":"inherit","version_id":active} for name,_ in shape
                  if name not in ("ASSETS","PI_OBSERVATION_PUBLISHER_APPROVED_SHA")]
        bindings += [{"name":"ASSETS","type":"assets"},
                     {"name":"PI_OBSERVATION_PUBLISHER_APPROVED_SHA","type":"secret_text","text":PUBLISHER_R}]
        payload={**config,"main_module":"index.js","modules":modules,"bindings":bindings,
                 "assets":{"jwt":completion,"config":assets}}
        r["version_create_attempted"]=True
        r["publisher_binding_update_attempted"]=True
        created=m.api("POST",m.MODERN+"/versions?deploy=false",token,m.canonical(payload),status=(200,201))
        vid=created.get("id"); require(m.uid(vid) and vid!=active,"GROUPED_NEW_VERSION_ID_HELD")
        r.update(status="VERSION_CREATED_READBACK_PENDING",candidate_version_sha256=m.digest(vid))
        reconciliation=created.get("exports_reconciliation",{})
        require(type(reconciliation) is dict and not any(reconciliation.get(k) for k in
            ("created","deleted","renamed","transferred","transfer_pending","updated")),"GROUPED_DO_RECONCILIATION_CHANGED")
        require(m.active_deployment(token)==active,"GROUPED_TRAFFIC_CHANGED_HELD")
        candidate=m.api("GET",m.MODERN+"/versions/"+vid+"?include=modules",token)
        found,cshape=m.binding_shape(candidate.get("bindings"))
        require(candidate.get("id")==vid and cshape==shape and
                m.namespace_hash(found)==m.NAMESPACES and found["MMIBKR_FULL_V4_ROUTES_ADMITTED"].get("text")=="1" and
                m.version_config(candidate)==(config,assets),"GROUPED_CANDIDATE_METADATA_DRIFT")
        exact_module_blobs(candidate,m.MODULE_BLOBS)
        # Provider-documented DO version-URL limitation was verified for the
        # current exact Worker. An unexpected routable preview remains held.
        require(candidate.get("urls") in (None,[]) and all(candidate["exports"][c]["type"]=="durable-object"
                for c in m.DO_CLASSES.values()),"GROUPED_VERSION_URL_LIMITATION_DRIFT")
        require(preserved<={row["id"] for row in catalog(token,active,vid)},"GROUPED_PRESERVED_VERSIONS_HELD")
        require(m.api("GET",m.MODERN+"/versions/latest",token).get("id")==vid and
                p.exact_access()==(access_host,access_identity) and m.active_deployment(token)==active,
                "GROUPED_PREPROMOTION_DRIFT_HELD")
        # Explicit production authorization came from the same fixed owner
        # marker. Do not request another intermediate signature/dispatch.
        admission(workspace)
        r.update(status="STAGED_METADATA_VERIFIED_CONDITIONAL_PROMOTION_ADMITTED",candidate_metadata_verified=True,
                 publisher_binding_shape_verified=True,publisher_binding_secret_readback_claimed=False)
        r["production_deployment_attempted"]=True
        did=p.deployment_post(token,vid)
        r["created_deployment_sha256"]=m.digest(did)
        state,observed=p.current_traffic(token,active,vid)
        require(state=="CANDIDATE_100" and observed==did,"GROUPED_DEPLOYMENT_READBACK_HELD")
        r["status"]="CANDIDATE_100_ACCESS_READBACK_PENDING"
        require(p.exact_access()==(access_host,access_identity),"GROUPED_POST_ACCESS_DRIFT")
        require(all(p.canonical_denial(access_host,path) for path in HUMAN_PATHS),"GROUPED_POST_CANONICAL_DENIAL_HELD")
        require(preserved<={row["id"] for row in catalog(token,active,vid)},"GROUPED_FINAL_PRESERVED_VERSIONS_HELD")
        state,observed=p.current_traffic(token,active,vid)
        require(state=="CANDIDATE_100" and observed==did,"GROUPED_FINAL_TRAFFIC_DRIFT_HELD")
        r.update(status="CANDIDATE_100_CANONICAL_DENIAL_VERIFIED_UI_PENDING",
                 predecessor_rollback_retained=True,canonical_access_denial_verified=True,existing_access_verified_after=True,
                 approved_publisher_activation_after_readback_only=True,approved_account_count_activation_after_readback_only=True)
    except m.Held as exc:
        r["reason"]=str(exc)
    except Exception:
        r["reason"]="GROUPED_RELEASE_INDETERMINATE_OR_UNCLASSIFIED"
    finally:
        if r["production_deployment_attempted"] and active and vid:
            # Read back ambiguity once, never retry or automatically rollback.
            try:
                state,observed=p.current_traffic(token,active,vid)
                r["final_observed_traffic"]=state;r["final_observed_deployment_sha256"]=m.digest(observed)
                if r["status"]=="CANDIDATE_100_CANONICAL_DENIAL_VERIFIED_UI_PENDING" and (state!="CANDIDATE_100" or observed!=did):
                    r.update(status="HELD",reason="GROUPED_FINAL_TRAFFIC_DRIFT_HELD")
            except Exception:
                r["final_observed_traffic"]="UNVERIFIED"
                if r["status"]=="CANDIDATE_100_CANONICAL_DENIAL_VERIFIED_UI_PENDING":r.update(status="HELD",reason="GROUPED_FINAL_TRAFFIC_UNVERIFIED")
    out=Path(os.environ["RUNNER_TEMP"])/"mmibkr-operator-console-grouped-v4-release.json"
    out.write_text(json.dumps(r,sort_keys=True)+"\n")
    print(json.dumps(r,sort_keys=True))
    if r["status"]!="CANDIDATE_100_CANONICAL_DENIAL_VERIFIED_UI_PENDING":
        raise SystemExit("GROUPED_V4_RELEASE_HELD")

if __name__=="__main__":
    if sys.argv[1:]==["--prebuild"]:
        try: prebuild_pins()
        except Exception: raise SystemExit("GROUPED_V4_PREBUILD_PINS_HELD") from None
    elif not sys.argv[1:]: main()
    else: raise SystemExit("GROUPED_V4_SCOPE_HELD")
