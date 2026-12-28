#!/usr/bin/env python3
"""Promote only the already-staged, owner-reviewed V4 version. No build or Access writes."""
import base64
import hashlib
import json
import os
import re
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
from urllib.request import Request, build_opener
from scripts import mmibkr_operator_console_direct_stage_v1 as m
from scripts.mmibkr_pi_operator_live_bindings_readonly import (
    API, ORIGINAL_ACCOUNT, OPERATOR_HOST, UUID, NoRedirect,
    access_pages, app_uris, summarize_bindings,
)

CANDIDATE="9ffa315438a5583e8fdc26ba6a10ceaea849cb76611389f040037a3c2cd2618e"
SOURCE="9e3c1faff0384a5df5cca410be19183092f17ae9"
PRIVATE_SOURCE_HASH="fe2d41033e97b5985383cf15129c2e20710d3ebf7ff743a13d58b09cd5aaabe3"
ASSET_MANIFEST="09c1ca876d522e951b658b5ceda74d997bcba072e22a1e0f81f6573cdd51b6ec"

def exact_access():
    # Existing R2 GET-only preflight from run 52234497221, same seven
    # app/policy checks, no Access mutation or private value emission.
    account = os.environ.get("CC_CF_ORIGINAL_ACCOUNT", "").strip()
    token = os.environ.get("CC_CF_R2_TOKEN", "").strip()
    emails = {s.strip().lower() for s in
              os.environ.get("CC_CF_EXPECTED_OPERATOR_EMAILS", "").split(",")
              if s.strip()}
    allowlist_valid = bool(emails) and all(
        len(s)<=254 and re.fullmatch(r"[^\s@]+@[^\s@]+\.[^\s@]+", s) for s in emails)
    if (account != ORIGINAL_ACCOUNT or not token
            or os.environ.get("CC_CF_LEGACY_TOKEN")
            or os.environ.get("CLOUDFLARE_API_TOKEN")):
        raise m.Held("R2_CONSOLE_PREFLIGHT_HELD_ACCOUNT_OR_CREDENTIAL_BOUNDARY")

    fixed_paths = {
        "/workers/scripts/mmibkr-operator-console/subdomain",
        "/workers/scripts/mmibkr-operator-console/settings",
        "/access/organizations",
    }
    def fixed_get(path):
        if path not in fixed_paths:
            raise ValueError("GET_PATH_NOT_ADMITTED")
        req = Request(API + "/accounts/" + account + path, method="GET",
                      headers={"Authorization": "Bearer " + token,
                               "Accept": "application/json",
                               "User-Agent": "ccpi-v4-console-r2-readonly"})
        try:
            with build_opener(NoRedirect()).open(req, timeout=10) as response:
                code, raw = response.status, response.read(1000001)
        except HTTPError as exc:
            return exc.code, {}
        except (URLError, OSError, TimeoutError):
            return "UNAVAILABLE", {}
        if len(raw)>1000000:
            return "RESPONSE_LIMIT", {}
        try:
            doc=json.loads(raw)
        except (ValueError, UnicodeError):
            return code, {}
        return code, doc if type(doc) is dict else {}

    # The exact scoped Worker endpoint accepts Individual Workers Editor.
    # https://developers.cloudflare.com/api/workers/legacy/scripts/subdomain/methods/get/
    # It returns enable/preview flags, not a hostname. Keep the existing trusted
    # host pin and verify it again in the exact Access app/path checks below.
    sub_http, sub = fixed_get("/workers/scripts/mmibkr-operator-console/subdomain")
    settings_http, settings = fixed_get("/workers/scripts/mmibkr-operator-console/settings")
    org_http, org = fixed_get("/access/organizations")
    org_row = org.get("result")
    if isinstance(org_row, list):
        org_row = org_row[0] if len(org_row)==1 else None
    domain = org_row.get("auth_domain") if isinstance(org_row, dict) else None
    valid_domain = isinstance(domain, str) and bool(
        re.fullmatch(r"(?:https://)?[A-Za-z0-9-]+\.cloudflareaccess\.com/?", domain))
    sub_row = sub.get("result")
    if type(sub_row) is not dict:
        sub_row = {}
    workers_dev_enabled = sub_row.get("enabled")
    previews_enabled = sub_row.get("previews_enabled")
    host_pin_matches = OPERATOR_HOST == "mmibkr-operator-console.slenderiq.workers.dev"
    worker_ready = bool(sub_http==200 and sub.get("success") is True
                        and workers_dev_enabled is True
                        and type(previews_enabled) is bool and host_pin_matches
                        and settings_http==200 and settings.get("success") is True
                        and summarize_bindings(settings)["settings_valid"] is True)
    # Existing deploy reconciles exactly these seven applications.
    expected = {
        "human": ("MM-IBKR Operator Console", OPERATOR_HOST, "human"),
        "snapshot_publisher": ("MM-IBKR Operator Snapshot Publisher", OPERATOR_HOST+"/v1/operator-snapshot", "publisher"),
        "account_publisher": ("MM-IBKR Pi Account Observation Publisher", OPERATOR_HOST+"/v1/pi-account-observation", "publisher"),
        "bot_publisher": ("MM-IBKR Pi Bot Live Status Publisher", OPERATOR_HOST+"/v1/pi-bot-live-status", "publisher"),
        "promotion_publisher": ("MM-IBKR Promotion Candidate Publisher", OPERATOR_HOST+"/v1/promotion-candidates", "publisher"),
        "snapshot_reader": ("MM-IBKR Operator Snapshot Reader", OPERATOR_HOST+"/v1/operator-snapshot-read", "reader"),
        "promotion_reader": ("MM-IBKR Promotion Review Reader", OPERATOR_HOST+"/v1/promotion-review-read", "reader"),
    }
    policy_names = {"human":"MM-IBKR approved operators",
                    "publisher":"MM-IBKR operator snapshot OIDC ingress",
                    "reader":"MM-IBKR operator snapshot read OIDC ingress"}
    def policy_matches(rows, kind):
        if len(rows)!=1:
            return False
        p=rows[0]
        if (p.get("name")!=policy_names[kind]
                or p.get("require") not in (None, [])
                or p.get("exclude") not in (None, [])):
            return False
        inc=p.get("include")
        if kind!="human":
            return p.get("decision")=="bypass" and inc==[{"everyone": {}}]
        if p.get("decision")!="allow" or not allowlist_valid or type(inc) is not list:
            return False
        found=set()
        for rule in inc:
            if type(rule) is not dict or set(rule)!={"email"} or type(rule["email"]) is not dict:
                return False
            addr=rule["email"].get("email")
            if type(addr) is not str:
                return False
            found.add(addr.strip().lower())
        return found==emails and len(inc)==len(found)

    apps_http, apps, complete = access_pages(account, token, "/access/apps")
    checks={}
    identities=[]
    unknown_scope=any(app_uris(a)[1] for a in apps) if complete else False
    for label,(name,path,kind) in expected.items():
        row={"exact_count":None,"exact_application":False,
             "policies_http":"UNVERIFIED","exact_policy":False}
        if complete:
            matches=[a for a in apps if path in app_uris(a)[0] or a.get("name")==name]
            row["exact_count"]=len(matches)
            if len(matches)==1:
                app=matches[0]
                uris,unknown=app_uris(app)
                aid=app.get("id")
                row["exact_application"]=bool(
                    not unknown and uris=={path} and app.get("name")==name
                    and app.get("type")=="self_hosted" and app.get("session_duration")=="24h"
                    and app.get("app_launcher_visible") is False
                    and isinstance(aid,str) and UUID.fullmatch(aid))
                if kind=="human":
                    row["audience_present"]=bool(isinstance(app.get("aud"),str) and
                                                  re.fullmatch(r"[0-9a-f]{64}",app["aud"]))
                if row["exact_application"]:
                    http,policies,done=access_pages(account,token,"/access/apps/"+aid+"/policies")
                    row["policies_http"]=http
                    row["exact_policy"]=bool(done and policy_matches(policies,kind))
                    if row["exact_policy"]:
                        identities.append((label,aid,app.get("aud"),policies[0].get("id")))
        checks[label]=row
    access_exact=bool(org_http==200 and org.get("success") is True and valid_domain
                      and allowlist_valid and complete and not unknown_scope
                      and all(x["exact_application"] and x["exact_policy"] for x in checks.values())
                      and checks["human"].get("audience_present") is True)

    m.require(worker_ready and access_exact,"EXISTING_ACCESS_SCOPE_DRIFT")
    return (urlsplit(domain if domain.startswith("https://") else "https://"+domain).hostname,
            m.digest(sorted(identities)))


