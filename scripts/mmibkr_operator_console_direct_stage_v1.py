#!/usr/bin/env python3
"""Exact existing V4 off-traffic stage. No deployment, Access change, or credential fallback."""
import base64
import hashlib
import json
import mimetypes
import os
import re
import secrets
import sys
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
from urllib.request import Request, build_opener, HTTPRedirectHandler

ACCOUNT = "ce43cd7b917d98a4bb4866d30eed99c0"
WORKER = "mmibkr-operator-console"
HOST = WORKER + ".slenderiq.workers.dev"
ROOT = "https://api.cloudflare.com/client/v4/accounts/" + ACCOUNT
LEGACY = "/workers/scripts/" + WORKER
MODERN = "/workers/workers/" + WORKER
UUID = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")
# Hashes, not routable version IDs: actual GET-only owner run 52235575768.
DEPLOYMENT = "32a098bef8d042048d46b638c7db9c33a4a15e5e6d32e68eead19c061b796152"
ACTIVE = "18981ecec64dffa5d41bb0ee2926b6fac21c9a6fb359135842a49a884d851ace"
BINDINGS = "3b368039af742736095f7275250e9b89aeef66b536f25a28a03023ffe4f46b10"
NAMESPACES = "7fe1e0bd28b5d3c42e94f0fff0a5455effd4bba2ccb87766331288e3e8a80d2e"
RUNTIME = "925b51ecc493af82dc383cfcc08d8b57b661b2d3f85de9b0878a3636c603f1e4"
DO_CLASSES = {"OPERATOR_STATE": "OperatorState", "PI_OWNER_APPROVER": "PiOwnerApprovalState"}
# Exact owner-reviewed Worker source from the composed source release.
MODULE_BLOBS = {
    "index.js": "da9c80c59fa39e2729efed489cbc63cab75f257b",
    "pi_account_observation.js": "219a479cfde8e9f8350c6e059c1e1b4298fda7ec",
    "pi_bot_live_observation.js": "561932a25de43b3ab5fa6b374b44ce0ce9da8124",
    "pi_live_financial_private.js": "697e74834651333f419e57052c416a49bf4db96a",
    "pi_owner_approval.js": "1e209395ac28e39b220762f67c27d8b8826b3fce",
    "pi_owner_approval_ui.js": "aee901d266b5badb7fe0121728f6b587ac45a3ea",
    "pi_owner_device_grant.js": "60ee180e513000c1b0f469ca638650135f003bf2",
    "pi_replay_ledger.js": "64d8287b047b7c1af89148ee9222107ba1c65ea7",
    "promotion_review_state.js": "3dca9b76a2fdb2fc018a37c95d327c38ef177dc2",
}
MAX_ASSET = 25 * 1024**2
MAX_TOTAL = 64 * 1024**2
MAX_REPLY = 1024**2


class Held(Exception):
    pass


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def require(ok, reason):
    if not ok:
        raise Held(reason)


def canonical(value):
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=True, allow_nan=False).encode("ascii")


def digest(value):
    return hashlib.sha256(canonical(value)).hexdigest()


def uid(value):
    return type(value) is str and UUID.fullmatch(value) is not None


