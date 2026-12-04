import {readNeutralControllerDeployment} from "./neutral-controller-readback.mjs";
import { WorkerEntrypoint } from "cloudflare:workers";
import { preparePiSigner, stagePiSigner, promotePiSigner } from "./pi-signer-deploy-bridge.mjs";
const TARGET_WORKER = "reference-release-broker-v1";
const EXPECTED_NEUTRAL_ACCOUNT_ID = "b33595eb85f346b0d1bf201810b4499a";
// The protected Cloudflare account is a public resource identifier, NOT a
// credential. A broker-only Editor token or stale original-account binding
// must never switch this maintainer to another account by config accident.
const SOURCE_REPOSITORY = "XoticHaze/research-compute-public-";
const SOURCE_FILES = ["index.js", "intent.js", "ticket.js", "placement.js", "signer_vault.js"];
const SOURCE_PREFIX = "cloudflare/reference-release-broker/src/";

function brokerOrigin(env) {
  const value = String(env?.BROKER_PUBLIC_ORIGIN || "");
  let url;
  try { url = new URL(value); } catch { throw new Error("broker_origin_unconfigured"); }
  if (
    url.protocol !== "https:" || url.port || url.username || url.password
    || url.pathname !== "/" || url.search || url.hash
    || url.hostname !== 'reference-release-broker-v1.shared-compute-neutral-authorization.workers.dev'
  ) throw new Error("broker_origin_rejected");
  return url.origin;
}


function json(body, status=200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "content-security-policy": "default-src 'none'",
      "x-content-type-options": "nosniff",
    },
  });
}
function canonical(value) {
  if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
  if (value && typeof value === "object") {
    return "{" + Object.keys(value).sort().map(k => JSON.stringify(k) + ":" + canonical(value[k])).join(",") + "}";
  }
  return JSON.stringify(value);
}
async function sha256Hex(value) {
  const bytes = typeof value === "string" ? new TextEncoder().encode(value) : value;
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return [...digest].map(b => b.toString(16).padStart(2,"0")).join("");
}
// Never accept a label-only broker signer proof during independent maintenance.
// The complete uncompressed on-curve P-256 public point must produce the pinned
// key fingerprint. No secret, worker response body, or raw key is logged.
async function verifiedBrokerKeyId(node) {
  try {
    const encoded = node?.public_b64;
    if (typeof encoded !== 'string' || encoded.length > 128) throw new Error('key_shape');
    const raw = Uint8Array.from(atob(encoded), c => c.charCodeAt(0));
    if (raw.length !== 65 || raw[0] !== 4) throw new Error('key_point');
    if (btoa(String.fromCharCode(...raw)) !== encoded) throw new Error('key_encoding');
    await crypto.subtle.importKey('raw', raw, {name:'ECDSA', namedCurve:'P-256'}, false, ['verify']);
    const digest = 'sha256:' + await sha256Hex(raw);
    if (node.key_id !== digest) throw new Error('key_fingerprint');
    return digest;
  } catch {
    throw new Error('broker_public_key_mismatch');
  }
}

