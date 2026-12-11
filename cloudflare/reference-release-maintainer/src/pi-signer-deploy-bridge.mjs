// Fixed neutral signer target, no arbitrary URL, no generic admin capability.
// The dedicated Editor credential is retrieved only inside the maintainer.
import {ACCOUNT,TARGET,FILES,canonical,sha256,validateRelease,validateReview} from "../../reference-maintenance-authority/src/pi-signer-deploy-review.mjs";
const PREFIX="/workers/scripts/"+TARGET;
const RAW="https://raw.githubusercontent.com/XoticHaze/research-compute-public-/";
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const known=new Set(["PI_OWNER_APPROVER","PI_OWNER_ACCESS_AUD","PI_OWNER_SIGNER_ALLOWED_EMAILS",
  "PI_OWNER_QUEUE_GITHUB_TOKEN","PI_OWNER_ENROLLED_PUB_SHA256","PI_OWNER_INIT_CODE_SHA256",
  "PI_OWNER_SIGNER_ENABLED","PI_OWNER_FIRST_ISSUE_ENABLED","PI_OWNER_FIRST_ENROLL_ENABLED",
  "PI_OWNER_NORMAL_RELEASE_ENABLED","PI_OWNER_BOT_REJOIN_ENABLED","PI_OWNER_SCHEDULED_ROOT_ENABLED",
  "PI_OWNER_SCHEDULED_ROOT_PERMIT","PI_OWNER_HISTORY_STORAGE_ENABLED","PI_OWNER_HISTORY_STANDING_ENABLED",
  "PI_OWNER_ISSUER_OWNER_ENROLL_ENABLED","PI_OWNER_RELEASE_ISSUER_SPKI_B64",
  "PI_OWNER_RELEASE_ISSUER_SHA256"]);