def exact_candidate(token,active):
    versions=m.api("GET",m.LEGACY+"/versions?deployable=true",token).get("items")
    m.require(type(versions) is list and 1<=len(versions)<=100 and all(type(r) is dict and
              m.uid(r.get("id")) and type(r.get("number")) is int for r in versions),"VERSION_LIST_HELD")
    matches=[r for r in versions if m.digest(r["id"])==CANDIDATE]
    prior=[r for r in versions if r["id"]==active]
    m.require(len(matches)==len(prior)==1 and matches[0]["number"]>prior[0]["number"],
              "EXACT_CANDIDATE_OR_ROLLBACK_UNAVAILABLE")
    vid=matches[0]["id"]
    m.require(m.api("GET",m.MODERN+"/versions/latest",token).get("id")==vid,"NEWER_VERSION_DRIFT")
    before=m.api("GET",m.LEGACY+"/versions/"+active,token)
    m.require(before.get("id")==active and type(before.get("resources")) is dict,"ACTIVE_METADATA_HELD")
    res=before["resources"]; f,shape=m.binding_shape(res.get("bindings"))
    m.require(len(f)==6 and m.digest(shape)==m.BINDINGS and m.namespace_hash(f)==m.NAMESPACES and
              m.digest(res.get("script_runtime"))==m.RUNTIME,"ACTIVE_METADATA_DRIFT")
    modern=m.api("GET",m.MODERN+"/versions/"+active,token)
    mf,mshape=m.binding_shape(modern.get("bindings"))
    m.require(modern.get("id")==active and mshape==shape and m.namespace_hash(mf)==m.NAMESPACES,
              "ACTIVE_MODERN_METADATA_DRIFT")
    candidate=m.api("GET",m.MODERN+"/versions/"+vid+"?include=modules",token)
    cf,cshape=m.binding_shape(candidate.get("bindings"))
    wanted=sorted(shape+[("PI_OBSERVATION_PUBLISHER_APPROVED_SHA","secret_text"),
                         ("PI_BOT_OPAQUE_SOURCE_BINDING_ID","secret_text"),
                         ("MMIBKR_FULL_V4_ROUTES_ADMITTED","plain_text")])
    m.require(candidate.get("id")==vid and cshape==wanted and m.namespace_hash(cf)==m.NAMESPACES and
              cf["MMIBKR_FULL_V4_ROUTES_ADMITTED"].get("text")=="1" and
              m.version_config(candidate)==m.version_config(modern),"CANDIDATE_METADATA_DRIFT")
    # Provider docs: version URLs do not exist for a Worker implementing DOs.
    # Actual provider run 52266496093 returned no URLs; two subsequent direct
    # anonymous path checks returned 404. Never create another stage or preview.
    m.require(candidate.get("urls") in (None,[]) and all(
        candidate["exports"][cls]["type"]=="durable-object" for cls in m.DO_CLASSES.values()),
        "VERSION_URL_LIMITATION_IDENTITY_HELD")
    files=m.modules(Path(os.environ["GITHUB_WORKSPACE"])/"cloudflare/operator-console/src")
    expected={row["name"]:hashlib.sha256(base64.b64decode(row["content_base64"])).hexdigest() for row in files}
    observed={}
    for row in candidate.get("modules",[]):
        m.require(type(row) is dict and row.get("name") in expected and row["name"] not in observed and
                  row.get("content_type")=="application/javascript+module","CANDIDATE_MODULE_SHAPE_HELD")
        observed[row["name"]]=hashlib.sha256(base64.b64decode(row["content_base64"],validate=True)).hexdigest()
    m.require(observed==expected,"CANDIDATE_MODULE_BYTES_HELD")
    return vid