async function verifyManifest(env, wrapper) {
  if (!env.MAINTENANCE_AUTHORITY) throw new Error("maintenance_authority_binding_unconfigured");
  const manifest = await env.MAINTENANCE_AUTHORITY.verifyManifest(wrapper);
  if (!manifest || typeof manifest !== "object") throw new Error("maintenance_manifest_rejected");
  return manifest;
}
async function cfFetch(env, token, path, init={}) {
  const headers = new Headers(init.headers || {});
  headers.set("authorization", "Bearer " + token);
  if (init.body && !(init.body instanceof FormData) && !headers.has("content-type")) headers.set("content-type","application/json");
  return fetch("https://api.cloudflare.com/client/v4/accounts/" + env.CLOUDFLARE_ACCOUNT_ID + path, {...init, headers});
}
async function activeVersion(env, token) {
  const response = await cfFetch(env, token, "/workers/scripts/" + TARGET_WORKER + "/deployments");
  if (!response.ok) throw new Error("deployment_list_http_" + response.status);
  const body = await response.json();
  const deployments = body?.result?.deployments || body?.result || [];
  if (!Array.isArray(deployments) || deployments.length < 1) throw new Error("deployment_list_empty");
  const deployment = deployments[0];
  if (!Array.isArray(deployment.versions) || deployment.versions.length !== 1 ||
      Number(deployment.versions[0].percentage) !== 100) throw new Error("deployment_not_single_version");
  return String(deployment.versions[0].version_id || "");
}
async function fetchCandidate(manifest) {
  const contents = {}, hashes = {};
  for (const name of SOURCE_FILES) {
    const url = "https://raw.githubusercontent.com/" + SOURCE_REPOSITORY + "/" +
      manifest.candidate_source_sha + "/" + SOURCE_PREFIX + name;
    const response = await fetch(url, {headers:{"user-agent":"reference-release-maintainer-v1"}});
    if (!response.ok) throw new Error("candidate_fetch_" + name + "_" + response.status);
    const text = await response.text();
    const digest = await sha256Hex(text);
    if (digest !== manifest.files[name]) throw new Error("candidate_file_hash_rejected_" + name);
    contents[name] = text; hashes[name] = digest;
  }
  if (await sha256Hex(canonical(hashes)) !== manifest.candidate_package_sha256) {
    throw new Error("candidate_package_hash_rejected");
  }
  return contents;
}
// Script upload endpoints accept only version_id='latest' for inherited bindings.
// A reviewed release MUST inherit from the exact 100%-deployed version, NOT a
// possibly newer unpublished upload. Use the documented Workers version API.
async function brokerWorkerIdentity(env, token) {
  const response = await cfFetch(env, token, "/workers/workers/" + TARGET_WORKER);
  const node = await response.json().catch(()=>({}));
  const worker = node?.result;
  if (!response.ok || node?.success !== true
      || worker?.name !== TARGET_WORKER
      || !/^[0-9a-f]{32}$/.test(String(worker?.id || ""))) {
    throw new Error("broker_worker_identity_unverified");
  }
  return worker.id;
}
function utf8Base64(value) {
  const raw = new TextEncoder().encode(value);
  let text = "";
  for (let i=0; i<raw.length; i+=0x8000) {
    text += String.fromCharCode(...raw.subarray(i,i+0x8000));
  }
  return btoa(text);
}
// Maintenance may inherit ONLY exact, independently attested bindings from
// the currently 100%-deployed broker version. Do not drop the new signer DO,
// silently revert to legacy JWK, or carry an initial-issue approval forever.
async function approvedBrokerBindings(env, token, workerId, current) {
  const response = await cfFetch(env, token,
    "/workers/workers/" + workerId + "/versions/" + current);
  const body = await response.json().catch(()=>({}));
  const info = body?.result;
  if (!response.ok || body?.success !== true || info?.id !== current) {
    throw new Error("active_broker_version_readback_rejected");
  }
  const rows = Array.isArray(info.bindings) ? info.bindings : info.resources?.bindings;
  if (!Array.isArray(rows)) throw new Error("active_broker_bindings_unavailable");
  const map = new Map();
  for (const row of rows) {
    if (!row || typeof row.name !== "string" || map.has(row.name)) {
      throw new Error("active_broker_bindings_invalid");
    }
    map.set(row.name, row);
  }
  const required = [
    "AUTHORITY_PUBLIC_B64", "GRANT_LEDGER", "ALLOWED_JOB_WORKFLOW_REF",
    "ALLOWED_JOB_WORKFLOW_SHA", "MAX_ADMISSION_SECONDS",
    "MAX_INTENT_SECONDS",
  ];
  for (const name of required) {
    if (!map.has(name)) throw new Error("active_broker_required_binding_missing");
  }
  if (map.get("GRANT_LEDGER")?.class_name !== "GrantLedger") {
    throw new Error("grant_ledger_identity_unverified");
  }
  // Only one release-signing mode. A changed source cannot activate signer
  // vault on a version that was previously JWK-based or vice versa.
  const vault = map.has("BROKER_SIGNER_VAULT");
  const legacy = map.has("BROKER_SIGNING_PRIVATE_JWK");
  if (vault === legacy) throw new Error("active_broker_signer_ambiguous");
  // First-issue approval is never included in the inherited allowlist.
  // Thus the first authorized post-seal maintenance automatically retires
  // the approval without requiring a redundant manual deploy ceremony.
  if (vault) {
    if (map.get("BROKER_SIGNER_VAULT")?.class_name !== "BrokerSignerVault"
        || map.get("BROKER_SIGNER_MODE")?.text !== "vault-v1") {
      throw new Error("vault_binding_identity_unverified");
    }
    required.push("BROKER_SIGNER_VAULT", "BROKER_SIGNER_MODE");
  } else {
    required.push("BROKER_SIGNING_PRIVATE_JWK");
    if (map.has("BROKER_SIGNER_MODE")) {
      if (map.get("BROKER_SIGNER_MODE")?.text !== "legacy-jwk-v1") {
        throw new Error("legacy_signer_mode_mismatch");
      }
      required.push("BROKER_SIGNER_MODE");
    }
  }
  return {
    vault,
    inherited:required.map(name => ({
      type:"inherit", name, version_id:current,
    })),
  };
}

