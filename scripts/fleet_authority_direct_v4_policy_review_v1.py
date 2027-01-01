#!/usr/bin/env python3
"""One reviewed Fleet V4 policy release through existing scoped R2 Worker APIs.
No generic Worker selection, legacy credential, account subdomain, source vault locator,
migration, Access mutation, or automatic rollback. Existing active code must be exact.
"""
import base64, datetime as dt, hashlib, json, os, re, subprocess, sys
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.request import Request, build_opener, HTTPRedirectHandler

REPO="XoticHaze/research-compute-public-"; ACCOUNT="ce43cd7b917d98a4bb4866d30eed99c0"
WORKER="fleet-authority"; ROOT="https://api.cloudflare.com/client/v4/accounts/"+ACCOUNT
LEGACY="/workers/scripts/"+WORKER; MODERN="/workers/workers/"+WORKER
CANDIDATE="5ff63f9a2da27fcbde274516b162eb5b0b9b0aa1"
POLICY="6c79dfd3e09bc0dd5fe7650873c8c5afc283cfea"
BASE="3b6bc32a9f5619c338e2d075ef292fe7ab58946b"
FIRE="rendezvous/fire/fleet-authority-deploy-r2"
WORKFLOW=".github/workflows/fleet-authority-deploy-r2.yml"
HELPER="scripts/fleet_authority_direct_v4_policy_review_v1.py"
MODULES={"index.js":"bfe9b6a24da2f4119e43960bd44c37d9fcf0d495",
  "source_exchange.js":"8674fda38293f8ab33446701d252af35ba57c604",
  "pi_opaque_ghcr.js":"05b0f837df2afb1f5df86cec873f7497c1eb9e1c",
  "private_web_source_seal.js":"f0aaec37c9f9dfe9cb41e29da5929ba7381b95e9"}
CONFIG_BLOB="4deec174335b15a302442cbe2e50a5829efe6894"
SRC="cloudflare/fleet-authority/src"
SCHEMA="fleet_authority.deploy.r2.reviewed_v4_source_policy.v1"
READBACK_SCHEMA="fleet_authority.deploy.r2.reviewed_v4_source_policy_readback.v1"
READBACK_OPERATION="readback_exact_fleet_v4_source_policy"
OPERATION="stage_and_conditionally_promote_exact_fleet_v4_source_policy"
CONFIRM="APPROVE_EXACT_FLEET_AUTOTUNER_TUPLE_6C79DFD3"
READBACK_RUN=52339579165
PRIOR_READBACK_RUN=52330242763
EXPECTED_ACTIVE_VERSION="88f9ceb88e33ead7c502cdcdc370d9387a958eb77cbe15b82823bd290d4e324d"
EXPECTED_ACTIVE_DEPLOYMENT="21433dcaac03b26bbfb40cc5b39cceb0c85965507c0c1600cf55079a54c5cf98"
EXPECTED_PRIOR_LATEST="3df57f74ef3d2cc67186e932f6e446da85f2c460991e78e6276f638847838ed9"
EXPECTED_OBSERVED_LATEST="4ba7319e091437077bd6b933ae27ec77a6f2135e7773d846534eee7a099d8fcb"
EXPECTED_BINDINGS="e33ed33b379043619e93f55c2b5a4fbf7081101767f4dca9ac66d538a4693b7f"
EXPECTED_NAMESPACE="cb71c182db40cae6a3461efb46454a89c67493469aa464996e06a19176711239"
PRESERVED_PREDECESSOR_HASHES=frozenset(["3df57f74ef3d2cc67186e932f6e446da85f2c460991e78e6276f638847838ed9","4ba7319e091437077bd6b933ae27ec77a6f2135e7773d846534eee7a099d8fcb","94c0f70e8a8878bf7fc49eb637458d41e48caa79349e7680ba7ccfeb7d054d27","bac4abcf126ef27136bb291b3efbe40a1502fa35980123e352969766afd4f41a"])
DIRECT_READBACK_PINS={"readback_run_id":READBACK_RUN,"prior_readback_run_id":PRIOR_READBACK_RUN,"active_version_sha256":EXPECTED_ACTIVE_VERSION,
    "active_deployment_sha256":EXPECTED_ACTIVE_DEPLOYMENT,"prior_latest_version_sha256":EXPECTED_PRIOR_LATEST,"observed_latest_version_sha256":EXPECTED_OBSERVED_LATEST,
    "binding_shape_sha256":EXPECTED_BINDINGS,"namespace_sha256":EXPECTED_NAMESPACE}