function need(ok,code){if(!ok)throw Error(code);}
async function credential(env){
  need(env?.PI_SIGNER_DEPLOY_BRIDGE_ENABLED==="1","pi_signer_bridge_disabled");
  need(env.CLOUDFLARE_ACCOUNT_ID===ACCOUNT,"pi_signer_account_mismatch");
  need(typeof env.PI_SIGNER_EDITOR_TOKEN?.get==="function","pi_signer_editor_binding_missing");
  const token=await env.PI_SIGNER_EDITOR_TOKEN.get();
  need(typeof token==="string"&&token.length>=20,"pi_signer_editor_unavailable");
  return token;
}
async function api(token,path,form=null){
  const allowed=[PREFIX+"/deployments",PREFIX+"/versions",PREFIX+"/subdomain",PREFIX+"/schedules"];
  const get=allowed.includes(path)||path.startsWith(PREFIX+"/versions/")&&UUID.test(path.slice((PREFIX+"/versions/").length));
  need(form===null?get:path===PREFIX+"/versions?bindings_inherit=strict"&&form instanceof FormData,"pi_signer_api_path_rejected");
  const r=await fetch("https://api.cloudflare.com/client/v4/accounts/"+ACCOUNT+path,
    {method:form?"POST":"GET",headers:{authorization:"Bearer "+token,accept:"application/json"},redirect:"error",...(form?{body:form}:{})});
  need(r.ok,"pi_signer_provider_http_"+r.status);
  const j=await r.json();
  need(j?.success===true&&j.result,"pi_signer_provider_response_rejected");
  return j.result;
}
async function active(token){
  const rows=(await api(token,PREFIX+"/deployments")).deployments;
  need(Array.isArray(rows)&&rows.length>0&&rows.every(x=>Number.isFinite(Date.parse(x.created_on))),"pi_signer_deployment_metadata");
  const row=[...rows].sort((a,b)=>Date.parse(b.created_on)-Date.parse(a.created_on))[0];
  need(UUID.test(row.id)&&row.versions?.length===1&&row.versions[0].percentage===100&&UUID.test(row.versions[0].version_id),"pi_signer_split_or_unknown_version");
  return {deployment:row.id,version:row.versions[0].version_id};
}
async function latest(token){
  const id=(await api(token,PREFIX+"/versions")).items?.[0]?.id;
  need(UUID.test(id||""),"pi_signer_latest_unknown");
  return id;
}
function bindingMetadata(resources){
  need(Array.isArray(resources?.bindings),"pi_signer_bindings_missing");
  const map={};
  for(const b of resources.bindings){
    need(known.has(b.name)&&!Object.hasOwn(map,b.name)&&["plain_text","secret_text","secrets_store_secret","durable_object_namespace"].includes(b.type),"pi_signer_unreviewed_binding");
    map[b.name]=Object.fromEntries(["name","type","class_name","namespace_id","script_name","store_id","secret_name","text"].filter(k=>Object.hasOwn(b,k)&&(k!=="text"||b.type==="plain_text")).map(k=>[k,b[k]]));
  }
  const d=map.PI_OWNER_APPROVER;
  need(d?.type==="durable_object_namespace"&&d.class_name==="PiOwnerApprovalState"&&typeof d.namespace_id==="string"&&d.namespace_id.length>0,"pi_signer_do_identity_unknown");
  for(const name of ["PI_OWNER_QUEUE_GITHUB_TOKEN","PI_OWNER_ACCESS_AUD","PI_OWNER_SIGNER_ALLOWED_EMAILS","PI_OWNER_ENROLLED_PUB_SHA256"])
    need(Object.hasOwn(map,name),"pi_signer_required_binding_missing");
  for(const name of ["PI_OWNER_FIRST_ISSUE_ENABLED","PI_OWNER_FIRST_ENROLL_ENABLED"])
    need(!map[name]||map[name].type==="plain_text"&&map[name].text==="0","pi_signer_first_issue_or_enroll_active");
  const standing=map.PI_OWNER_HISTORY_STANDING_ENABLED;
  need(!standing||(standing.type==="plain_text"&&["0","1"].includes(standing.text)),
    "pi_signer_history_standing_flag_unreviewed");
  need(!map.PI_OWNER_SCHEDULED_ROOT_PERMIT,"pi_signer_bootstrap_permit_present");
  return map;
}
async function versionResources(token,version){
  const j=await api(token,PREFIX+"/versions/"+version);
  need(j.id===version&&j.resources?.script_runtime&&j.resources?.script,"pi_signer_version_metadata");
  const res=j.resources, runtime=res.script_runtime;
  const ex=runtime.exports, readback=ex?.PiSignerMaintenanceReadback;
  // Separate bootstrap installs this fixed private readback before the recurring
  // bridge is admitted. The provider describes named entrypoints as Workers.
  need(ex&&Object.keys(ex).length===2
    &&Object.hasOwn(ex,"PiOwnerApprovalState")&&Object.hasOwn(ex,"PiSignerMaintenanceReadback")
    &&ex.PiOwnerApprovalState?.type==="durable-object"&&ex.PiOwnerApprovalState.storage==="sqlite"
    &&(ex.PiOwnerApprovalState.state??"created")==="created"
    &&readback?.type==="worker"&&(readback.state===undefined||readback.state==="created")
    &&Object.keys(readback).every(key=>["type","state","cache"].includes(key))
    &&(!Object.hasOwn(readback,"cache")||(readback.cache!==null&&typeof readback.cache==="object"
      &&Object.keys(readback.cache).length===1&&typeof readback.cache.enabled==="boolean")),
    "pi_signer_exports_unreviewed");
  need(typeof runtime.compatibility_date==="string"&&Array.isArray(runtime.compatibility_flags??[]),"pi_signer_runtime_metadata");
  need(/^[a-f0-9]{64}$/.test(res.script.etag||""),"pi_signer_script_etag_unknown");
  return {bindings:bindingMetadata(res),runtime:Object.fromEntries(["compatibility_date","compatibility_flags","exports","usage_model","limits"].filter(k=>runtime[k]!==undefined&&runtime[k]!==null).map(k=>[k,runtime[k]])),etag:res.script.etag,handlers:res.script.handlers||[]};
}
async function snapshot(token,staged=null){
  const a=await active(token);
  const l=await latest(token);
  need(l===(staged||a.version),"pi_signer_latest_not_active");
  const v=await versionResources(token,a.version);
  const i=await api(token,PREFIX+"/subdomain");
  const s=await api(token,PREFIX+"/schedules");
  need(i.enabled===true&&i.previews_enabled===false&&Array.isArray(s.schedules),"pi_signer_ingress_or_schedule_unverified");
  // Reconstruct the exact pre-stage snapshot: promotion separately verifies
  // that the actual latest is the independently approved staged version.
  const config={active:a,latest:a.version,bindings:v.bindings,runtime:v.runtime,etag:v.etag,
    ingress:{enabled:i.enabled,previews_enabled:i.previews_enabled},schedules:s.schedules};
  return {config,digest:await sha256(canonical(config))};
}
async function fetchRelease(release){
  validateRelease(release);
  need(await sha256(canonical(release.files))===release.package_sha256,"pi_signer_package_hash_rejected");
  const modules={};
  for(const name of FILES){
    const r=await fetch(RAW+release.source_sha+"/cloudflare/pi-owner-authority/src/"+name,{redirect:"error"});
    need(r.ok,"pi_signer_source_http_"+r.status);
    const raw=new Uint8Array(await r.arrayBuffer());
    need(raw.length>0&&raw.length<=512000&&await sha256(raw)===release.files[name],"pi_signer_module_hash_rejected");
    modules[name]=raw;
  }
  return modules;
}
export async function preparePiSigner(env,release){
  const token=await credential(env);
  await fetchRelease(release);
  const s=await snapshot(token);
  return {schema:"commandcenter.neutral.pi_signer_stage_preflight.v1",target_worker:TARGET,
    source_sha:release.source_sha,package_sha256:release.package_sha256,
    expected_active_version:s.config.active.version,expected_snapshot_sha256:s.digest,
    mutation_attempted:false,secret_material_included:false,root_authority_granted:false};
}
export async function stagePiSigner(env,wrapper){
  // Distinct independent review service; no token access before verification.
  need(env?.PI_SIGNER_STAGE_ENABLED==="1","pi_signer_stage_disabled");
  need(typeof env.MAINTENANCE_AUTHORITY?.verifyPiSignerDeployReview==="function","pi_signer_review_rpc_missing");
  const claims=await env.MAINTENANCE_AUTHORITY.verifyPiSignerDeployReview(wrapper);
  await validateReview(claims);
  need(claims.action==="stage","pi_signer_review_action_mismatch");
  const token=await credential(env);
  const modules=await fetchRelease(claims.release);
  const s=await snapshot(token);
  need(s.config.active.version===claims.expected_active_version&&s.digest===claims.expected_snapshot_sha256,"pi_signer_predecessor_drift");
  // Existing ledger class; separate namespace identity serializes this target.
  // A consumed or indeterminate stage is never replayed automatically.
  need(env.MAINTENANCE_LEDGER,"pi_signer_ledger_missing");
  const ledger=env.MAINTENANCE_LEDGER.get(env.MAINTENANCE_LEDGER.idFromName("pi-signer-stage-v1"));
  const reservation=await ledger.fetch("https://maintenance-ledger/pi-signer-stage-reserve",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({request_id:claims.request_id,review_sha256:await sha256(canonical(claims))})});
  need(reservation.ok,"pi_signer_stage_ledger_held");
  let attempted=false,staged=null;
  try{
    const fresh=await snapshot(token);
    await validateReview(claims);
    need(fresh.digest===s.digest,"pi_signer_preupload_drift");
    const meta={main_module:"index.js",bindings:Object.keys(s.config.bindings).sort().map(name=>({name,type:"inherit",version_id:"latest"})),
      ...s.config.runtime,annotations:{"workers/commit_sha":claims.release.source_sha,"workers/message":claims.request_id}};
    const form=new FormData();
    form.append("metadata",new Blob([JSON.stringify(meta)],{type:"application/json"}),"metadata.json");
    for(const name of FILES)form.append(name,new Blob([modules[name]],{type:"application/javascript+module"}),name);
    attempted=true;
    const result=await api(token,PREFIX+"/versions?bindings_inherit=strict",form);
    staged=result.id;
    need(UUID.test(staged||"")&&staged!==s.config.active.version,"pi_signer_staged_id_unknown");
    const v=await versionResources(token,staged);
    need(canonical(v.bindings)===canonical(s.config.bindings)&&canonical(v.runtime)===canonical(s.config.runtime)
      &&Array.isArray(v.handlers)&&v.handlers.includes("scheduled"),"pi_signer_staged_config_drift");
    need(canonical(await active(token))===canonical(s.config.active)&&await latest(token)===staged,"pi_signer_stage_active_drift");
    const i=await api(token,PREFIX+"/subdomain"),sched=await api(token,PREFIX+"/schedules");
    need(i.enabled===s.config.ingress.enabled&&i.previews_enabled===false&&canonical(sched.schedules)===canonical(s.config.schedules),"pi_signer_stage_ingress_drift");
    const receipt={schema:"commandcenter.neutral.pi_signer_stage_receipt.v1",request_id:claims.request_id,
      status:"STAGED_PROVIDER_METADATA_VERIFIED_NOT_PROMOTED",source_sha:claims.release.source_sha,
      package_sha256:claims.release.package_sha256,previous_version:s.config.active.version,
      staged_version:staged,staged_script_etag:v.etag,snapshot_sha256:s.digest,
      mutation_attempted:true,traffic_promoted:false,secret_material_included:false,root_authority_granted:false};
    const stored=await ledger.fetch("https://maintenance-ledger/pi-signer-stage-terminal",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(receipt)});
    need(stored.ok,"pi_signer_terminal_store_failed");
    return receipt;
  }catch{
    // Even a network failure may have created a version. Keep the target
    // reservation held for independent reconciliation. Never auto-retry.
    const receipt={schema:"commandcenter.neutral.pi_signer_stage_receipt.v1",request_id:claims.request_id,
      status:attempted?"INDETERMINATE_RECONCILE_NO_REPLAY":"HELD_PREUPLOAD_NO_REPLAY",
      source_sha:claims.release.source_sha,package_sha256:claims.release.package_sha256,
      previous_version:s.config.active.version,staged_version:UUID.test(staged||"")?staged:null,
      mutation_attempted:attempted,traffic_promoted:false,secret_material_included:false,root_authority_granted:false};
    const stored=await ledger.fetch("https://maintenance-ledger/pi-signer-stage-terminal",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(receipt)});
    need(stored.ok,"pi_signer_terminal_store_failed");
    return receipt;
  }
}