def api(method, path, token, data=None, content_type="application/json", status=(200,)):
    reads = {
        LEGACY + "/deployments?per_page=1", LEGACY + "/versions?deployable=true",
        LEGACY + "/subdomain", MODERN + "/versions/latest",
    }
    allowed_read = path in reads or re.fullmatch(re.escape(LEGACY)+r"/versions/"+UUID.pattern, path) or re.fullmatch(
        re.escape(MODERN)+r"/versions/"+UUID.pattern+r"(?:\?include=modules)?", path)
    allowed_write = path in {LEGACY+"/assets-upload-session", "/workers/assets/upload?base64=true", MODERN+"/versions?deploy=false"}
    require((method == "GET" and data is None and allowed_read) or
            (method == "POST" and data is not None and allowed_write), "API_SCOPE_HELD")
    req = Request(ROOT+path, method=method, data=data,
                  headers={"Authorization":"Bearer "+token,"Content-Type":content_type,
                           "Accept":"application/json","User-Agent":"mmibkr-console-direct-stage-v1"})
    try:
        with build_opener(NoRedirect()).open(req, timeout=45) as response:
            code, raw = response.status, response.read(MAX_REPLY+1)
    except HTTPError as exc:
        # No exception body, token, preview URL, or retry of writes.
        reason = "ASSET_SESSION" if path.endswith("/assets-upload-session") else (
            "ASSET_BUCKET" if path.startswith("/workers/assets/upload") else (
                "VERSION_STAGE" if path.endswith("?deploy=false") else "METADATA_GET"))
        raise Held(reason+"_HTTP_"+str(exc.code)) from None
    except (URLError, OSError, TimeoutError):
        raise Held("PROVIDER_TRANSPORT_INDETERMINATE") from None
    require(code in status and len(raw) <= MAX_REPLY, "PROVIDER_RESPONSE_HELD")
    doc = json.loads(raw)
    require(type(doc) is dict and doc.get("success") is True and type(doc.get("result")) is dict,
            "PROVIDER_RESULT_HELD")
    return doc["result"]


def active_deployment(token):
    rows = api("GET", LEGACY+"/deployments?per_page=1", token).get("deployments")
    require(type(rows) is list and len(rows)==1 and type(rows[0]) is dict, "DEPLOYMENT_SHAPE_HELD")
    item=rows[0]
    v=item.get("versions")
    require(uid(item.get("id")) and digest(item["id"])==DEPLOYMENT and
            item.get("strategy")=="percentage" and type(v) is list and len(v)==1 and
            type(v[0]) is dict and uid(v[0].get("version_id")) and v[0].get("percentage")==100 and
            digest(v[0]["version_id"])==ACTIVE, "ACTIVE_PREDECESSOR_DRIFT")
    return v[0]["version_id"]


def binding_shape(rows):
    require(type(rows) is list and 1<=len(rows)<=256 and all(type(row) is dict and
            type(row.get("name")) is str and re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]{0,127}",row["name"]) and
            type(row.get("type")) is str and re.fullmatch(r"[a-z][a-z0-9_]{0,63}",row["type"]) for row in rows),
            "BINDING_SHAPE_HELD")
    found={row["name"]:row for row in rows}
    require(len(found)==len(rows), "BINDING_DUPLICATE_HELD")
    return found, sorted((name,row["type"]) for name,row in found.items())


def namespace_hash(found):
    shape=[]
    for name, cls in DO_CLASSES.items():
        row=found.get(name,{})
        ns=row.get("namespace_id")
        require(row.get("type")=="durable_object_namespace" and row.get("class_name")==cls
                and type(ns) is str and (re.fullmatch(r"[0-9a-f]{32}",ns) or uid(ns)), "DO_IDENTITY_HELD")
        shape.append((name,cls,ns.replace("-","")))
    return digest(sorted(shape))


def version_config(modern):
    # No lifecycle operation, migration or unreviewed new export. Preserve the
    # exact currently live class declarations, both already proven by namespace.
    exports=modern.get("exports")
    require(type(exports) is dict and set(exports) in (set(DO_CLASSES.values()),set(DO_CLASSES.values())|{"default"}),
            "EXPORT_SHAPE_HELD")
    for name,value in exports.items():
        if name=="default":
            require(type(value) is dict and value.get("type")=="worker" and set(value)<={"type","cache"},
                    "EXPORT_STATE_HELD")
        else:
            require(type(value) is dict and value.get("type")=="durable-object" and
                    value.get("storage")=="sqlite" and value.get("state","created")=="created" and
                    set(value)<= {"type","storage","state"}, "EXPORT_STATE_HELD")
    result={"exports":exports}
    for name in ("compatibility_date","compatibility_flags","limits","usage_model","placement","cache_options","containers"):
        if name in modern and modern[name] is not None:
            result[name]=modern[name]
    require(type(result.get("compatibility_date")) is str, "RUNTIME_CONFIG_HELD")
    # Existing configuration explicitly has no container, and no new class or
    # migration is admitted. Do not silently copy an unreviewed container.
    require(not result.get("containers"), "CONTAINER_CONFIG_HELD")
    assets=modern.get("assets",{}).get("config")
    require(type(assets) is dict and (assets.get("run_worker_first") is True or assets.get("run_worker_first")==["/*"]) and
            assets.get("not_found_handling")=="single-page-application" and
            set(assets)<={"run_worker_first","not_found_handling","html_handling","base_path"},
            "ASSET_ROUTE_COMPATIBILITY_HELD")
    return result,assets