UUID=re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")
SHA40=re.compile(r"[0-9a-f]{40}")
MAX_REPLY=2*1024**2
class Held(Exception):pass
class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self,req,fp,code,msg,headers,newurl):return None
def require(ok,reason):
    if not ok:raise Held(reason)
def canonical(v):return json.dumps(v,sort_keys=True,separators=(",",":"),ensure_ascii=True,allow_nan=False).encode("ascii")
def digest(v):return hashlib.sha256(canonical(v)).hexdigest()
def blob(raw):return hashlib.sha1(b"blob "+str(len(raw)).encode()+b"\0"+raw).hexdigest()
def uid(v):return type(v) is str and UUID.fullmatch(v)
def git(root,*a):return subprocess.run(["git","-C",str(root),*a],check=True,capture_output=True,text=True,timeout=25).stdout.strip()
def owner():
    return (os.environ.get("GITHUB_REPOSITORY")==REPO and os.environ.get("GITHUB_REPOSITORY_ID")=="1358005162" and
        os.environ.get("GITHUB_REF")=="refs/heads/main" and os.environ.get("GITHUB_ACTOR")=="XoticHaze" and
        os.environ.get("GITHUB_TRIGGERING_ACTOR")=="XoticHaze" and os.environ.get("GITHUB_RUN_ATTEMPT")=="1")
def reviewed_marker(doc,now,scope="direct"):
    require(scope in ("direct","readback"),"EXACT_REVIEW_SCOPE_HELD")
    wanted_schema=SCHEMA if scope=="direct" else READBACK_SCHEMA
    wanted_operation=OPERATION if scope=="direct" else READBACK_OPERATION
    permit_write=scope=="direct"
    required={"schema","operation","candidate_commit","candidate_policy_blob","base_source_commit","request_id","created_at","expires_at","stage_authorized","production_promote_authorized","legacy_fallback_authorized"}
    if permit_write:required.update(DIRECT_READBACK_PINS)
    require(type(doc) is dict and set(doc)==required and doc["schema"]==wanted_schema and doc["operation"]==wanted_operation and
        doc["candidate_commit"]==CANDIDATE and doc["candidate_policy_blob"]==POLICY and doc["base_source_commit"]==BASE and
        doc["stage_authorized"] is permit_write and doc["production_promote_authorized"] is permit_write and
        doc["legacy_fallback_authorized"] is False and
        (not permit_write or all(doc.get(k)==v for k,v in DIRECT_READBACK_PINS.items())) and type(doc["request_id"]) is str and
        re.fullmatch(r"[A-Za-z0-9._-]{12,128}",doc["request_id"]),"EXACT_REVIEW_MARKER_HELD")
    a=dt.datetime.fromisoformat(doc["created_at"].replace("Z","+00:00"));z=dt.datetime.fromisoformat(doc["expires_at"].replace("Z","+00:00"))
    require(a.utcoffset() is not None and z.utcoffset() is not None and 0<(z-a).total_seconds()<=600 and
        (now-a).total_seconds()>=-60 and now<=z,"EXACT_REVIEW_MARKER_FRESHNESS_HELD")
def classify(paths,marker=None):
    if FIRE in paths:
        if type(marker) is dict and marker.get("schema") in (SCHEMA,READBACK_SCHEMA):
            return ("direct" if marker["schema"]==SCHEMA else "readback") if paths=={FIRE} else "held"
        # Historical typed marker preserved; unknown/malformed marker cannot
        # accidentally enter legacy deploy.
        return "legacy" if type(marker) is dict and marker.get("schema")=="fleet_authority.deploy.r2" else "held"
    if paths=={WORKFLOW,HELPER}:return "source_review_only"
    return "legacy"