def deployment_post(token,vid):
    # The only write is the provider's exact documented deployment endpoint.
    # No force, no retry, no asset/version/Access/secret/migration action.
    req=Request(m.ROOT+m.LEGACY+"/deployments",method="POST",
        data=m.canonical({"strategy":"percentage","versions":[{"version_id":vid,"percentage":100}]}),
        headers={"Authorization":"Bearer "+token,"Content-Type":"application/json",
                 "Accept":"application/json","User-Agent":"mmibkr-console-reviewed-existing-promotion-v1"})
    try:
        with build_opener(m.NoRedirect()).open(req,timeout=45) as response:
            code,raw=response.status,response.read(m.MAX_REPLY+1)
        m.require(code in (200,201) and len(raw)<=m.MAX_REPLY,"DEPLOYMENT_RESPONSE_HELD")
        doc=json.loads(raw)
        m.require(type(doc) is dict and doc.get("success") is True and type(doc.get("result")) is dict,
                  "DEPLOYMENT_RESULT_HELD")
        did=doc["result"].get("id")
        m.require(m.uid(did),"DEPLOYMENT_ID_HELD")
        return did
    except HTTPError as exc:
        raise m.Held("DEPLOYMENT_POST_HTTP_"+str(exc.code)) from None
    except (URLError,OSError,TimeoutError,ValueError,UnicodeError):
        raise m.Held("DEPLOYMENT_POST_INDETERMINATE") from None