def preflight(token):
    active=active_deployment(token)
    rows=api("GET", LEGACY+"/versions?deployable=true",token).get("items")
    require(type(rows) is list and 1<=len(rows)<=100 and all(type(r) is dict and
            uid(r.get("id")) and type(r.get("number")) is int for r in rows),
            "ROLLBACK_CATALOG_HELD")
    require(active in {r["id"] for r in rows} and max(rows,key=lambda r:r["number"])["id"]==active,
            "ROLLBACK_OR_EXISTING_STAGE_HELD")
    v=api("GET", LEGACY+"/versions/"+active,token)
    require(v.get("id")==active and type(v.get("resources")) is dict,"ACTIVE_VERSION_HELD")
    res=v["resources"]
    f,shape=binding_shape(res.get("bindings"))
    require(len(f)==6 and digest(shape)==BINDINGS and namespace_hash(f)==NAMESPACES and
            digest(res.get("script_runtime"))==RUNTIME and f.get("ASSETS",{}).get("type")=="assets",
            "ACTIVE_METADATA_DRIFT")
    modern=api("GET",MODERN+"/versions/latest",token)
    require(modern.get("id")==active,"NEWER_UPLOADED_VERSION_HELD")
    mf,mshape=binding_shape(modern.get("bindings"))
    require(mshape==shape and namespace_hash(mf)==NAMESPACES,"MODERN_ACTIVE_METADATA_DRIFT")
    config,asset_config=version_config(modern)
    legacy_runtime=res["script_runtime"]
    require(config["compatibility_date"]==legacy_runtime.get("compatibility_date") and
            config.get("compatibility_flags",[])==legacy_runtime.get("compatibility_flags",[]),
            "RUNTIME_COMPATIBILITY_HELD")
    sub=api("GET",LEGACY+"/subdomain",token)
    require(sub.get("enabled") is True and sub.get("previews_enabled") is True,
            "WORKER_OR_PREVIEW_SETTING_DRIFT")
    return active,shape,config,asset_config


def modules(root):
    require(root.is_dir() and not root.is_symlink(),"MODULE_ROOT_HELD")
    require({p.name for p in root.iterdir()}==set(MODULE_BLOBS),"MODULE_SET_HELD")
    result=[]
    for name, expected in sorted(MODULE_BLOBS.items()):
        path=root/name
        require(path.is_file() and not path.is_symlink() and 0<path.stat().st_size<=1024**2,"MODULE_FILE_HELD")
        raw=path.read_bytes()
        blob=hashlib.sha1(b"blob "+str(len(raw)).encode()+b"\0"+raw).hexdigest()
        require(blob==expected,"PUBLIC_REVIEWED_MODULE_DRIFT")
        result.append({"name":name,"content_type":"application/javascript+module",
                       "content_base64":base64.b64encode(raw).decode("ascii")})
    return result