def route():
    ev=json.loads(Path(os.environ["GITHUB_EVENT_PATH"]).read_text());kind=os.environ["GITHUB_EVENT_NAME"]
    root=Path(os.environ["GITHUB_WORKSPACE"]);head=os.environ["GITHUB_SHA"]
    if kind=="workflow_dispatch":
        inp=ev.get("inputs") or {};scope=inp.get("scope") or "legacy"
        if scope=="legacy":return "legacy"
        require(scope=="scoped_v4_policy_review" and inp.get("confirmation")==CONFIRM and owner(),"EXACT_REVIEW_OWNER_HELD")
        return "direct"
    require(kind=="push" and ev.get("ref")=="refs/heads/main" and ev.get("after")==head and git(root,"rev-parse","HEAD")==head,"REVIEW_PUSH_HELD")
    before=ev.get("before");require(type(before) is str and SHA40.fullmatch(before) and before!="0"*40,"REVIEW_BEFORE_HELD")
    try:git(root,"cat-file","-e",before+"^{commit}")
    except subprocess.CalledProcessError:git(root,"fetch","--no-tags","--depth=1","origin",before)
    paths=set(git(root,"diff","--name-only",before,head).splitlines());marker=None
    if FIRE in paths:
        try:marker=json.loads(git(root,"show","HEAD:"+FIRE))
        except Exception:return "held"
    scope=classify(paths,marker)
    if scope in ("direct","readback"):
        require(owner() and ev.get("forced") is False and ev.get("created") is False and ev.get("deleted") is False and
            (ev.get("sender") or {}).get("login")=="XoticHaze" and (ev.get("repository") or {}).get("id")==1358005162 and
            type(ev.get("commits")) is list and len(ev["commits"])==1 and ev["commits"][0].get("id")==head and
            git(root,"rev-list","--parents","-n","1",head)==head+" "+before and
            git(root,"diff-tree","--no-commit-id","--name-status","-r",head) in ("A\t"+FIRE,"M\t"+FIRE),"EXACT_REVIEW_OWNER_MARKER_HELD")
        reviewed_marker(marker,dt.datetime.now(dt.timezone.utc),scope)
    return scope
def admission():
    scope=route();require(scope in ("direct","readback"),"EXACT_REVIEW_ADMISSION_HELD");return scope
    # Before privileged provider use recheck exact current local reviewed
    # admission proof, but do not demand marker still <10min after build.
def proof():
    path=Path(os.environ["RUNNER_TEMP"])/"fleet-v4-policy-admission.json"
    p=json.loads(path.read_text())
    require(p.get("schema")=="fleet_authority.reviewed_policy.admission.v1" and p.get("head")==os.environ["GITHUB_SHA"] and
        p.get("run_id")==os.environ["GITHUB_RUN_ID"] and p.get("run_attempt")=="1" and
        p.get("candidate_policy_blob")==POLICY and p.get("scope") in ("direct","readback") and owner(),"EXACT_REVIEW_RUN_PROOF_HELD")
    age=(dt.datetime.now(dt.timezone.utc)-dt.datetime.fromisoformat(p["admitted_at"])).total_seconds()
    require(0<=age<=25*60,"EXACT_REVIEW_RUN_WINDOW_HELD");return p["scope"]
def prepare():
    proof();base=Path(os.environ["GITHUB_WORKSPACE"])/"fleet-review-base"
    require(git(base,"rev-parse","HEAD")==BASE,"EXACT_PUBLIC_BASE_HELD")
    require(blob((base/"wrangler.jsonc").read_bytes())==CONFIG_BLOB,"EXACT_WRANGLER_HELD")
    dest=Path(os.environ["RUNNER_TEMP"])/"fleet-v4-policy-review"
    require(not dest.exists(),"EXACT_REVIEW_SCRATCH_HELD")
    for label in ("base","candidate"):
        target=dest/label; (target/SRC).mkdir(parents=True)
        (target/"wrangler.jsonc").write_bytes((base/"wrangler.jsonc").read_bytes())
        for name,b in MODULES.items():
            raw=(base/SRC/name).read_bytes();require(blob(raw)==b,"EXACT_BASE_MODULE_HELD")
            (target/SRC/name).write_bytes(raw)
    token=os.environ.get("GITHUB_TOKEN","");require(bool(token),"PUBLIC_SOURCE_READ_HELD")
    req=Request("https://api.github.com/repos/"+REPO+"/git/blobs/"+POLICY,headers={
      "Authorization":"Bearer "+token,"Accept":"application/vnd.github+json","User-Agent":"fleet-v4-policy-reviewed-source"},method="GET")
    with build_opener(NoRedirect()).open(req,timeout=20) as reply:
        b=reply.read(512*1024);require(reply.status==200,"PUBLIC_POLICY_BLOB_HELD")
    node=json.loads(b);raw=base64.b64decode(node["content"],validate=False)
    require(node.get("encoding")=="base64" and node.get("sha")==POLICY and blob(raw)==POLICY and 0<len(raw)<256*1024,"EXACT_POLICY_BLOB_HELD")
    (dest/"candidate"/SRC/"source_exchange.js").write_bytes(raw)
    print("FLEET_V4_EXACT_PUBLIC_POLICY_SOURCE_PREPARED=PASS")