async function uploadVersion(env, token, manifest, contents, workerId, bindingPlan) {
  if (!/^[0-9a-f]{32}$/.test(String(workerId || ""))) {
    throw new Error("broker_worker_identity_unverified");
  }
  const metadata = {
    main_module:"index.js",
    compatibility_date:"2026-09-25",
    annotations:{
      "workers/message":"reference broker maintenance " + manifest.maintenance_id,
      "workers/tag":manifest.candidate_source_sha,
    },
    bindings:bindingPlan.inherited,
    modules:SOURCE_FILES.map(name=>({
      name,content_type:"application/javascript+module",
      content_base64:utf8Base64(contents[name]),
    })),
    exports:{
      GrantLedger:{type:"durable-object",storage:"sqlite",state:"created"},
      ...(bindingPlan.vault ? {BrokerSignerVault:{
        type:"durable-object",storage:"sqlite",state:"created",
      }} : {}),
    }
  };
  // deploy=false is explicit: uploading source never promotes it. The separately
  // signed exact-version deployment below remains the only promotion point.
  const response = await cfFetch(
    env, token, "/workers/workers/" + workerId + "/versions?deploy=false",
    {method:"POST",body:JSON.stringify(metadata)}
  );
  const body = await response.json().catch(()=>({}));
  if (!response.ok || body?.success !== true || !/^[0-9a-f-]{8,64}$/.test(String(body?.result?.id || ""))) {
    throw new Error("version_upload_rejected_" + response.status);
  }
  if (body.result.exports_reconciliation?.deleted?.length) throw new Error("version_export_delete_rejected");
  return String(body.result.id);
}
async function deployVersion(env, token, versionId, message) {
  const response = await cfFetch(env, token, "/workers/scripts/" + TARGET_WORKER + "/deployments", {
    method:"POST",
    body:JSON.stringify({
      strategy:"percentage",
      versions:[{percentage:100,version_id:versionId}],
      annotations:{"workers/message":message}
    }),
  });
  const body = await response.json().catch(()=>({}));
  if (!response.ok || body?.success !== true) throw new Error("deployment_create_rejected_" + response.status);
}
async function verifyLive(env, manifest) {
  const health = await fetch(brokerOrigin(env) + "/healthz", {headers:{"cache-control":"no-cache"}});
  if (!health.ok || (await health.json()).ok !== true) throw new Error("postdeploy_health_rejected");
  const key = await fetch(brokerOrigin(env) + "/v1/public-key", {headers:{"cache-control":"no-cache"}});
  if (!key.ok) throw new Error("postdeploy_key_mismatch");
  let observed;
  try { observed = await verifiedBrokerKeyId(await key.json()); }
  catch { throw new Error("postdeploy_key_mismatch"); }
  if (observed !== manifest.expected_broker_key_id) throw new Error("postdeploy_key_mismatch");
}
export class MaintenanceLedger {
  constructor(state) { this.state = state; }
  async fetch(request) {
    const url = new URL(request.url);
    // One target lock; immutable request-indexed reviews/terminals survive
    // successful cycles. Failures retain the target lock for reconciliation.
    const idOK=(id,kind)=>new RegExp("^pisig-"+kind+"-[a-f0-9]{32}$").test(id||"");
    const digestOK=x=>/^[a-f0-9]{64}$/.test(x||"");
    if(request.method==="GET"&&["/pi-signer-stage-receipt","/pi-signer-promote-receipt"].includes(url.pathname)){
      const kind=url.pathname.includes("promote")?"promote":"stage";
      const id=url.searchParams.get("request_id");
      if(!idOK(id,kind))return json({error:"invalid"},400);
      const review=await this.state.storage.get("pi_signer_review:"+id);
      const receipt=await this.state.storage.get("pi_signer_terminal:"+id);
      if(!review||receipt?.request_id!==id)return json({error:"not_found"},404);
      return json({review_sha256:review.review_sha256,receipt});
    }
    if(request.method==="POST"&&url.pathname==="/pi-signer-stage-reserve"){
      const body=await request.json().catch(()=>null);
      if(!idOK(body?.request_id,"stage")||!digestOK(body?.review_sha256))return json({error:"invalid"},400);
      const accepted=await this.state.storage.transaction(async txn=>{
        if(await txn.get("pi_signer_stage_reservation")||await txn.get("pi_signer_review:"+body.request_id))return false;
        await txn.put("pi_signer_stage_reservation",body.request_id);
        await txn.put("pi_signer_review:"+body.request_id,{review_sha256:body.review_sha256});
        return true;
      });
      return accepted?json({ok:true}):json({error:"held"},409);
    }
    if(request.method==="POST"&&url.pathname==="/pi-signer-stage-terminal"){
      const body=await request.json().catch(()=>null);
      if(!idOK(body?.request_id,"stage")||body?.schema!=="commandcenter.neutral.pi_signer_stage_receipt.v1"
        ||body.secret_material_included!==false||body.traffic_promoted!==false||body.root_authority_granted!==false
        ||!["STAGED_PROVIDER_METADATA_VERIFIED_NOT_PROMOTED","INDETERMINATE_RECONCILE_NO_REPLAY","HELD_PREUPLOAD_NO_REPLAY"].includes(body.status))return json({error:"invalid"},400);
      const accepted=await this.state.storage.transaction(async txn=>{
        const prior=await txn.get("pi_signer_stage_reservation");
        if(prior!==body.request_id||await txn.get("pi_signer_terminal:"+body.request_id))return false;
        await txn.put("pi_signer_terminal:"+body.request_id,body);return true;
      });
      return accepted?json({ok:true}):json({error:"held"},409);
    }
    if(request.method==="POST"&&url.pathname==="/pi-signer-promote-reserve"){
      const body=await request.json().catch(()=>null);
      if(!idOK(body?.request_id,"promote")||!idOK(body?.stage_request_id,"stage")
        ||!digestOK(body?.review_sha256)||!digestOK(body?.stage_receipt_sha256))return json({error:"invalid"},400);
      const stage=await this.state.storage.get("pi_signer_terminal:"+body.stage_request_id);
      if(stage?.status!=="STAGED_PROVIDER_METADATA_VERIFIED_NOT_PROMOTED"
        ||await sha256Hex(canonical(stage))!==body.stage_receipt_sha256)return json({error:"invalid_stage"},409);
      const accepted=await this.state.storage.transaction(async txn=>{
        if(await txn.get("pi_signer_stage_reservation")!==body.stage_request_id
          ||await txn.get("pi_signer_promote_reservation")||await txn.get("pi_signer_review:"+body.request_id))return false;
        await txn.put("pi_signer_promote_reservation",body.request_id);
        await txn.put("pi_signer_review:"+body.request_id,{review_sha256:body.review_sha256,stage_request_id:body.stage_request_id});
        return true;
      });
      return accepted?json({ok:true}):json({error:"held"},409);
    }
    if(request.method==="POST"&&url.pathname==="/pi-signer-promote-terminal"){
      const body=await request.json().catch(()=>null);
      if(!idOK(body?.request_id,"promote")||!idOK(body?.stage_request_id,"stage")
        ||body?.schema!=="commandcenter.neutral.pi_signer_promotion_receipt.v1"
        ||body.secret_material_included!==false||body.root_authority_granted!==false
        ||!["PROMOTED_PROVIDER_AND_PRIVATE_IDENTITY_VERIFIED","HELD_PREPROMOTION_NO_REPLAY",
          "INDETERMINATE_RECONCILE_NO_REPLAY","ROLLED_BACK_VERIFIED_RECONCILIATION_HELD","PREDECESSOR_VERIFIED_RECONCILIATION_HELD"].includes(body.status))return json({error:"invalid"},400);
      const success=body.status==="PROMOTED_PROVIDER_AND_PRIVATE_IDENTITY_VERIFIED";
      if(success!==body.traffic_promoted||success!==body.provider_private_identity_verified
        ||success!==body.anonymous_denial_verified)return json({error:"invalid"},400);
      const accepted=await this.state.storage.transaction(async txn=>{
        const stage=await txn.get("pi_signer_terminal:"+body.stage_request_id);
        if(await txn.get("pi_signer_stage_reservation")!==body.stage_request_id
          ||await txn.get("pi_signer_promote_reservation")!==body.request_id
          ||await txn.get("pi_signer_terminal:"+body.request_id)
          ||stage?.source_sha!==body.source_sha||stage.package_sha256!==body.package_sha256
          ||stage.previous_version!==body.previous_version||stage.staged_version!==body.staged_version
          ||success&&body.active_version!==stage.staged_version)return false;
        await txn.put("pi_signer_terminal:"+body.request_id,body);
        // Release ONLY a verified success. No public unlock, failure retry or
        // deleting failed-stage evidence; prior request IDs remain consumed.
        if(success){
          await txn.delete("pi_signer_stage_reservation");
          await txn.delete("pi_signer_promote_reservation");
        }
        return true;
      });
      return accepted?json({ok:true}):json({error:"held"},409);
    }
    if (request.method !== "POST" || url.pathname !== "/consume") return json({error:"not_found"},404);
    const body = await request.json().catch(()=>null);
    const id = String(body?.maintenance_id || "");
    if (!/^[A-Za-z0-9_-]{16,128}$/.test(id)) return json({error:"id_rejected"},400);
    const accepted = await this.state.storage.transaction(async txn => {
      if (await txn.get("consumed")) return false;
      await txn.put("consumed",{maintenance_id:id,consumed_at:Date.now()});
      return true;
    });
    return accepted ? json({ok:true}) : json({error:"already_consumed"},409);
  }
}
async function maintainManifest(wrapper, env) {
  if (!env.MAINTENANCE_LEDGER) throw new Error("maintenance_ledger_unconfigured");
  if (!env.MAINTENANCE_AUTHORITY) throw new Error("maintenance_authority_binding_unconfigured");
  if (!env.BROKER_EDITOR_TOKEN || typeof env.BROKER_EDITOR_TOKEN.get !== "function") throw new Error("broker_editor_binding_unconfigured");
  if (!env.CLOUDFLARE_ACCOUNT_ID) throw new Error("cloudflare_account_unconfigured");
  if (String(env.CLOUDFLARE_ACCOUNT_ID) !== EXPECTED_NEUTRAL_ACCOUNT_ID) {
    throw new Error("neutral_cloudflare_account_mismatch");
  }
  if (!wrapper || typeof wrapper !== "object") throw new Error("request_rejected");
  const manifest = await verifyManifest(env, wrapper);
  // Resolve every non-mutating precondition BEFORE consuming the unique
  // independently signed manifest. A stale version, missing token, or bad
  // immutable source must not burn authorization without any deployment.
  const token = await env.BROKER_EDITOR_TOKEN.get();
  if (!token) throw new Error("broker_editor_token_unavailable");
  const current = await activeVersion(env, token);
  if (current !== manifest.expected_current_version) throw new Error("current_version_mismatch");
  const workerId = await brokerWorkerIdentity(env, token);
  const bindingPlan = await approvedBrokerBindings(env, token, workerId, current);
  const contents = await fetchCandidate(manifest);

  // The only authoritative mutation boundary begins here. Consume the
  // one-shot manifest before version upload; retries after this point require
  // a NEW signed approval, never reusing stale authorization.
  const id = env.MAINTENANCE_LEDGER.idFromName(manifest.maintenance_id);
  const consume = await env.MAINTENANCE_LEDGER.get(id).fetch("https://maintenance-ledger/consume", {
    method:"POST", headers:{"content-type":"application/json"},
    body:JSON.stringify({maintenance_id:manifest.maintenance_id})
  });
  if (!consume.ok) throw new Error("maintenance_replay_rejected");

  let newVersion = null, promotionAttempted = false;
  try {
    // Separate authorized changes can race a candidate fetch or upload.
    // Refuse to overwrite an unexpectedly active version. These checks
    // are after one-time consumption, so a race requires fresh approval.
    if (await activeVersion(env, token) !== current) {
      throw new Error("preupload_version_mismatch");
    }
    newVersion = await uploadVersion(env, token, manifest, contents, workerId, bindingPlan);
    if (await activeVersion(env, token) !== current) {
      throw new Error("prepromotion_version_mismatch");
    }
    // Important: the HTTP POST can mutate Cloudflare successfully and THEN
    // return an error/timeout. Mark the attempt BEFORE calling it.
    promotionAttempted = true;
    await deployVersion(env, token, newVersion, "reference broker maintenance promote");
    if (await activeVersion(env, token) !== newVersion) {
      throw new Error("postdeploy_version_mismatch");
    }
    await verifyLive(env, manifest);
    return json({
      ok:true, schema:"reference-release-maintenance-receipt-v1",
      maintenance_id:manifest.maintenance_id, source_sha:manifest.candidate_source_sha,
      previous_version:current, deployed_version:newVersion,
      rollback_performed:false, secret_material_included:false
    });
  } catch (error) {
    if (promotionAttempted) {
      // Reconcile ambiguous deploy POST outcomes before attempting rollback.
      // Never clobber a third-party/unexpected version via stale approval.
      let observed;
      try { observed = await activeVersion(env, token); }
      catch { throw new Error("maintenance_rollback_state_unavailable"); }
      if (observed !== current && observed !== newVersion) {
        throw new Error("maintenance_unexpected_active_version");
      }
      if (observed === newVersion) {
        try {
          await deployVersion(env, token, manifest.rollback_version, "reference broker automatic rollback");
          if (await activeVersion(env, token) !== current) {
            throw new Error("rollback_version_mismatch");
          }
        } catch {
          throw new Error("maintenance_failed_and_rollback_failed");
        }
      }
      // Restoring the EXACT deployed version can be proved independently
      // even if the prior broker was PRESEAL (no healthy signer yet).
      // Never misreport rollback as a successfully sealed live broker.
    }
    throw error;
  }
}
export default class ReferenceReleaseMaintainer extends WorkerEntrypoint {
  async fetch() {
    return json({error:"not_found"}, 404);
  }