def asset_manifest(root):
    require(root.is_dir() and not root.is_symlink(),"ASSET_ROOT_HELD")
    manifest, files, total={}, {}, 0
    for path in sorted(root.rglob("*")):
        require(not path.is_symlink(),"ASSET_SYMLINK_HELD")
        if path.is_dir(): continue
        relative=path.relative_to(root).as_posix()
        require(path.is_file() and all(re.fullmatch(r"[A-Za-z0-9_.-]{1,128}", part)
                and not part.startswith(".") for part in relative.split("/")) and
                not relative.endswith(".map") and path.name not in {"_headers","_redirects","_routes.json"},
                "ASSET_PATH_HELD")
        size=path.stat().st_size
        require(0<=size<=MAX_ASSET and total+size<=MAX_TOTAL and len(manifest)<20000,"ASSET_SIZE_HELD")
        raw=path.read_bytes()
        require(len(raw)==size,"ASSET_CHANGED")
        ext=path.suffix[1:]
        h=hashlib.sha256(base64.b64encode(raw)+ext.encode("ascii")).hexdigest()[:32]
        if h in files:
            require(files[h][0]==raw and files[h][1]==ext,"ASSET_HASH_COLLISION")
        files[h]=(raw,ext,mimetypes.guess_type(path.name)[0] or "application/octet-stream")
        manifest["/"+relative]={"hash":h,"size":size}
        total+=size
    require(manifest.get("/index.html",{}).get("size",0)>0,"ASSET_ENTRYPOINT_HELD")
    return manifest,files,total


def upload_assets(token, manifest, files):
    response=api("POST",LEGACY+"/assets-upload-session",token,canonical({"manifest":manifest}),status=(200,201))
    jwt=response.get("jwt")
    buckets=response.get("buckets")
    require(type(jwt) is str and 20<=len(jwt)<=16384 and type(buckets) is list and len(buckets)<=200,
            "ASSET_SESSION_RESULT_HELD")
    flat=[]
    for bucket in buckets:
        require(type(bucket) is list and 1<=len(bucket)<=20000 and all(type(h) is str and h in files for h in bucket),
                "ASSET_BUCKET_SCOPE_HELD")
        flat.extend(bucket)
    require(len(flat)==len(set(flat)),"ASSET_BUCKET_DUPLICATE_HELD")
    if not buckets: return jwt
    for index,bucket in enumerate(buckets):
        boundary="ccpi-"+secrets.token_hex(24)
        body=bytearray()
        for h in bucket:
            raw,_,mime=files[h]
            body.extend(("--"+boundary+"\r\nContent-Disposition: form-data; name=\""+h+"\"; filename=\""+h+
                         "\"\r\nContent-Type: "+mime+"\r\n\r\n").encode("ascii"))
            body.extend(base64.b64encode(raw)+b"\r\n")
        body.extend(("--"+boundary+"--\r\n").encode("ascii"))
        require(len(body)<=90*1024**2,"ASSET_BUCKET_SIZE_HELD")
        last=index==len(buckets)-1
        result=api("POST","/workers/assets/upload?base64=true",jwt,bytes(body),
                   "multipart/form-data; boundary="+boundary,status=(201,) if last else (202,))
        if last:
            completion=result.get("jwt")
            require(type(completion) is str and 20<=len(completion)<=16384,"ASSET_COMPLETION_HELD")
            return completion
        require(not result,"ASSET_BUCKET_INTERMEDIATE_HELD")
    raise Held("ASSET_COMPLETION_HELD")


def verify_preview(urls, version_id):
    require(type(urls) is list and 1<=len(urls)<=4,"VERSION_URL_HELD")
    for url in urls:
        parts=urlsplit(url)
        require(parts.scheme=="https" and parts.hostname == version_id[:8]+"-"+HOST
                and parts.netloc==parts.hostname and parts.path in ("","/") and not parts.query and not parts.fragment,
                "VERSION_URL_SCOPE_HELD")
        # A static asset path must also deny; a dynamic-only denial does not
        # prove the platform preserved run_worker_first.
        for path in ("/bot-console","/index.html"):
            req=Request("https://"+parts.hostname+path,method="GET")
            try:
                with build_opener(NoRedirect()).open(req,timeout=10):
                    raise Held("PREVIEW_UNEXPECTED_RESPONSE")
            except HTTPError as exc:
                require(exc.code==403 and json.loads(exc.read(4096))=={"error":"operator_origin_not_admitted"},
                        "PREVIEW_DENIAL_UNVERIFIED")
            except (URLError,OSError,TimeoutError):
                raise Held("PREVIEW_DENIAL_UNVERIFIED") from None