def api(method,path,token,body=None,status=(200,)):
    read=path in (LEGACY+"/deployments?per_page=1",LEGACY+"/versions?deployable=true",LEGACY+"/subdomain",LEGACY+"/settings",MODERN+"/versions/latest") or re.fullmatch(re.escape(LEGACY)+"/versions/"+UUID.pattern,path) or re.fullmatch(re.escape(MODERN)+"/versions/"+UUID.pattern+"\\?include=modules",path)
    write=path in (MODERN+"/versions?deploy=false",LEGACY+"/deployments")
    require((method=="GET" and body is None and read) or (method=="POST" and body is not None and write),"FLEET_FIXED_API_SCOPE_HELD")
    if method=="POST":require(proof()=="direct","FLEET_READBACK_WRITE_DENIED")
    req=Request(ROOT+path,method=method,data=None if body is None else canonical(body),headers={"Authorization":"Bearer "+token,"Content-Type":"application/json","Accept":"application/json","User-Agent":"fleet-authority-direct-v4-policy-review-v1"})
    try:
        with build_opener(NoRedirect()).open(req,timeout=45) as response:code,raw=response.status,response.read(MAX_REPLY+1)
    except HTTPError as e:raise Held(("FLEET_METADATA" if method=="GET" else "FLEET_REVIEW_WRITE")+"_HTTP_"+str(e.code)) from None
    except (URLError,OSError,TimeoutError):raise Held("FLEET_PROVIDER_TRANSPORT_INDETERMINATE") from None
    require(code in status and len(raw)<=MAX_REPLY,"FLEET_PROVIDER_RESPONSE_HELD")
    doc=json.loads(raw);require(type(doc) is dict and doc.get("success") is True and type(doc.get("result")) is dict,"FLEET_PROVIDER_RESULT_HELD")
    return doc["result"]
def active(token):
    rows=api("GET",LEGACY+"/deployments?per_page=1",token).get("deployments")
    require(type(rows) is list and len(rows)==1 and type(rows[0]) is dict,"FLEET_ACTIVE_SHAPE_HELD")
    row=rows[0];v=row.get("versions");require(uid(row.get("id")) and row.get("strategy")=="percentage" and type(v) is list and len(v)==1 and type(v[0]) is dict and uid(v[0].get("version_id")) and v[0].get("percentage")==100,"FLEET_ACTIVE_TRAFFIC_HELD")
    return row["id"],v[0]["version_id"]
def catalog_entries(token):
    rows=api("GET",LEGACY+"/versions?deployable=true",token).get("items")
    require(type(rows) is list and 1<=len(rows)<=100 and all(type(x) is dict and uid(x.get("id")) and type(x.get("number")) is int for x in rows),"FLEET_ROLLBACK_CATALOG_HELD")
    result={x["id"]:x["number"] for x in rows}
    require(len(result)==len(rows) and len(set(result.values()))==len(rows),"FLEET_CATALOGUE_DUPLICATE_HELD")
    return result
def catalog(token):return set(catalog_entries(token))

def exact_review_predecessor(a,latest,entries):
    # An unrelated off-traffic version may be uploaded by the incumbent
    # Builds preview path while the human reviews. Active authority does not
    # move with that latest pointer. Preserve both reviewed prior versions
    # and the actual current staged version in the same one-shot operation.
    require(digest(a[0])==EXPECTED_ACTIVE_DEPLOYMENT and digest(a[1])==EXPECTED_ACTIVE_VERSION and
        uid(latest) and a[1] in entries and latest in entries,
        "FLEET_EXACT_ACTIVE_OR_CURRENT_LATEST_DRIFT_HELD")
    reviewed_hashes=PRESERVED_PREDECESSOR_HASHES
    reviewed_ids={vid for vid in entries if digest(vid) in reviewed_hashes}
    require(len(reviewed_ids)==len(reviewed_hashes) and a[1] not in reviewed_ids,
        "FLEET_REVIEWED_PRIOR_OFFTRAFFIC_NOT_DEPLOYABLE_HELD")
    preserved=reviewed_ids|{a[1],latest}
    # Cloudflare deployable=true ignores pagination; only 100 most recent
    # versions deployable. No arbitrary age gate: use actual ordered list.
    require(len(entries)<100 or all(entries[v]>min(entries.values()) for v in preserved),
        "FLEET_PROTECTED_VERSION_WOULD_LEAVE_DEPLOYABLE_CATALOGUE")
    return preserved