  async health() {
    return {
      ok:true,
      service:"reference-release-maintainer-v1",
      target_worker:TARGET_WORKER,
      public_ingress:false,
      github_deploy_authority:false,
      host_dependency:false,
    };
  }

  async brokerState() {
    if (!this.env.BROKER_EDITOR_TOKEN || typeof this.env.BROKER_EDITOR_TOKEN.get !== "function") {
      throw new Error("broker_editor_binding_unconfigured");
    }
    if (!this.env.CLOUDFLARE_ACCOUNT_ID) throw new Error("cloudflare_account_unconfigured");
    if (String(this.env.CLOUDFLARE_ACCOUNT_ID) !== EXPECTED_NEUTRAL_ACCOUNT_ID) {
      throw new Error("neutral_cloudflare_account_mismatch");
    }
    const token = await this.env.BROKER_EDITOR_TOKEN.get();
    if (!token) throw new Error("broker_editor_token_unavailable");
    return {
      ok: true,
      target_worker: TARGET_WORKER,
      version_id: await activeVersion(this.env, token),
      secret_material_included: false,
    };
  }

  // Read-only verification identity for independent PVE root owner enrollment.
  // Reuses the EXISTING authority publicKey() service-binding RPC and verifies
  // its point on-curve plus sha256 fingerprint before returning nonsecret bytes.
  // Available while signing is disabled; never reads BROKER_EDITOR_TOKEN or DO
  // private signing key, deploys a Worker, or stages a PVE root release.
  async pve7AuthorityPublicIdentity() {
    if (String(this.env?.CLOUDFLARE_ACCOUNT_ID || "") !== EXPECTED_NEUTRAL_ACCOUNT_ID) {
      throw new Error("neutral_cloudflare_account_mismatch");
    }
    if (!this.env.MAINTENANCE_AUTHORITY ||
        typeof this.env.MAINTENANCE_AUTHORITY.publicKey !== "function") {
      throw new Error("pve7_public_identity_binding_unconfigured");
    }
    const node = await this.env.MAINTENANCE_AUTHORITY.publicKey();
    let keyId;
    try { keyId = await verifiedBrokerKeyId(node); }
    catch { throw new Error("pve7_public_identity_rejected"); }
    return {
      schema:"commandcenter.pve7.authority_public_identity.v1",
      signer_worker:"reference-maintenance-authority-v1",
      key_id:keyId, public_b64:node.public_b64,
      private_key_exported:false,
    };
  }