def stage(receipt):
    token=os.environ.get("CC_CF_R2_TOKEN","")
    require(os.environ.get("CC_CF_ORIGINAL_ACCOUNT")==ACCOUNT and bool(token) and
            not os.environ.get("CLOUDFLARE_API_TOKEN") and not os.environ.get("CC_CF_LEGACY_TOKEN"),
            "SCOPED_R2_BOUNDARY_HELD")
    require(os.environ.get("GITHUB_EVENT_NAME")=="workflow_dispatch" and
            os.environ.get("GITHUB_REF")=="refs/heads/main" and
            os.environ.get("CC_V4_STAGE_APPROVED")=="1" and
            os.environ.get("CC_BRIDGE_OWNER_ENABLED","").lower()!="true",
            "OWNER_STAGE_SCOPE_HELD")
    public_sha=os.environ.get("GITHUB_SHA","")
    private_pin=os.environ.get("REQUEST_SOURCE_SHA","")
    require(re.fullmatch(r"[0-9a-f]{40}",private_pin),"PRIVATE_SOURCE_PIN_HELD")
    publisher=os.environ.get("MMIBKR_PI_BOT_PUBLISHER_APPROVED_SHA","")
    opaque=os.environ.get("PI_OUTBOX_OPAQUE_BINDING_ID","")
    require(re.fullmatch(r"[0-9a-f]{40}",public_sha) and publisher==public_sha and
            re.fullmatch(r"[A-Za-z0-9_-]{24,128}",opaque),"STAGED_BOT_BINDINGS_HELD")
    workspace=Path(os.environ["GITHUB_WORKSPACE"])
    module_payload=modules(workspace/"cloudflare/operator-console/src")
    dist=Path(os.environ["RUNNER_TEMP"])/"mmibkr-operator-console-source/extracted/mm-ibkr/ui-react/dist"
    manifest,files,total=asset_manifest(dist)
    active,shape,config,asset_config=preflight(token)
    new_names={"PI_OBSERVATION_PUBLISHER_APPROVED_SHA","PI_BOT_OPAQUE_SOURCE_BINDING_ID","MMIBKR_FULL_V4_ROUTES_ADMITTED"}
    require(not new_names.intersection(name for name,_ in shape),"PREEXISTING_STAGE_BINDING_HELD")
    receipt.update(status="EXACT_PREDECESSOR_VERIFIED",public_review_sha=public_sha,
                   private_source_pin_sha256=digest(private_pin),private_assets_count=len(manifest),
                   asset_manifest_sha256=digest(manifest),private_assets_bytes=total,
                   candidate_only_v4_routes=True,candidate_only_bot_bindings=True)
    receipt["asset_session_attempted"]=True
    completion=upload_assets(token,manifest,files)
    receipt["asset_upload_completed"]=True
    # Recheck active deployment immediately before version creation. Explicit
    # source-version inheritance, not latest: no secret values read or copied.
    require(active_deployment(token)==active and api("GET",MODERN+"/versions/latest",token).get("id")==active,
            "PRECREATE_VERSION_DRIFT")
    bindings=[{"name":name,"type":"inherit","version_id":active} for name,_ in shape if name!="ASSETS"]
    bindings += [{"name":"ASSETS","type":"assets"},
                 {"name":"PI_OBSERVATION_PUBLISHER_APPROVED_SHA","type":"secret_text","text":publisher},
                 {"name":"PI_BOT_OPAQUE_SOURCE_BINDING_ID","type":"secret_text","text":opaque},
                 {"name":"MMIBKR_FULL_V4_ROUTES_ADMITTED","type":"plain_text","text":"1"}]
    payload={**config,"main_module":"index.js","modules":module_payload,"bindings":bindings,
             "assets":{"jwt":completion,"config":asset_config}}
    receipt["version_create_attempted"]=True
    created=api("POST",MODERN+"/versions?deploy=false",token,canonical(payload),status=(200,201))
    vid=created.get("id")
    require(uid(vid) and vid!=active,"VERSION_CREATE_ID_HELD")
    receipt.update(status="VERSION_CREATED_READBACK_PENDING",candidate_version_sha256=digest(vid))
    reconciliation=created.get("exports_reconciliation",{})
    require(type(reconciliation) is dict and not any(reconciliation.get(k) for k in
            ("created","deleted","renamed","transferred","transfer_pending","updated")),"DO_RECONCILIATION_CHANGED")
    require(active_deployment(token)==active,"TRAFFIC_CHANGED_HELD")
    candidate=api("GET",MODERN+"/versions/"+vid+"?include=modules",token)
    require(candidate.get("id")==vid,"CANDIDATE_VERSION_READBACK_HELD")
    found,cshape=binding_shape(candidate.get("bindings"))
    expected=sorted(shape+[("PI_OBSERVATION_PUBLISHER_APPROVED_SHA","secret_text"),
                           ("PI_BOT_OPAQUE_SOURCE_BINDING_ID","secret_text"),
                           ("MMIBKR_FULL_V4_ROUTES_ADMITTED","plain_text")])
    require(cshape==expected and namespace_hash(found)==NAMESPACES and
            found["MMIBKR_FULL_V4_ROUTES_ADMITTED"].get("text")=="1","CANDIDATE_BINDING_READBACK_HELD")
    candidate_cfg,candidate_assets=version_config(candidate)
    require(candidate_cfg==config and candidate_assets==asset_config,"CANDIDATE_RUNTIME_READBACK_HELD")
    returned=candidate.get("modules")
    require(type(returned) is list and len(returned)==len(module_payload),"CANDIDATE_MODULE_READBACK_HELD")
    expected_modules={m["name"]:hashlib.sha256(base64.b64decode(m["content_base64"])).hexdigest() for m in module_payload}
    observed_modules={}
    for m in returned:
        require(type(m) is dict and type(m.get("name")) is str and m["name"] not in observed_modules and
                m.get("content_type")=="application/javascript+module","CANDIDATE_MODULE_READBACK_HELD")
        observed_modules[m["name"]]=hashlib.sha256(base64.b64decode(m["content_base64"],validate=True)).hexdigest()
    require(observed_modules==expected_modules,"CANDIDATE_MODULE_BYTES_HELD")
    verify_preview(candidate.get("urls"),vid)
    require(active_deployment(token)==active,"TRAFFIC_CHANGED_HELD")
    receipt.update(status="STAGED_OFF_TRAFFIC_VERIFIED",preview_origin_denial_verified=True,
                   candidate_namespace_unchanged=True,active_traffic_unchanged=True,
                   candidate_module_bytes_verified=True)


def main():
    receipt={"schema":"mmibkr.operator_console.direct_version_stage.v1",
             "status":"HELD","active_version_sha256":ACTIVE,"active_deployment_sha256":DEPLOYMENT,
             "asset_session_attempted":False,"asset_upload_completed":False,"version_create_attempted":False,
             "production_deployment_attempted":False,"access_mutation_attempted":False,
             "production_publisher_enable_attempted":False,"broker_mutation_attempted":False,
             "actual_ui_served_verified":False}
    try:
        stage(receipt)
    except Held as exc:
        receipt["reason"]=str(exc)
    except Exception:
        receipt["reason"]="STAGE_INDETERMINATE_OR_UNCLASSIFIED"
    out=Path(os.environ["RUNNER_TEMP"])/"mmibkr-operator-console-direct-stage.json"
    out.write_text(json.dumps(receipt,sort_keys=True)+"\n",encoding="utf-8")
    print(json.dumps(receipt,sort_keys=True))
    if receipt["status"]!="STAGED_OFF_TRAFFIC_VERIFIED":
        raise SystemExit("DIRECT_VERSION_STAGE_HELD")


if __name__=="__main__":
    main()