def binding_identity(rows):
    require(type(rows) is list and 1<=len(rows)<=256 and all(type(x) is dict and type(x.get("name")) is str and re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]{0,127}",x["name"]) and type(x.get("type")) is str and re.fullmatch(r"[a-z][a-z0-9_]{0,63}",x["type"]) for x in rows),"FLEET_BINDINGS_HELD")
    found={x["name"]:x for x in rows};require(len(found)==len(rows) and "SOURCE_EXCHANGE" in found,"FLEET_SOURCE_EXCHANGE_HELD")
    ns=found["SOURCE_EXCHANGE"].get("namespace_id")
    require(found["SOURCE_EXCHANGE"].get("type")=="durable_object_namespace" and found["SOURCE_EXCHANGE"].get("class_name")=="SourceExchange" and type(ns) is str and re.fullmatch(r"[0-9a-f]{32}|"+UUID.pattern,ns),"FLEET_DO_IDENTITY_HELD")
    require(all(x["type"]!="durable_object_namespace" or x["name"]=="SOURCE_EXCHANGE" for x in rows),"FLEET_EXTRA_DO_HELD")
    return sorted((k,v["type"]) for k,v in found.items()),ns.replace("-","")
def config(node):
    ex=node.get("exports");require(type(ex) is dict and set(ex) in ({"SourceExchange"},{"SourceExchange","default"}),"FLEET_EXPORTS_HELD")
    do=ex["SourceExchange"];require(type(do) is dict and do.get("type")=="durable-object" and do.get("storage")=="sqlite" and do.get("state","created")=="created" and set(do)<={"type","storage","state"},"FLEET_EXPORT_STATE_HELD")
    if "default" in ex:require(type(ex["default"]) is dict and ex["default"].get("type")=="worker" and set(ex["default"])<={"type","cache"},"FLEET_DEFAULT_EXPORT_HELD")
    require(not node.get("assets") and not node.get("containers"),"FLEET_ASSET_OR_CONTAINER_HELD")
    cfg={"exports":ex}
    for name in ("compatibility_date","compatibility_flags","limits","usage_model","placement","cache_options"):
        if name in node and node[name] is not None:cfg[name]=node[name]
    require(type(cfg.get("compatibility_date")) is str,"FLEET_RUNTIME_HELD");return cfg
def module_bytes(node):
    rows=node.get("modules");require(type(rows) is list and 1<=len(rows)<=4,"FLEET_MODULE_COUNT_HELD")
    out={}
    for x in rows:
        require(type(x) is dict and type(x.get("name")) is str and x["name"] not in out and x.get("content_type")=="application/javascript+module","FLEET_MODULE_SHAPE_HELD")
        raw=base64.b64decode(x["content_base64"],validate=True);require(0<len(raw)<=512*1024,"FLEET_MODULE_SIZE_HELD");out[x["name"]]=raw
    return out
def exact_candidate_modules(observed,base,candidate):
    raw={name:(base/SRC/name).read_bytes() for name in MODULES}
    require(all(blob(raw[name])==b for name,b in MODULES.items()),"FLEET_BASE_MODULE_PIN_HELD")
    updated={name:(candidate/SRC/name).read_bytes() for name in MODULES}
    require(blob(updated["source_exchange.js"])==POLICY and all(updated[k]==raw[k] for k in MODULES if k!="source_exchange.js"),"FLEET_CANDIDATE_DIFF_HELD")
    if observed==raw:return "index.js",updated
    require(len(observed)==1,"FLEET_BUNDLED_PREDECESSOR_HELD")
    name,old=next(iter(observed.items()))
    require(name in ("index.js",SRC+"/index.js"),"FLEET_BUNDLED_MODULE_NAME_HELD")
    old_bundle=(base/"dist"/"index.js").read_bytes();new_bundle=(candidate/"dist"/"index.js").read_bytes()
    require(old==old_bundle and old_bundle!=new_bundle and 0<len(new_bundle)<=512*1024,"FLEET_BUNDLED_PREDECESSOR_BYTES_HELD")
    return name,{name:new_bundle}
def health():
    req=Request("https://fleet-authority.slenderiq.workers.dev/healthz",headers={"Accept":"application/json","User-Agent":"fleet-v4-policy-review"},method="GET")
    with build_opener(NoRedirect()).open(req,timeout=15) as r:doc=json.load(r)
    require(type(doc) is dict and doc.get("ok") is True and doc.get("service")=="mmibkr-fleet-authority","FLEET_HEALTH_HELD")
def readback(token,r):
    # Deliberately do not coalesce the active-in-catalog and latest-equals-active
    # observations. A real off-traffic latest version is evidence, not a veto.
    a=active(token);ids=catalog(token);latest_id=api("GET",MODERN+"/versions/latest",token).get("id")
    require(uid(latest_id),"FLEET_LATEST_ID_HELD")
    r.update(read_only=True,active_version_sha256=digest(a[1]),active_deployment_sha256=digest(a[0]),
        deployable_catalogue_count=len(ids),active_in_catalogue=a[1] in ids,
        latest_version_sha256=digest(latest_id),latest_equals_active=latest_id==a[1],
        latest_in_catalogue=latest_id in ids,active_exact_base_verified=False,
        active_binding_identity_verified=False,latest_offtraffic_metadata_verified=False,
        latest_matches_reviewed_candidate=False,existing_offtraffic_preserved=True)
    v=api("GET",MODERN+"/versions/"+a[1]+"?include=modules",token);lv=api("GET",LEGACY+"/versions/"+a[1],token)
    require(v.get("id")==lv.get("id")==a[1] and type(lv.get("resources")) is dict,"FLEET_ACTIVE_METADATA_HELD")
    shape=binding_identity(v.get("bindings"));require(binding_identity(lv["resources"].get("bindings"))==shape,"FLEET_ACTIVE_BINDINGS_HELD")
    cfg=config(v);runtime=lv["resources"].get("script_runtime");require(type(runtime) is dict,"FLEET_ACTIVE_RUNTIME_HELD")
    r.update(active_binding_identity_verified=True,namespace_sha256=digest(shape[1]),binding_shape_sha256=digest(shape[0]))
    newest=newest_legacy=None
    if latest_id==a[1]:
        r["latest_classification"]="ACTIVE_IS_LATEST"
    else:
        # Latest is not receiving traffic because active() proved exactly one
        # 100% deployment. Read its own version metadata independently.
        newest=api("GET",MODERN+"/versions/"+latest_id+"?include=modules",token)
        newest_legacy=api("GET",LEGACY+"/versions/"+latest_id,token)
        require(newest.get("id")==newest_legacy.get("id")==latest_id,"FLEET_OFFTRAFFIC_VERSION_ID_HELD")
        r.update(latest_offtraffic_metadata_verified=True,
            latest_classification="OFFTRAFFIC_LATEST_DEPLOYABLE" if latest_id in ids else "OFFTRAFFIC_LATEST_NOT_DEPLOYABLE")
    base=Path(os.environ["RUNNER_TEMP"])/"fleet-v4-policy-review/base";candidate=base.parent/"candidate"
    _,candidate_modules=exact_candidate_modules(module_bytes(v),base,candidate);r["active_exact_base_verified"]=True
    if newest is not None:
        try:
            r["latest_matches_reviewed_candidate"]=(module_bytes(newest)==candidate_modules and
                binding_identity(newest.get("bindings"))==shape and
                binding_identity(newest_legacy["resources"].get("bindings"))==shape and
                config(newest)==cfg and newest_legacy["resources"].get("script_runtime")==runtime)
        except Exception:r["latest_matches_reviewed_candidate"]=False
    health();r["health_verified"]=True
    require(active(token)==a and api("GET",MODERN+"/versions/latest",token).get("id")==latest_id and
        catalog(token)==ids,"FLEET_READBACK_PROVIDER_DRIFT_HELD")
    require(a[1] in ids,"FLEET_ACTIVE_NOT_DEPLOYABLE_HELD")
    r.update(status="READ_ONLY_EXACT_METADATA_VERIFIED",predecessor_rollback_retained=True)

def main():
    r={"schema":"fleet_authority.reviewed_v4_policy.receipt.v1","status":"HELD","policy_blob":POLICY,
       "provider_scope":"SCOPED_R2_ONLY","legacy_fallback_attempted":False,"version_create_attempted":False,
       "production_deployment_attempted":False,"rollback_attempted":False,"access_mutation_attempted":False,
       "source_locator_emitted":False,"publisher_or_trade_authority_changed":False}
    a=did=vid=token=None
    try:
        scope=proof();token=os.environ.get("CLOUDFLARE_DEPLOY_TOKEN_R2","")
        require(os.environ.get("CLOUDFLARE_ACCOUNT_ID")==ACCOUNT and bool(token) and not os.environ.get("CLOUDFLARE_API_TOKEN") and not os.environ.get("CLOUDFLARE_LEGACY_WORKERS_TOKEN"),"FLEET_SCOPED_R2_HELD")
        if scope=="readback":
            readback(token,r)
            return
        a=active(token);prior_latest=api("GET",MODERN+"/versions/latest",token).get("id");entries=catalog_entries(token)
        preserved=exact_review_predecessor(a,prior_latest,entries)
        for version in preserved-{a[1],prior_latest}:
            require(api("GET",LEGACY+"/versions/"+version,token).get("id")==version,"FLEET_REVIEWED_PRIOR_OFFTRAFFIC_ID_HELD")
        prior=api("GET",MODERN+"/versions/"+prior_latest+"?include=modules",token)
        prior_legacy=api("GET",LEGACY+"/versions/"+prior_latest,token)
        require(prior.get("id")==prior_legacy.get("id")==prior_latest,"FLEET_PRIOR_OFFTRAFFIC_ID_HELD")
        latest=api("GET",MODERN+"/versions/"+a[1]+"?include=modules",token)
        legacy=api("GET",LEGACY+"/versions/"+a[1],token)
        require(latest.get("id")==legacy.get("id")==a[1] and type(legacy.get("resources")) is dict,"FLEET_PREDECESSOR_METADATA_HELD")
        shape=binding_identity(latest.get("bindings"));require(binding_identity(legacy["resources"].get("bindings"))==shape and digest(shape[0])==EXPECTED_BINDINGS and digest(shape[1])==EXPECTED_NAMESPACE,"FLEET_PREDECESSOR_BINDINGS_HELD")
        cfg=config(latest);runtime=legacy["resources"].get("script_runtime");require(type(runtime) is dict,"FLEET_RUNTIME_READBACK_HELD")
        base=Path(os.environ["RUNNER_TEMP"])/"fleet-v4-policy-review/base";candidate=base.parent/"candidate"
        name,modules=exact_candidate_modules(module_bytes(latest),base,candidate)
        health();r.update(status="EXACT_ACTIVE_PREDECESSOR_VERIFIED",predecessor_deployment_sha256=digest(a[0]),predecessor_version_sha256=digest(a[1]),namespace_sha256=digest(shape[1]),binding_shape_sha256=digest(shape[0]),module_identity_verified=True,prior_offtraffic_version_sha256=digest(prior_latest),prior_offtraffic_identity_verified=(prior_latest!=a[1]),
            preserved_version_sha256s=sorted(digest(v) for v in preserved),readback_run_id=READBACK_RUN,prior_readback_run_id=PRIOR_READBACK_RUN)
        observed_active=active(token);observed_latest=api("GET",MODERN+"/versions/latest",token).get("id");observed_entries=catalog_entries(token)
        require(observed_active==a and observed_latest==prior_latest,"FLEET_PRECREATE_DRIFT_HELD")
        require(exact_review_predecessor(observed_active,observed_latest,observed_entries)==preserved,"FLEET_PRECREATE_PRESERVED_VERSIONS_DRIFT_HELD")
        proof();payload={**cfg,"main_module":name,"modules":[{"name":k,"content_type":"application/javascript+module","content_base64":base64.b64encode(v).decode("ascii")} for k,v in sorted(modules.items())],"bindings":[{"name":n,"type":"inherit","version_id":a[1]} for n,_ in shape[0]]}
        r["version_create_attempted"]=True;created=api("POST",MODERN+"/versions?deploy=false",token,payload,status=(200,201))
        vid=created.get("id");require(uid(vid) and vid!=a[1],"FLEET_NEW_VERSION_HELD");r.update(status="VERSION_CREATED_READBACK_PENDING",candidate_version_sha256=digest(vid))
        rec=created.get("exports_reconciliation",{});require(type(rec) is dict and not any(rec.get(k) for k in ("created","deleted","renamed","transferred","transfer_pending","updated")),"FLEET_DO_RECONCILIATION_HELD")
        require(active(token)==a,"FLEET_STAGE_TRAFFIC_CHANGED")
        v=api("GET",MODERN+"/versions/"+vid+"?include=modules",token);lv=api("GET",LEGACY+"/versions/"+vid,token)
        require(v.get("id")==lv.get("id")==vid and binding_identity(v.get("bindings"))==shape and binding_identity(lv["resources"].get("bindings"))==shape and config(v)==cfg and lv["resources"].get("script_runtime")==runtime and module_bytes(v)==modules and v.get("urls") in (None,[]),"FLEET_CANDIDATE_EXACT_READBACK_HELD")
        require(({vid}|preserved)<=catalog(token) and active(token)==a and api("GET",MODERN+"/versions/latest",token).get("id")==vid,"FLEET_PREPROMOTION_DRIFT_HELD")
        proof();r.update(status="STAGED_EXACT_ROLLBACK_RETAINED",candidate_metadata_verified=True,predecessor_rollback_retained=True,prior_offtraffic_version_preserved=(prior_latest!=a[1]),all_reviewed_staged_versions_preserved=True)
        r["production_deployment_attempted"]=True
        result=api("POST",LEGACY+"/deployments",token,{"strategy":"percentage","versions":[{"version_id":vid,"percentage":100}]},status=(200,201))
        did=result.get("id");require(uid(did) and active(token)==(did,vid),"FLEET_PROMOTION_READBACK_HELD")
        health();require({vid,a[1],prior_latest}<=catalog(token) and active(token)==(did,vid),"FLEET_FINAL_ROLLBACK_TRAFFIC_HELD")
        r.update(status="EXACT_CANDIDATE_100_HEALTH_ROLLBACK_VERIFIED",deployment_sha256=digest(did),health_verified=True)
    except Held as exc:r["reason"]=str(exc)
    except Exception:r["reason"]="FLEET_REVIEW_INDETERMINATE_OR_UNCLASSIFIED"
    finally:
        if r["production_deployment_attempted"] and token and a and vid:
            try:
                observed=active(token);r["final_observed_traffic"]="CANDIDATE_100" if observed[1]==vid else "PREDECESSOR_100" if observed==a else "UNEXPECTED"
                if r["status"]=="EXACT_CANDIDATE_100_HEALTH_ROLLBACK_VERIFIED" and observed!=(did,vid):r.update(status="HELD",reason="FLEET_FINAL_TRAFFIC_DRIFT_HELD")
            except Exception:r["final_observed_traffic"]="UNVERIFIED";r.update(status="HELD",reason="FLEET_FINAL_TRAFFIC_UNVERIFIED")
        (Path(os.environ["RUNNER_TEMP"])/"fleet-v4-policy-review-receipt.json").write_text(json.dumps(r,sort_keys=True)+"\n")
        print(json.dumps(r,sort_keys=True))
    if r["status"]!="EXACT_CANDIDATE_100_HEALTH_ROLLBACK_VERIFIED":raise SystemExit(1)
if __name__=="__main__":
    try:
        if sys.argv==[sys.argv[0],"--route"]:
            scope=route();Path(os.environ["GITHUB_OUTPUT"]).open("a").write("scope="+scope+"\n")
            print("FLEET_DEPLOY_SCOPE="+scope)
        elif sys.argv==[sys.argv[0],"--admit"]:
            scope=admission();node={"scope":scope,"schema":"fleet_authority.reviewed_policy.admission.v1","head":os.environ["GITHUB_SHA"],"run_id":os.environ["GITHUB_RUN_ID"],"run_attempt":"1","candidate_policy_blob":POLICY,"admitted_at":dt.datetime.now(dt.timezone.utc).isoformat()}
            (Path(os.environ["RUNNER_TEMP"])/"fleet-v4-policy-admission.json").write_text(json.dumps(node,sort_keys=True)+"\n")
        elif sys.argv==[sys.argv[0],"--prepare"]:prepare()
        elif len(sys.argv)==1:main()
        else:raise Held("FLEET_REVIEW_COMMAND_HELD")
    except Held as e:raise SystemExit(str(e)) from None
    except Exception:raise SystemExit("FLEET_REVIEW_INDETERMINATE_OR_UNCLASSIFIED") from None
