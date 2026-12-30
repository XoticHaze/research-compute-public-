import { WorkerEntrypoint } from "cloudflare:workers";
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
const HARNESS_REF_PREFIX = SOURCE_REPOSITORY + "/.github/workflows/secure-compute-harness-v1.yml@";
const BROKER_CONFIG_PATH = "cloudflare/reference-release-broker/wrangler.jsonc";
function validateHarnessAlignment(alignment) {
  if (!alignment || typeof alignment !== "object"
      || Object.keys(alignment).sort().join(",") !== "config_sha256,from_sha,to_sha"
      || typeof alignment.from_sha !== "string" || typeof alignment.to_sha !== "string"
      || typeof alignment.config_sha256 !== "string"
      || !/^[0-9a-f]{40}$/.test(alignment.from_sha)
      || !/^[0-9a-f]{40}$/.test(alignment.to_sha)
      || alignment.from_sha === alignment.to_sha
      || !/^[0-9a-f]{64}$/.test(alignment.config_sha256)) {
    throw new Error("harness_alignment_rejected");
  }
}
async function loadHarnessConfig(sourceSha, toSha) {
  const url = "https://raw.githubusercontent.com/" + SOURCE_REPOSITORY + "/" +
    sourceSha + "/" + BROKER_CONFIG_PATH;
  const response = await fetch(url, {headers:{"cache-control":"no-cache"}});
  if (!response.ok) throw new Error("harness_config_unavailable");
  const text = await response.text();
  if (text.length > 16384) throw new Error("harness_config_rejected");
  let config;
  try { config = JSON.parse(text); } catch { throw new Error("harness_config_rejected"); }
  if (config?.name !== TARGET_WORKER || config?.vars?.ALLOWED_JOB_WORKFLOW_SHA !== toSha
      || config?.vars?.ALLOWED_JOB_WORKFLOW_REF !== HARNESS_REF_PREFIX + toSha
      || config?.vars?.MAX_ADMISSION_SECONDS !== "300"
      || config?.vars?.MAX_INTENT_SECONDS !== "259200") {
    throw new Error("harness_config_rejected");
  }
  return sha256Hex(text);
}

function harnessPair(bindings, sha) {
  return bindings.get("ALLOWED_JOB_WORKFLOW_SHA")?.type === "plain_text"
    && bindings.get("ALLOWED_JOB_WORKFLOW_SHA")?.text === sha
    && bindings.get("ALLOWED_JOB_WORKFLOW_REF")?.type === "plain_text"
    && bindings.get("ALLOWED_JOB_WORKFLOW_REF")?.text === HARNESS_REF_PREFIX + sha;
}
async function approvedBrokerBindings(env, token, workerId, current, manifest) {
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
  const inherited = required.map(name => ({type:"inherit", name, version_id:current}));
  const alignment = manifest.harness_alignment;
  if (Object.hasOwn(manifest, "harness_alignment")) {
    validateHarnessAlignment(alignment);
    if (!vault || !harnessPair(map, alignment.from_sha)
        || map.get("MAX_ADMISSION_SECONDS")?.text !== "300"
        || map.get("MAX_INTENT_SECONDS")?.text !== "259200"
        || !["GRANT_LEDGER","BROKER_SIGNER_VAULT"].every(name=>
          typeof map.get(name)?.namespace_id === "string" && map.get(name).namespace_id.length >= 8)) {
      throw new Error("harness_alignment_live_predecessor_rejected");
    }
    if (await loadHarnessConfig(manifest.candidate_source_sha, alignment.to_sha) !== alignment.config_sha256) {
      throw new Error("harness_alignment_config_digest_rejected");
    }
    // The exact signed SHA/REF pair is the ONLY permitted non-inherited
    // binding. Keep the existing verifier, limits, ledger, and signer vault.
    for (const [name,text] of [["ALLOWED_JOB_WORKFLOW_SHA",alignment.to_sha],
      ["ALLOWED_JOB_WORKFLOW_REF",HARNESS_REF_PREFIX + alignment.to_sha]]) {
      inherited[inherited.findIndex(x=>x.name===name)] = {type:"plain_text",name,text};
    }
  }
  return {vault, inherited, alignment, originalBindings:alignment ? map : null};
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
  const bindingPlan = await approvedBrokerBindings(env, token, workerId, current, manifest);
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
    if (bindingPlan.alignment) {
      const readback = await cfFetch(env, token, "/workers/workers/" + workerId + "/versions/" + newVersion);
      const node = await readback.json().catch(()=>({}));
      const rows = node?.result?.bindings || node?.result?.resources?.bindings;
      if (!readback.ok || node?.success !== true || node?.result?.id !== newVersion
          || !Array.isArray(rows) || rows.some(x=>!x || typeof x.name !== "string")
          || new Set(rows.map(x=>x.name)).size !== rows.length
          || !harnessPair(new Map(rows.map(x=>[x.name,x])), bindingPlan.alignment.to_sha)) {
        throw new Error("harness_alignment_uploaded_version_rejected");
      }
      const actual = new Map(rows.map(x=>[x.name,x]));
      const prior = bindingPlan.originalBindings;
      if (actual.size !== bindingPlan.inherited.length
          || bindingPlan.inherited.some(x=>!actual.has(x.name))
          || ["GRANT_LEDGER","BROKER_SIGNER_VAULT"].some(name=>
            actual.get(name)?.namespace_id !== prior.get(name)?.namespace_id
            || actual.get(name)?.class_name !== prior.get(name)?.class_name)
          || ["MAX_ADMISSION_SECONDS","MAX_INTENT_SECONDS","BROKER_SIGNER_MODE"].some(name=>
            actual.get(name)?.text !== prior.get(name)?.text)
          || actual.get("AUTHORITY_PUBLIC_B64")?.type !== prior.get("AUTHORITY_PUBLIC_B64")?.type) {
        throw new Error("harness_alignment_uploaded_binding_identity_rejected");
      }
    }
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
      rollback_performed:false, secret_material_included:false,
      ...(bindingPlan.alignment ? {harness_sha:bindingPlan.alignment.to_sha} : {})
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

  async maintain(wrapper) {
    return maintainManifest(wrapper, this.env);
  }
}