  // Private, owner-gated bridge to the already installed maintenance authority.
  // This uses the EXISTING MAINTENANCE_AUTHORITY service binding, never the
  // broker-only Editor token, GitHub, public HTTP or a caller-owned request.
  // A separate approved PVE root ingress remains necessary downstream.
  async issuePve7OwnerPinnedGrant() {
    if (String(this.env?.PVE7_MAINTAINER_CALLER_ENABLED || "0") !== "1") {
      throw new Error("pve7_maintainer_caller_disabled");
    }
    if (String(this.env?.CLOUDFLARE_ACCOUNT_ID || "") !== EXPECTED_NEUTRAL_ACCOUNT_ID) {
      throw new Error("neutral_cloudflare_account_mismatch");
    }
    if (!this.env.MAINTENANCE_AUTHORITY ||
        typeof this.env.MAINTENANCE_AUTHORITY.issuePve7ApprovedGrant !== "function") {
      throw new Error("pve7_authority_binding_unconfigured");
    }
    return this.env.MAINTENANCE_AUTHORITY.issuePve7ApprovedGrant();
  }

  // Bound to an independently admitted fixed caller; not the Pi deployment queue.
  // Public fetch stays closed and this cannot update either controller.
  async readNeutralControllerDeployment(requestId) {
    return readNeutralControllerDeployment(this.env, requestId);
  }