const EXPECTED_ROOT="968ed0bea3d3d3b8d55081e1b7050a2ba5b1bb2c91fa7bc86c9abd5ed0ba1c4e";
const IDENTITY_FLAGS=["initialized","enrolled","root_public_key_matches_enrolled_pin","queue_configured",
  "isolated_cloudflare_signer_enabled","first_issue_enabled","root_enroll_enabled","normal_release_enabled",
  "bot_rejoin_enabled","scheduled_root_enabled","history_storage_enabled","independent_release_issuer_configured",
  "issuer_owner_enrollment_enabled","bootstrap_permit_configured","public_ingress_authorized",
  "root_authority_granted","secret_material_included"];
async function signerIdentity(env){
  need(typeof env.PI_SIGNER_RELEASE_READBACK?.inspect==="function","pi_signer_private_readback_binding_missing");
  const s=await env.PI_SIGNER_RELEASE_READBACK.inspect();
  need(s?.schema==="commandcenter.neutral.pi_signer_runtime_identity.v1"
    &&Object.keys(s).length===IDENTITY_FLAGS.length+2
    &&IDENTITY_FLAGS.every(k=>typeof s[k]==="boolean")
    &&s.public_key_sha256===EXPECTED_ROOT
    &&s.initialized&&s.enrolled&&s.root_public_key_matches_enrolled_pin&&s.queue_configured
    &&s.isolated_cloudflare_signer_enabled&&!s.first_issue_enabled&&!s.root_enroll_enabled
    &&!s.bootstrap_permit_configured&&!s.public_ingress_authorized&&!s.root_authority_granted
    &&!s.secret_material_included,"pi_signer_runtime_identity_unverified");
  return s;
}
async function anonymousDenial(){
  const results=[];
  const origin="https://research-compute-public.shared-compute-neutral-authorization.workers.dev";
  for(const path of ["/","/api/status"]){
    const r=await fetch(origin+path,{method:"GET",redirect:"manual",headers:{"cache-control":"no-cache"}});
    const redirect=[301,302,303,307,308].includes(r.status)
      &&/^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com\/cdn-cgi\/access\/login(?:[/?]|$)/i.test(r.headers.get("location")||"");
    need(redirect||[401,403].includes(r.status),"pi_signer_anonymous_ingress_unverified");
    results.push(redirect?"ACCESS_LOGIN_REDIRECT":"ANONYMOUS_DENIED");
  }
  return results;
}
async function deployExact(token,versionId,requestId){
  need(UUID.test(versionId)&&/^pisig-promote-[a-f0-9]{32}$/.test(requestId),"pi_signer_deploy_scope_rejected");
  const r=await fetch("https://api.cloudflare.com/client/v4/accounts/"+ACCOUNT+PREFIX+"/deployments",{
    method:"POST",redirect:"error",headers:{authorization:"Bearer "+token,accept:"application/json","content-type":"application/json"},
    body:JSON.stringify({strategy:"percentage",versions:[{version_id:versionId,percentage:100}],
      annotations:{"workers/message":requestId}})});
  need(r.ok,"pi_signer_promotion_http_"+r.status);
  const j=await r.json();
  need(j?.success===true&&UUID.test(j.result?.id||""),"pi_signer_promotion_response_unverified");
  return j.result.id;
}
async function verifyStaged(token,stage,before){
  const v=await versionResources(token,stage.staged_version);
  need(v.etag===stage.staged_script_etag&&canonical(v.bindings)===canonical(before.config.bindings)
    &&canonical(v.runtime)===canonical(before.config.runtime)
    &&Array.isArray(v.handlers)&&v.handlers.includes("scheduled"),"pi_signer_staged_version_drift");
  return v;
}
async function verifyAfter(env,token,version,etag,before,identity,denial,expectedDeployment=null){
  const a=await active(token);
  need(a.version===version&&(!expectedDeployment||a.deployment===expectedDeployment),"pi_signer_active_version_drift");
  const v=await versionResources(token,version);
  const i=await api(token,PREFIX+"/subdomain"),s=await api(token,PREFIX+"/schedules");
  need(v.etag===etag&&canonical(v.bindings)===canonical(before.config.bindings)
    &&canonical(v.runtime)===canonical(before.config.runtime)
    &&i.enabled===before.config.ingress.enabled&&i.previews_enabled===false
    &&canonical(s.schedules)===canonical(before.config.schedules),"pi_signer_postdeploy_configuration_drift");
  need(canonical(await signerIdentity(env))===canonical(identity),"pi_signer_postdeploy_identity_drift");
  need(canonical(await anonymousDenial())===canonical(denial),"pi_signer_postdeploy_ingress_drift");
  return a;
}
export async function promotePiSigner(env,wrapper){
  need(env?.PI_SIGNER_PROMOTE_ENABLED==="1","pi_signer_promote_disabled");
  need(typeof env.MAINTENANCE_AUTHORITY?.verifyPiSignerDeployReview==="function","pi_signer_review_rpc_missing");
  const claims=await env.MAINTENANCE_AUTHORITY.verifyPiSignerDeployReview(wrapper);
  await validateReview(claims);
  need(claims.action==="promote","pi_signer_review_action_mismatch");
  need(env.MAINTENANCE_LEDGER,"pi_signer_ledger_missing");
  const ledger=env.MAINTENANCE_LEDGER.get(env.MAINTENANCE_LEDGER.idFromName("pi-signer-stage-v1"));
  const prior=await ledger.fetch("https://maintenance-ledger/pi-signer-stage-receipt?request_id="+claims.stage_request_id);
  need(prior.ok,"pi_signer_stage_receipt_missing");
  const stage=(await prior.json()).receipt;
  need(stage?.status==="STAGED_PROVIDER_METADATA_VERIFIED_NOT_PROMOTED"
    &&stage.request_id===claims.stage_request_id
    &&stage.source_sha===claims.release.source_sha&&stage.package_sha256===claims.release.package_sha256
    &&stage.previous_version===claims.expected_active_version&&stage.staged_version===claims.staged_version
    &&stage.snapshot_sha256===claims.expected_snapshot_sha256
    &&await sha256(canonical(stage))===claims.stage_receipt_sha256,"pi_signer_stage_receipt_binding_mismatch");
  // No provider mutation or approval consumption before proving the
  // independently admitted incumbent private readback is actually reachable.
  const identity=await signerIdentity(env);
  const denial=await anonymousDenial();
  const token=await credential(env);
  await fetchRelease(claims.release);
  const before=await snapshot(token,stage.staged_version);
  need(before.config.active.version===claims.expected_active_version&&before.digest===claims.expected_snapshot_sha256,
    "pi_signer_predecessor_drift");
  await verifyStaged(token,stage,before);
  const reserve=await ledger.fetch("https://maintenance-ledger/pi-signer-promote-reserve",{method:"POST",headers:{"content-type":"application/json"},
    body:JSON.stringify({request_id:claims.request_id,stage_request_id:stage.request_id,
      stage_receipt_sha256:claims.stage_receipt_sha256,review_sha256:await sha256(canonical(claims))})});
  need(reserve.ok,"pi_signer_promotion_ledger_held");
  let attempted=false,promotionId=null,observed=null,verified=false,rollback=false;
  let status="HELD_PREPROMOTION_NO_REPLAY";
  try{
    await validateReview(claims);
    const fresh=await snapshot(token,stage.staged_version);
    need(fresh.digest===before.digest,"pi_signer_prepromotion_drift");
    await verifyStaged(token,stage,before);
    need(canonical(await signerIdentity(env))===canonical(identity),"pi_signer_prepromotion_identity_drift");
    attempted=true;
    promotionId=await deployExact(token,stage.staged_version,claims.request_id);
    observed=await verifyAfter(env,token,stage.staged_version,stage.staged_script_etag,before,identity,denial,promotionId);
    need(await latest(token)===stage.staged_version,"pi_signer_postpromotion_latest_drift");
    verified=true;status="PROMOTED_PROVIDER_AND_PRIVATE_IDENTITY_VERIFIED";
  }catch{
    if(attempted){
      status="INDETERMINATE_RECONCILE_NO_REPLAY";
      try{
        const current=await active(token);
        // Never overwrite a foreign active version or known foreign deployment.
        if(current.version===stage.staged_version&&(!promotionId||current.deployment===promotionId)){
          const rollbackId=await deployExact(token,stage.previous_version,claims.request_id);
          observed=await verifyAfter(env,token,stage.previous_version,before.config.etag,before,identity,denial,rollbackId);
          rollback=true;status="ROLLED_BACK_VERIFIED_RECONCILIATION_HELD";
        }else if(current.version===stage.previous_version){
          observed=await verifyAfter(env,token,stage.previous_version,before.config.etag,before,identity,denial);
          status="PREDECESSOR_VERIFIED_RECONCILIATION_HELD";
        }
      }catch{/* Keep durable target reservation held; no blind replay. */}
    }
  }
  const receipt={schema:"commandcenter.neutral.pi_signer_promotion_receipt.v1",request_id:claims.request_id,
    stage_request_id:stage.request_id,source_sha:claims.release.source_sha,package_sha256:claims.release.package_sha256,
    previous_version:stage.previous_version,staged_version:stage.staged_version,active_version:observed?.version||null,
    deployment_id:observed?.deployment||null,status,mutation_attempted:attempted,traffic_promoted:verified,
    provider_private_identity_verified:verified,anonymous_denial_verified:verified,
    rollback_performed:rollback,owner_browser_positive_verified:false,
    root_authority_granted:false,secret_material_included:false};
  const stored=await ledger.fetch("https://maintenance-ledger/pi-signer-promote-terminal",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(receipt)});
  need(stored.ok,"pi_signer_promotion_terminal_store_failed");
  return receipt;
}