def current_traffic(token,active,vid):
    rows=m.api("GET",m.LEGACY+"/deployments?per_page=1",token).get("deployments")
    m.require(type(rows) is list and len(rows)==1 and type(rows[0]) is dict,"DEPLOYMENT_READBACK_HELD")
    item=rows[0]; v=item.get("versions")
    m.require(m.uid(item.get("id")) and item.get("strategy")=="percentage" and type(v) is list and
              len(v)==1 and type(v[0]) is dict and v[0].get("percentage")==100,"TRAFFIC_SHAPE_HELD")
    if v[0].get("version_id")==vid:
        return "CANDIDATE_100",item["id"]
    if v[0].get("version_id")==active and m.digest(item["id"])==m.DEPLOYMENT:
        return "PREDECESSOR_100",item["id"]
    return "UNEXPECTED_TRAFFIC",item["id"]


def canonical_denial(access_host,path):
    req=Request("https://"+m.HOST+path,method="GET",
        headers={"User-Agent":"MMIBKR-Operator-Console-Promotion-Denial-Readback/1.0","Accept":"application/json"})
    try:
        with build_opener(m.NoRedirect()).open(req,timeout=10) as response:
            return False
    except HTTPError as exc:
        if exc.code in (302,303,307):
            try:
                u=urlsplit(exc.headers.get("Location",""))
                return u.scheme=="https" and u.hostname==access_host and u.path.startswith("/cdn-cgi/access/login")
            except ValueError:
                return False
        # Exact Access denial is required for HTML/static/browser routes.
        return False
    except (URLError,OSError,TimeoutError):
        return False