  // Private service-binding RPCs, never public HTTP or broker-token reuse.
  async preparePiSignerDeployment(release) {
    return preparePiSigner(this.env,release);
  }
  async stagePiSignerDeployment(wrapper) {
    return stagePiSigner(this.env,wrapper);
  }
  async promotePiSignerDeployment(wrapper){
    return promotePiSigner(this.env,wrapper);
  }
  async readPiSignerStageReceipt(requestId){
    return this.readPiSignerDeploymentReceipt(requestId,"stage");
  }
  async readPiSignerPromoteReceipt(requestId){
    return this.readPiSignerDeploymentReceipt(requestId,"promote");
  }
  async readPiSignerDeploymentReceipt(requestId,kind){
    if(!["stage","promote"].includes(kind)||!new RegExp("^pisig-"+kind+"-[a-f0-9]{32}$").test(requestId||"")||!this.env.MAINTENANCE_LEDGER)
      throw Error("pi_signer_receipt_request_rejected");
    const ledger=this.env.MAINTENANCE_LEDGER.get(this.env.MAINTENANCE_LEDGER.idFromName("pi-signer-stage-v1"));
    const response=await ledger.fetch("https://maintenance-ledger/pi-signer-"+kind+"-receipt?request_id="+requestId);
    if(response.status===404)return null;
    if(!response.ok)throw Error("pi_signer_receipt_read_rejected");
    return response.json();
  }

  async maintain(wrapper) {
    return maintainManifest(wrapper, this.env);
  }
}