def main():
    r={"schema":"mmibkr.operator_console.existing_candidate_promotion.v1","status":"HELD",
       "candidate_version_sha256":CANDIDATE,"predecessor_version_sha256":m.ACTIVE,
       "predecessor_deployment_sha256":m.DEPLOYMENT,"prior_stage_run":52264324082,
       "prior_candidate_metadata_run":52266496093,"prior_preview_runs":[52269303827,52270027012],
       "prior_asset_manifest_sha256":ASSET_MANIFEST,"actual_ui_served_verified":False,
       "production_deployment_attempted":False,"version_create_attempted":False,
       "asset_upload_attempted":False,"access_mutation_attempted":False,
       "publisher_enable_attempted":False,"finance_enable_attempted":False}
    active=vid=token=None
    try:
        inputs=json.loads(Path(os.environ["GITHUB_EVENT_PATH"]).read_text()).get("inputs",{})
        pin=os.environ.get("CANONICAL_PRIVATE_SOURCE_SHA","")
        token=os.environ.get("CC_CF_R2_TOKEN","")
        m.require(os.environ.get("GITHUB_EVENT_NAME")=="workflow_dispatch" and
                  os.environ.get("GITHUB_REF")=="refs/heads/main" and
                  inputs.get("scope")=="promote_v4_existing_candidate" and
                  inputs.get("release_ack") in (True,"true") and
                  inputs.get("candidate_sha256")==CANDIDATE and
                  (inputs.get("source_sha") or pin)==pin and re.fullmatch(r"[0-9a-f]{40}",pin) and
                  m.digest(pin)==PRIVATE_SOURCE_HASH and
                  os.environ.get("MMIBKR_OPERATOR_CONSOLE_OWNER_PIN_MATCH","").lower()=="true" and
                  os.environ.get("MMIBKR_OPERATOR_CONSOLE_RELEASE_PIN_MATCH","").lower()=="true" and
                  os.environ.get("MMIBKR_PI_BOT_PUBLISHER_APPROVED_SHA")==SOURCE and
                  os.environ.get("CC_BRIDGE_OWNER_ENABLED","").lower()!="true" and
                  os.environ.get("CC_PRIVATE_WEB_RELEASE_REQUESTED")!="1" and
                  not os.environ.get("CC_PRIVATE_WEB_OPAQUE_CAPSULE_ID") and
                  os.environ.get("CC_CF_ORIGINAL_ACCOUNT")==m.ACCOUNT and bool(token) and
                  not os.environ.get("CLOUDFLARE_API_TOKEN") and not os.environ.get("CC_CF_LEGACY_TOKEN"),
                  "EXACT_OWNER_PROMOTION_SCOPE_HELD")
        access_host,access_identity=exact_access()
        active=m.active_deployment(token)
        vid=exact_candidate(token,active)
        r.update(existing_access_verified=True,candidate_metadata_verified=True,
                 predecessor_rollback_available=True,provider_do_version_url_limitation=True)
        for path in ("/","/bot-console","/index.html","/operator/forward-execution","/operator/promotion-review"):
            m.require(canonical_denial(access_host,path),"CANONICAL_ACCESS_BASELINE_HELD")
        # No atomic provider CAS option exists. Re-read exact active and latest
        # immediately before the one write; workflow concurrency excludes itself.
        m.require(m.active_deployment(token)==active and
                  m.api("GET",m.MODERN+"/versions/latest",token).get("id")==vid,"PREDEPLOY_DRIFT_HELD")
        r["production_deployment_attempted"]=True
        did=deployment_post(token,vid)
        r["created_deployment_sha256"]=m.digest(did)
        state,observed=current_traffic(token,active,vid)
        r["observed_traffic"]=state
        m.require(state=="CANDIDATE_100" and observed==did,"EXACT_DEPLOYMENT_READBACK_HELD")
        r["status"]="CANDIDATE_100_READBACK_PENDING_ACCESS"
        r["existing_access_verified_after"]=exact_access()==(access_host,access_identity)
        m.require(r["existing_access_verified_after"],"POSTDEPLOY_ACCESS_DRIFT")
        r["canonical_access_denial_verified"]=all(canonical_denial(access_host,path)
            for path in ("/","/bot-console","/index.html","/operator/forward-execution","/operator/promotion-review"))
        m.require(r["canonical_access_denial_verified"],"POSTDEPLOY_ACCESS_DENIAL_HELD")
        state,observed=current_traffic(token,active,vid)
        m.require(state=="CANDIDATE_100" and observed==did,"FINAL_DEPLOYMENT_DRIFT_HELD")
        rows=m.api("GET",m.LEGACY+"/versions?deployable=true",token).get("items")
        m.require(type(rows) is list and any(type(row) is dict and row.get("id")==active for row in rows),
                  "POSTDEPLOY_ROLLBACK_UNAVAILABLE")
        r["predecessor_rollback_retained"]=True
        r["status"]="CANDIDATE_100_CANONICAL_DENIAL_VERIFIED_UI_PENDING"
    except m.Held as exc:
        r["reason"]=str(exc)
    except Exception:
        r["reason"]="PROMOTION_INDETERMINATE_OR_UNCLASSIFIED"
    finally:
        if r["production_deployment_attempted"] and active and vid:
            # Reconcile uncertain POST once, no retry or force. Never auto-rollback
            # without exact fresh provider review. Retain immutable predecessor.
            try:
                state,observed=current_traffic(token,active,vid)
                r["final_observed_traffic"]=state
                r["final_observed_deployment_sha256"]=m.digest(observed)
                if r["status"]=="CANDIDATE_100_CANONICAL_DENIAL_VERIFIED_UI_PENDING" and (state!="CANDIDATE_100" or observed!=did):
                    r.update(status="HELD",reason="FINAL_TRAFFIC_DRIFT_HELD")
            except Exception:
                r["final_observed_traffic"]="UNVERIFIED"
                if r["status"]=="CANDIDATE_100_CANONICAL_DENIAL_VERIFIED_UI_PENDING":
                    r.update(status="HELD",reason="FINAL_TRAFFIC_UNVERIFIED")
    out=Path(os.environ["RUNNER_TEMP"])/"mmibkr-operator-console-existing-promotion.json"
    out.write_text(json.dumps(r,sort_keys=True)+"\n",encoding="utf-8")
    print(json.dumps(r,sort_keys=True))
    if r["status"]!="CANDIDATE_100_CANONICAL_DENIAL_VERIFIED_UI_PENDING":
        raise SystemExit("EXISTING_CANDIDATE_PROMOTION_HELD")

if __name__=="__main__":
    main()
