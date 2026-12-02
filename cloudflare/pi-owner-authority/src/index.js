import { WorkerEntrypoint } from "cloudflare:workers";
import { scheduledRootPermit } from './scheduled_root_permit.js';
// Independently administered neutral-account Cloudflare ONLY Pi root authorization service.
// This script MUST NOT be deployed by GitHub-controlled Worker credentials.
// No private key is accepted from a request, repository, or caller.
import {
  PiOwnerApprovalState,
  canonicalPiJson,
  validatePiCloudRootReleaseApproval,
  validatePiCloudBotRejoinApproval,
  validatePiHistoryStorageConsent,
  publishPiStorageConsentGrant,
  readPiStorageConsentReceipt,
  publishPiOwnerGrant,
  readPiOwnerRootReceipt,
  publishPiRootReleaseGrant,
  readPiRootReleaseReceipt,
} from './pi_owner_approval.js';
export { PiOwnerApprovalState } from './pi_owner_approval.js';

const OWNER_ID = 'cc-pi4-owner-v1';
const SHA256 = /^[a-f0-9]{64}$/;
const MAX_BODY = 8192;
const encoder = new TextEncoder();

function response(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'private, no-store',
    'referrer-policy': 'no-referrer',
    'x-content-type-options': 'nosniff',
    'content-security-policy': "default-src 'none'",
  }});
}
function strict(v, fields) {
  if (!v || typeof v !== 'object' || Array.isArray(v)
      || Object.keys(v).length !== fields.length
      || !fields.every(k => Object.hasOwn(v,k))) throw Error('exact_fields_required');
}
function flag(value) { return value === '1'; }
function ownerAllowed(env,email) {
  const allowed=String(env.PI_OWNER_SIGNER_ALLOWED_EMAILS||'')
    .toLowerCase().split(',').map(x=>x.trim()).filter(Boolean);
  return allowed.length>0 && allowed.includes(email);
}
async function owner(request,env,ctx) {
  // 'ctx.access' is inserted only on *direct* Cloudflare Access authenticated
  // Worker invocations. Service bindings do NOT propagate owner identity.
  if (!ctx?.access || !String(env.PI_OWNER_ACCESS_AUD || '')
      || ctx.access.aud !== env.PI_OWNER_ACCESS_AUD) throw Error('cloudflare_access_required');
  const identity=await ctx.access.getIdentity();
  const email=String(identity?.email||'').trim().toLowerCase();
  if (!email || !ownerAllowed(env,email)) throw Error('pi_owner_email_not_admitted');
  return {email,sub:'cf-access-authenticated:'+email};
}
function requireBrowser(request) {
  const url=new URL(request.url);
  const origin=request.headers.get('origin');
  const site=request.headers.get('sec-fetch-site');
  const contentType=request.headers.get('content-type')||'';
  if (origin!==url.origin || (site && site!=='same-origin')
      || !/^application\/json(?:\s*;\s*charset\s*=\s*utf-8)?$/i.test(contentType))
    throw Error('same_origin_json_required');
}
async function body(request) {
  const raw=await request.text();
  if (encoder.encode(raw).length>MAX_BODY) throw Error('request_oversized');
  const parsed=JSON.parse(raw);
  if (parsed===null || typeof parsed!=='object' || Array.isArray(parsed)) {
    throw Error('request_object_required');
  }
  return parsed;
}
function signer(env) {
  if (!env.PI_OWNER_APPROVER) throw Error('protected_signer_binding_missing');
  return env.PI_OWNER_APPROVER.get(env.PI_OWNER_APPROVER.idFromName(OWNER_ID));
}
async function doRequest(env,method,path,payload) {
  const init={method};
  if (method==='POST') {
    init.headers={'content-type':'application/json'};
    init.body=canonicalPiJson(payload);
  }
  const raw=await signer(env).fetch(new Request('https://pi-owner.internal'+path,init));
  const data=await raw.json();
  if (!raw.ok) throw Error(String(data?.error||'pi_owner_signer_rejected'));
  return data;
}
async function status(env) {
  const raw=await doRequest(env,'GET','/status');
  return {
    schema:'commandcenter.pi.cloudflare_primary_signer_status.v1',
    initialized:raw.initialized===true,
    enrolled:raw.enrolled===true,
    public_key_sha256:typeof raw.public_key_sha256==='string'?raw.public_key_sha256:null,
    // Public trust anchor only; the status endpoint already requires Access.
    // Recover the existing key without rotation if initial response was lost.
    public_key_pem:typeof raw.public_key_pem==='string'?raw.public_key_pem:null,
    scheduled_root_enabled:flag(env.PI_OWNER_SCHEDULED_ROOT_ENABLED),
    independent_release_issuer_configured:raw.independent_release_issuer_configured===true,
    independent_release_issuer_fingerprint:raw.independent_release_issuer_fingerprint||null,
    issuer_owner_enrollment_enabled:raw.issuer_owner_enrollment_enabled===true,
    bootstrap_permit_configured:Boolean(env.PI_OWNER_SCHEDULED_ROOT_PERMIT),
    queue_configured:Boolean(env.PI_OWNER_QUEUE_GITHUB_TOKEN),
    root_public_fingerprint_configured:SHA256.test(String(env.PI_OWNER_ENROLLED_PUB_SHA256||'')),
    isolated_cloudflare_signer_enabled:flag(env.PI_OWNER_SIGNER_ENABLED),
    first_issue_enabled:flag(env.PI_OWNER_FIRST_ISSUE_ENABLED),
    root_enroll_enabled:flag(env.PI_OWNER_FIRST_ENROLL_ENABLED),
    normal_release_enabled:flag(env.PI_OWNER_NORMAL_RELEASE_ENABLED),
    bot_rejoin_enabled:flag(env.PI_OWNER_BOT_REJOIN_ENABLED),
    history_storage_enabled:flag(env.PI_OWNER_HISTORY_STORAGE_ENABLED),
  };
}
function unsignedGrant(request) {
  return {
    schema:'commandcenter.pi.release_request_approval.v1',
    request_id:request.request_id,
    source_sha:request.source_sha,
    expected_release:request.expected_release,
    expires_at:request.expires_at,
  };
}

function unsignedHistoryStorageGrant(request) {
  return {
    schema:'commandcenter.pi.history_storage_grant.v1',
    node_id:'cc-pi4',
    request_id:request.request_id,
    action:request.action,
    expected_release:request.expected_release,
    helper_git_blob:request.helper_git_blob,
    scope:'LOSSLESS_IDENTICAL_27A_27B_ONLY',
    created_at:request.created_at,
    expires_at:request.expires_at,
  };
}

function unsignedRejoinGrant(request) {
  return {
    schema:'commandcenter.pi.bot_rejoin_approval.v1',
    request_id:request.request_id,
    source_sha:request.source_sha,
    image_ref:request.image_ref,
    client_id:request.client_id,
    inspect_client_id:request.inspect_client_id,
    artifact_manifest_blob_sha:request.artifact_manifest_blob_sha,
    expected_release:request.expected_release,
    expires_at:request.expires_at,
    acknowledge_exact_existing_bot_restart:true,
    gateway_restart_forbidden:true,
    new_live_authority_granted:false,
  };
}
async function readPendingHistoryStorage(env) {
  // This proposal is NONEXECUTING, read from exactly one existing CC inbox path.
  const token=String(env.PI_OWNER_QUEUE_GITHUB_TOKEN||'');
  if(token.length<20) throw Error('pi_owner_queue_credential_missing');
  const remote=await fetch('https://api.github.com/repos/XoticHaze/CommandCenter-gate-control/'
    +'contents/pi-node/storage-consent-proposal.json?ref=pi-node-inbox',
    {headers:{authorization:'Bearer '+token,accept:'application/vnd.github+json',
       'x-github-api-version':'2022-11-28'},redirect:'manual'});
  if(!remote.ok) throw Error('pi_owner_storage_proposal_unavailable');
  const file=await remote.json();
  if(!/^[a-f0-9]{40}$/.test(String(file?.sha||''))
      || file.encoding!=='base64'||!Number.isInteger(file.size)
      || file.size<1||file.size>2048||typeof file.content!=='string'){
    throw Error('pi_owner_storage_proposal_invalid');
  }
  const raw=atob(file.content.replace(/\s/g,''));
  if(raw.length>2048) throw Error('pi_owner_storage_proposal_oversize');
  const request=JSON.parse(raw);
  await validatePiHistoryStorageConsent(unsignedHistoryStorageGrant(request),request);
  return {schema:'commandcenter.pi.history_storage_proposal.v1',
    request,review_only:true,cloudflare_signature_issued:false,
    root_consent_installed:false};
}

async function readPendingBotRejoin(env) {
  const token=String(env.PI_OWNER_QUEUE_GITHUB_TOKEN||'');
  if(token.length<20) throw Error('pi_owner_queue_credential_missing');
  const remote=await fetch(
    'https://api.github.com/repos/XoticHaze/CommandCenter-gate-control/'
      +'contents/pi-node/bot-rejoin-proposal.json?ref=pi-node-inbox',
    {headers:{authorization:'Bearer '+token,accept:'application/vnd.github+json',
      'x-github-api-version':'2022-11-28','user-agent':'commandcenter-pi-owner-authority-v1'},redirect:'manual'});
  if(!remote.ok) throw Error('pi_owner_pending_rejoin_unavailable');
  const file=await remote.json();
  if(!/^[a-f0-9]{40}$/.test(String(file?.sha||''))
      || file.encoding!=='base64' || !Number.isInteger(file.size)
      || file.size<1 || file.size>4096
      || typeof file.content!=='string') throw Error('pi_owner_pending_rejoin_invalid');
  const raw=atob(file.content.replace(/\s/g,''));
  if(raw.length>4096) throw Error('pi_owner_pending_rejoin_oversize');
  const request=JSON.parse(raw);
  await validatePiCloudBotRejoinApproval(unsignedRejoinGrant(request),request);
  return {schema:'commandcenter.pi.pending_bot_rejoin_review.v1',
    request,review_only:true,cloudflare_signature_issued:false};
}
async function readIndependentPermit(env) {
  const token=String(env.PI_OWNER_QUEUE_GITHUB_TOKEN||'');
  if(token.length<20) throw Error('pi_owner_queue_credential_missing');
  const url='https://api.github.com/repos/XoticHaze/CommandCenter-gate-control/contents/pi-node/root-release-permit.json?ref=pi-node-inbox';
  const remote=await fetch(url,{headers:{authorization:'Bearer '+token,accept:'application/vnd.github+json',
    'x-github-api-version':'2022-11-28','user-agent':'commandcenter-pi-owner-authority-v1'},redirect:'manual'});
  if(!remote.ok) throw Error('independent_permit_unavailable');
  const file=await remote.json();
  if(!/^[a-f0-9]{40}$/.test(String(file?.sha||''))||file.encoding!=='base64'
      ||!Number.isInteger(file.size)||file.size<1||file.size>2048||typeof file.content!=='string')
    throw Error('independent_permit_file_invalid');
  const raw=atob(file.content.replace(/\s/g,''));
  if(raw.length>2048||raw.length!==file.size) throw Error('independent_permit_file_invalid');
  return JSON.parse(raw);
}
async function readPendingCCRootRelease(env) {
  // Fixed private Git transport, not arbitrary repository/path/URL input.
  // The owner sees the current pending proposal and must explicitly review it.
  const token=String(env.PI_OWNER_QUEUE_GITHUB_TOKEN||'');
  if(token.length<20) throw Error('pi_owner_queue_credential_missing');
  const url='https://api.github.com/repos/XoticHaze/CommandCenter-gate-control/'
    +'contents/pi-node/root-release-proposal.json?ref=pi-node-inbox';
  const remote=await fetch(url,{
    headers:{authorization:'Bearer '+token,accept:'application/vnd.github+json',
      'x-github-api-version':'2022-11-28','user-agent':'commandcenter-pi-owner-authority-v1'},redirect:'manual',
  });
  if(!remote.ok) throw Error('pi_owner_pending_release_unavailable');
  const file=await remote.json();
  if(!/^[a-f0-9]{40}$/.test(String(file?.sha||''))
      || file.encoding!=='base64'
      || !Number.isInteger(file.size) || file.size<1 || file.size>4096
      || typeof file.content!=='string') throw Error('pi_owner_pending_release_invalid');
  const raw=atob(file.content.replace(/\s/g,''));
  if(raw.length>4096) throw Error('pi_owner_pending_release_oversized');
  const request=JSON.parse(raw);
  await validatePiCloudRootReleaseApproval(unsignedGrant(request),request);
  return {schema:'commandcenter.pi.pending_root_review.v1',
    request,review_only:true,cloudflare_signature_issued:false};
}
const page=`<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Pi Control · Protected approval</title>
<style>body{font:16px system-ui;margin:2rem auto;max-width:62rem;padding:1rem;background:#101822;color:#e8f1ff}
section{border:1px solid #455872;border-radius:10px;padding:1rem;margin:1rem 0}
textarea,input{box-sizing:border-box;width:100%;padding:.6rem;color:#fff;background:#192a3c;border:1px solid #8ba5c9}
textarea{height:9rem}button{margin:.5rem 0;padding:.7rem 1rem}
pre{white-space:pre-wrap;overflow-wrap:anywhere}small{color:#aebed0}button:disabled{opacity:.45;cursor:not-allowed}textarea[readonly]{opacity:.9}summary{cursor:pointer;font-weight:600;padding:.5rem 0}#advanced-setup{margin:1.5rem 0;color:#aebed0}#advanced-setup section{color:#e8f1ff} .summary{white-space:pre-wrap;overflow-wrap:anywhere;border-left:3px solid #8ba5c9;padding:.7rem;background:#172536}</style></head><body>
<h1>Pi Control</h1>
<p>Load the current proposal, review its exact details, then approve. The existing Cloudflare signer handles signing and dispatch; Pi root verifies and reports the native result. No recurring token or key entry.</p>
<section><h2>Connection and approval status</h2><p class="summary" id="readiness-summary" role="status">Checking readiness</p><p class="summary" id="issuer-summary" role="status">Checking scheduled approval status</p><button id="refresh">Refresh status</button><details><summary>Technical readiness details</summary><pre id="status"></pre></details></section>
<section id="routine-approval"><h2>Approve deployment</h2>
<button id="load-proposal">Load deployment proposal</button>
<p class="summary" id="root-summary" role="status">No verified proposal loaded</p><details open><summary>Exact proposal JSON</summary><textarea id="request" aria-label="Exact root release proposal JSON" spellcheck="false" readonly></textarea></details>
<p><label><input id="approved" type="checkbox" style="width:auto">
I reviewed this exact source SHA, installed predecessor, expiry and request ID.</label></p>
<button id="approve" disabled>Approve and dispatch</button>
<label>Request ID for receipt</label><input id="rid"><button id="receipt">Check root receipt</button>
<pre id="result" role="status"></pre></section>
<section><h2>Bot-only namespace rejoin (no Gateway restart)</h2>
<p>The Pi already has a bounded rejoin operation. This signs only the exact existing
bot restart, retains the image, mounts and Gateway, and grants no live-order authority.</p>
<button id="load-rejoin">Load current CC bot rejoin proposal</button>
<p class="summary" id="rejoin-summary" role="status">No verified proposal loaded</p><details open><summary>Exact BOT proposal JSON</summary><textarea id="rejoin-request" aria-label="Exact BOT rejoin proposal JSON" spellcheck="false" readonly></textarea></details>
<p><label><input id="rejoin-approved" type="checkbox" style="width:auto">
I approve only this exact existing bot restart, not Gateway restart or trading authority.</label></p>
<button id="approve-rejoin" disabled>Sign and dispatch bot-only rejoin once</button>
<label>Rejoin request ID for receipt</label><input id="rejoin-rid">
<button id="rejoin-receipt">Check bot rejoin receipt</button>
<pre id="rejoin-result" role="status"></pre></section>

<section><h2>Lossless history storage consent (separately owner-approved)</h2>
<p>Exact apply or revoke of identical 14TH27A/27B history-maintenance consent; no immediate sweep, protected release or live trading. Revocation stops new batches, but does not interrupt an already admitted batch. Disabled unless independently enabled.</p>
<button id="load-storage">Load non-executing consent proposal</button>
<p class="summary" id="storage-summary" role="status">No verified proposal loaded</p><details open><summary>Exact storage consent JSON</summary><textarea id="storage-request" aria-label="Exact storage consent proposal JSON" spellcheck="false" readonly></textarea></details>
<p><label><input id="storage-approved" type="checkbox" style="width:auto"> I approve this exact apply or revoke action, installed release, helper, lossless scope and expiry.</label></p>
<button id="approve-storage" disabled>Sign and dispatch exact history consent action</button>
<label>Storage request ID</label><input id="storage-rid">
<button id="storage-receipt">Check root consent receipt</button>
<pre id="storage-result" role="status"></pre></section>
<section><h2>Execution history</h2><p>Last 40 observations in this open page only. No stored credentials, signatures or request payloads. Signed dispatch and native terminal receipts are separate; reload clears this view.</p><pre id="execution-history" role="log" aria-live="polite">No execution observations in this page.</pre></section>
<details id="advanced-setup"><summary>Advanced administration and recovery</summary><p>Existing installations do not need these controls for routine approval. Use only for independently authorized first-time setup, enrollment or issuer maintenance.</p><section><h2>One-time owner initialization</h2>
<p><small>Only when independently approved and first issuance is enabled by Cloudflare admin.</small></p>
<label>Owner activation code (not saved)</label><input id="activation" type="password" autocomplete="off">
<button id="initialize" disabled>Issue initial Cloudflare Ed25519 key</button><pre id="initialize-result" role="status"></pre></section>
<section><h2>One-time public-key enrollment acknowledgement</h2>
<p><small>Only after independent root-side PEM fingerprint verification.</small></p>
<label>Pi-verified public SPKI SHA-256</label><input id="key-fp">
<label>Activation code</label><input id="enroll-code" type="password" autocomplete="off">
<button id="enroll" disabled>Acknowledge verified root enrollment</button><pre id="enroll-result" role="status"></pre></section>
<section><h2>Independent machine issuer admission</h2>
<p>One-time enrollment of a separately operated, reviewed release issuer. Public key only. Do not enter private keys or accept a key supplied by a Git proposal. Revocation stops subsequent issuance; a previously issued permit may remain valid until expiry.</p>
<label>Independently verified issuer SPKI (base64)</label><input id="issuer-spki" autocomplete="off">
<label>Independently verified SHA-256 fingerprint</label><input id="issuer-fp" autocomplete="off">
<p><label><input id="issuer-confirm" type="checkbox" style="width:auto">I independently verified the issuer identity, protected key custody and review scope.</label></p>
<button id="issuer-admit" disabled>Admit exact issuer</button>
<p><label><input id="issuer-revoke-confirm" type="checkbox" style="width:auto">Revoke the exact fingerprint above.</label></p>
<button id="issuer-revoke" disabled>Revoke issuer</button><pre id="issuer-result"></pre></section>
</details>
<script src="/owner.js" defer></script></body></html>`;
const client=String.raw`(function ownerClient(document,fetch,now,schedule){
  const $=id=>document.getElementById(id);
  function classifyError(e){
    const code=String(e?.message||e);
    if(/not_fresh|expired_or_overlong|proposal_expired/.test(code))return "Not fresh: expired or outside the allowed time window";
    if(/not_admitted|access_denied|protected_owner_action_denied|trust_anchor_not_activated|enrollment_required|HTTP (401|403)\b/.test(code))return "Authorization not admitted";
    if(/occupied_or_replay/.test(code))return "Queue occupied or replay prevented";
    if(/write_failed|write_unverified|readback_mismatch|dispatch_response_unverified|dispatch_response_identity_mismatch/.test(code))return "Dispatch unverified: check the exact receipt before retrying";
    if(/receipt_response_identity_mismatch/.test(code))return "Receipt response identity mismatch";
    if(/unavailable|HTTP|network|fetch/i.test(code))return "Read or transport unavailable";
    if(/review required|confirmation_required/i.test(code))return "Explicit owner review required";
    return "Request rejected or invalid";
  }
  function resultLabel(obj){
    if(obj?.root_receipt_verified===true){
      if(obj.status==="passed")return "Native receipt passed (independent live readback is separate)";
      if(obj.status==="failed")return "Native execution failed";
      if(obj.status==="indeterminate")return "Native execution indeterminate";
    }
    if(obj?.status==="PENDING"&&obj.root_receipt_verified===false)return "No verified native terminal receipt yet";
    if(obj?.cloudflare_signature_issued===true&&obj.root_execution_verified===false)return "Signed and dispatched; native execution not verified";
    if(obj?.review_only===true&&obj.cloudflare_signature_issued===false)return "Proposal loaded for review; no signature issued";
    return "Response received; no native execution claim";
  }
  async function api(path,doc){
    const opt=doc===undefined?{}:{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(doc)};
    const res=await fetch("/api/"+path,{...opt,credentials:"same-origin"});
    let obj;try{obj=await res.json()}catch{throw Error("HTTP "+res.status+" (unreadable response)")}
    if(!res.ok)throw Error(obj.error||"HTTP "+res.status);
    return obj;
  }
  function result(id,obj){$(id).textContent=resultLabel(obj)+"\n"+JSON.stringify(obj,null,2)}
  function failure(id,e){$(id).textContent=classifyError(e)+"\n"+String(e?.message||e)}
  const executionHistory=[];
  function observe(l,id,stage,label){
    executionHistory.unshift([new Date(now()).toISOString(),l.endpoint,id,stage,label].join(" | "));
    if(executionHistory.length>40)executionHistory.pop();
    $("execution-history").textContent=executionHistory.join("\n");
  }
  let readiness=null,readinessGeneration=0,issuerBusy=false;
  const lanes=[
    {load:"load-proposal",proposal:"proposal",input:"request",confirm:"approved",approve:"approve",endpoint:"approve-root",approval:"approve_exact_release",rid:"rid",receipt:"receipt",result:"result",summary:"root-summary",flag:"normal_release_enabled"},
    {load:"load-rejoin",proposal:"rejoin-proposal",input:"rejoin-request",confirm:"rejoin-approved",approve:"approve-rejoin",endpoint:"approve-rejoin",approval:"approve_exact_bot_rejoin",rid:"rejoin-rid",receipt:"rejoin-receipt",result:"rejoin-result",summary:"rejoin-summary",flag:"bot_rejoin_enabled"},
    {load:"load-storage",proposal:"storage-proposal",input:"storage-request",confirm:"storage-approved",approve:"approve-storage",endpoint:"approve-storage",approval:"approve_exact_storage_consent",rid:"storage-rid",receipt:"storage-receipt",result:"storage-result",summary:"storage-summary",flag:"history_storage_enabled"},
  ];
  function isFresh(l){return l.request!==null&&Number.isFinite(Date.parse(l.request.expires_at))&&Date.parse(l.request.expires_at)>now()}
  function ready(l){return readiness?.initialized===true&&readiness?.enrolled===true&&readiness?.queue_configured===true&&readiness?.root_public_fingerprint_configured===true&&readiness?.isolated_cloudflare_signer_enabled===true&&readiness?.[l.flag]===true}
  function render(l){
    const fresh=isFresh(l),admitted=ready(l);
    if(!fresh||!admitted)$(l.confirm).checked=false;
    $(l.confirm).disabled=l.busy||!fresh||!admitted;
    $(l.approve).disabled=l.busy||!fresh||!admitted||!$(l.confirm).checked;
    $(l.load).disabled=l.busy;
    $(l.receipt).disabled=l.busy;
    const p=l.request;
    $(l.summary).textContent=p?
      (fresh?(admitted?"Ready for exact owner review":"Proposal loaded; signing not ready"):"Expired; load a new proposal")+
      "\nRequest: "+p.request_id+"\nAction: "+p.action+"\nPredecessor: "+p.expected_release+
      "\nExpires (UTC): "+p.expires_at+"\n"+(p.source_sha?"Source: "+p.source_sha:p.helper_git_blob?"Helper: "+p.helper_git_blob:"")
      :(l.message||"No verified proposal loaded");
  }
  function clear(l,message){
    l.request=null;l.message=message;$(l.input).value="";$(l.confirm).checked=false;render(l);
  }
  async function run(l,fn){
    if(l.busy)return;
    l.busy=true;render(l);
    try{await fn()}catch(e){failure(l.result,e)}finally{l.busy=false;render(l)}
  }
  async function load(l){
    return run(l,async()=>{
      clear(l,"Loading current proposal");
      try{
        const p=await api(l.proposal);
        if(p.review_only!==true||p.cloudflare_signature_issued!==false||!p.request||typeof p.request.request_id!=="string")throw Error("proposal_shape_invalid");
        l.request=JSON.parse(JSON.stringify(p.request));
        $(l.input).value=JSON.stringify(l.request,null,2);
        $(l.rid).value=l.request.request_id;
        result(l.result,p);
      }catch(e){clear(l,classifyError(e));throw e}
    });
  }
  async function submit(l){
    if(l.busy||!isFresh(l)||!ready(l)||!$(l.confirm).checked){$(l.confirm).checked=false;render(l);return}
    const request=l.request;
    // Consume the reviewed UI snapshot. Reload and explicitly review before any new attempt.
    return run(l,async()=>{
      $(l.rid).value=request.request_id;
      clear(l,"Review consumed; use the same request ID to check the native receipt");
      try{
        const obj=await api(l.endpoint,{request,[l.approval]:true});
        if(obj?.request_id!==request.request_id)throw Error("dispatch_response_identity_mismatch");
        if(obj.cloudflare_signature_issued!==true||obj.root_execution_verified!==false)throw Error("dispatch_response_unverified");
        observe(l,request.request_id,"SIGNED DISPATCH",resultLabel(obj));
        result(l.result,obj);
      }catch(e){
        observe(l,request.request_id,"DISPATCH NOT VERIFIED",classifyError(e));
        throw e;
      }
    });
  }
  async function receipt(l){
    return run(l,async()=>{
      const id=$(l.rid).value.trim();
      if(!id)throw Error("Enter a request ID for receipt");
      try{
        const obj=await api(l.receipt+"?request_id="+encodeURIComponent(id));
        if(obj?.request_id!==id)throw Error("receipt_response_identity_mismatch");
        const stage=obj.root_receipt_verified===true&&["passed","failed","indeterminate"].includes(obj.status)?"NATIVE TERMINAL":
          obj.root_receipt_verified===false&&obj.status==="PENDING"?"NATIVE PENDING":"RECEIPT NOT VERIFIED";
        observe(l,id,stage,resultLabel(obj));
        result(l.result,obj);
      }catch(e){
        observe(l,id,"RECEIPT NOT VERIFIED",classifyError(e));
        throw e;
      }
    });
  }
  for(const l of lanes){
    l.busy=false;l.request=null;
    $(l.input).readOnly=true;
    $(l.confirm).onchange=()=>render(l);
    $(l.load).onclick=()=>load(l);
    $(l.approve).onclick=()=>submit(l);
    $(l.receipt).onclick=()=>receipt(l);
    render(l);
  }
  function issuerReady(){
    return ready(lanes[0])&&readiness.issuer_owner_enrollment_enabled===true&&readiness.bootstrap_permit_configured===false;
  }
  function renderIssuer(){
    const admitted=issuerReady(),fp=/^[a-f0-9]{64}$/.test($("issuer-fp").value.trim());
    if(!admitted){$("issuer-confirm").checked=false;$("issuer-revoke-confirm").checked=false}
    $("issuer-confirm").disabled=issuerBusy||!admitted||!fp||!$("issuer-spki").value.trim();
    $("issuer-revoke-confirm").disabled=issuerBusy||!admitted||!fp;
    $("issuer-admit").disabled=$("issuer-confirm").disabled||!$("issuer-confirm").checked;
    $("issuer-revoke").disabled=$("issuer-revoke-confirm").disabled||!$("issuer-revoke-confirm").checked;
    $("issuer-spki").disabled=issuerBusy;$("issuer-fp").disabled=issuerBusy;
    $("initialize").disabled=readiness?.first_issue_enabled!==true;
    $("enroll").disabled=readiness?.root_enroll_enabled!==true;
  }
  function clearIssuerReview(){
    $("issuer-confirm").checked=false;$("issuer-revoke-confirm").checked=false;renderIssuer();
  }
  $("issuer-spki").oninput=clearIssuerReview;$("issuer-fp").oninput=clearIssuerReview;
  $("issuer-confirm").onchange=renderIssuer;$("issuer-revoke-confirm").onchange=renderIssuer;
  async function refresh(){
    const generation=++readinessGeneration;
    try{
      const response=await api("status");
      if(generation!==readinessGeneration)return;
      readiness=response;
      $("status").textContent=JSON.stringify(readiness,null,2);
      $("readiness-summary").textContent=[
        "Signer: "+(readiness.initialized===true?"initialized":"not confirmed initialized"),
        "Root enrollment: "+(readiness.enrolled===true?"recorded":"not confirmed"),
        "Queue: "+(readiness.queue_configured===true?"configured":"not confirmed"),
        "Signing: "+(readiness.isolated_cloudflare_signer_enabled===true?"enabled":"not enabled"),
        "Root / BOT / storage: "+[readiness.normal_release_enabled,readiness.bot_rejoin_enabled,readiness.history_storage_enabled].map(v=>v===true?"enabled":"not enabled").join(" / ")
      ].join("\n");
      $("issuer-summary").textContent=(readiness.independent_release_issuer_configured===true?
        (readiness.scheduled_root_enabled===true?"Issuer configured; scheduled route enabled (native acceptance not established)":"Issuer configured; scheduled route disabled"):
        "Independent issuer not confirmed configured; no scheduled authority inferred")+
        "\nOwner enrollment controls: "+(issuerReady()?"available for exact independently reviewed identity":"not admitted by current readiness");
    }catch(e){
      if(generation!==readinessGeneration)return;
      readiness=null;failure("status",e);$("readiness-summary").textContent="Readiness unavailable";$("issuer-summary").textContent="Issuer status unavailable";
    }
    for(const l of lanes)render(l);
    renderIssuer();
  }
  $("refresh").onclick=refresh;
  async function oneTime(id,fn){try{result(id,await fn());await refresh()}catch(e){failure(id,e)}}
  $("initialize").onclick=()=>oneTime("initialize-result",()=>{const code=$("activation").value;$("activation").value="";return api("initialize",{activation_code:code,confirm_first_issue:true})});
  $("enroll").onclick=()=>oneTime("enroll-result",()=>{const code=$("enroll-code").value;$("enroll-code").value="";return api("enroll",{activation_code:code,pi_enrolled_public_key_sha256:$("key-fp").value.trim(),confirm_independently_enrolled_on_pi:true})});
  async function issuerAction(admit){
    const confirm=$(admit?"issuer-confirm":"issuer-revoke-confirm");
    if(issuerBusy||!issuerReady()||confirm.disabled||!confirm.checked){failure("issuer-result",Error("Explicit independent review required or enrollment not admitted"));return}
    const sha256=$("issuer-fp").value.trim(),spki_b64=$("issuer-spki").value.trim();
    if(!/^[a-f0-9]{64}$/.test(sha256)||(admit&&!spki_b64)){clearIssuerReview();return}
    issuerBusy=true;clearIssuerReview();
    try{
      await oneTime("issuer-result",()=>api(admit?"admit-issuer":"revoke-issuer",admit?{spki_b64,sha256,confirm_independent_custody:true}:{sha256,confirm_revoke:true}));
    }finally{issuerBusy=false;renderIssuer()}
  }
  $("issuer-admit").onclick=()=>issuerAction(true);
  $("issuer-revoke").onclick=()=>issuerAction(false);
  renderIssuer();
  schedule(()=>{for(const l of lanes)render(l)},1000);
  return {refresh,load,submit,receipt,lanes,classifyError,resultLabel};
})(document,fetch,()=>Date.now(),setInterval).refresh();`;
const noStore={headers:{'content-type':'text/html; charset=utf-8','cache-control':'private, no-store',
'x-content-type-options':'nosniff','referrer-policy':'no-referrer',
'content-security-policy':"default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'"}};
export default {
  async scheduled(controller,env,ctx) {
    // No HTTP route, caller-supplied identity or arbitrary root scope.
    // Cloudflare-owned cron consumes one pre-admitted exact source permit.
    if (!flag(env.PI_OWNER_SCHEDULED_ROOT_ENABLED)) return;
    try {
      const proposal=await readPendingCCRootRelease(env);
      const request=proposal.request;
      const permitEnvelope=env.PI_OWNER_SCHEDULED_ROOT_PERMIT ? null : await readIndependentPermit(env);
      // Static bootstrap and pre-bound issuer remain verified at both layers.
      // A later owner-enrolled issuer lives only in protected DO storage; the DO
      // validates that signature and checks its revision during atomic issuance.
      if(permitEnvelope===null||env.PI_OWNER_RELEASE_ISSUER_SPKI_B64||env.PI_OWNER_RELEASE_ISSUER_SHA256)
        await scheduledRootPermit(env,request,permitEnvelope);
      const approval=unsignedGrant(request);
      await validatePiCloudRootReleaseApproval(approval,request);
      const issued=await doRequest(env,'POST','/sign-scheduled-root',{
        kind:'root_release',request,approval,permit_envelope:permitEnvelope,
      });
      const dispatched=await publishPiRootReleaseGrant(env,request,issued.signed_grant,true);
      // Only public-safe immutable transport metadata; never key/signature/body.
      console.log(JSON.stringify({event:'scheduled_root_grant_dispatched',
        request_id:dispatched.request_id,
        recovered_exact_same_id:dispatched.recovered_exact_same_id}));
    } catch {
      // Missing/expired proposals and consumed permits are normal quiet polls.
      // The actual root outbox remains the only terminal execution receipt.
      console.log('scheduled_root_no_dispatch');
    }
  },
  async fetch(request,env,ctx) {
    let identity;
    try { identity=await owner(request,env,ctx); }
    catch { return response({error:'cloudflare_owner_access_denied'},403); }
    const url=new URL(request.url);
    try {
      if (request.method==='GET' && url.pathname==='/') return new Response(page,noStore);
      if (request.method==='GET' && url.pathname==='/owner.js') {
        return new Response(client,{headers:{'content-type':'text/javascript; charset=utf-8','cache-control':'private, no-store','x-content-type-options':'nosniff'}});
      }
      if (request.method==='GET' && url.pathname==='/api/status') return response(await status(env));
      if (request.method==='GET' && url.pathname==='/api/proposal')
        return response(await readPendingCCRootRelease(env));
      if (request.method==='GET' && url.pathname==='/api/rejoin-proposal')
        return response(await readPendingBotRejoin(env));
      if (request.method==='GET' && url.pathname==='/api/storage-proposal')
        return response(await readPendingHistoryStorage(env));
      if (request.method==='GET' && url.pathname==='/api/storage-receipt')
        return response(await readPiStorageConsentReceipt(env,url.searchParams.get('request_id')));
      if (request.method==='GET' && url.pathname==='/api/rejoin-receipt') {
        return response(await readPiOwnerRootReceipt(env,url.searchParams.get('request_id')));
      }
      if (request.method==='GET' && url.pathname==='/api/receipt') {
        const id=url.searchParams.get('request_id');
        return response(await readPiRootReleaseReceipt(env,id));
      }
      if (request.method!=='POST') return response({error:'unsupported_owner_route'},404);
      requireBrowser(request);
      const input=await body(request);
      if (url.pathname==='/api/admit-issuer'||url.pathname==='/api/revoke-issuer') {
        if(!flag(env.PI_OWNER_ISSUER_OWNER_ENROLL_ENABLED)||env.PI_OWNER_SCHEDULED_ROOT_PERMIT)
          throw Error('independent_issuer_enrollment_not_admitted');
        const admit=url.pathname==='/api/admit-issuer';
        strict(input,admit?['spki_b64','sha256','confirm_independent_custody']:['sha256','confirm_revoke']);
        return response(await doRequest(env,'POST',admit?'/admit-issuer':'/revoke-issuer',{...input,operator:identity}));
      }
      if (url.pathname==='/api/initialize') {
        strict(input,['activation_code','confirm_first_issue']);
        if (!flag(env.PI_OWNER_FIRST_ISSUE_ENABLED)
            || input.confirm_first_issue!==true) throw Error('initial_issuance_not_admitted');
        const result=await doRequest(env,'POST','/initialize',
          {...input,operator:identity});
        return response(result,201);
      }
      if (url.pathname==='/api/enroll') {
        strict(input,['activation_code','pi_enrolled_public_key_sha256','confirm_independently_enrolled_on_pi']);
        if (!flag(env.PI_OWNER_FIRST_ENROLL_ENABLED)
            || !SHA256.test(input.pi_enrolled_public_key_sha256)
            || input.pi_enrolled_public_key_sha256!==env.PI_OWNER_ENROLLED_PUB_SHA256
            || input.confirm_independently_enrolled_on_pi!==true)
          throw Error('independent_root_enrollment_required');
        return response(await doRequest(env,'POST','/enroll',{...input,operator:identity}),201);
      }
      if (url.pathname==='/api/approve-storage') {
        strict(input,['request','approve_exact_storage_consent']);
        if (!flag(env.PI_OWNER_HISTORY_STORAGE_ENABLED)
            || !flag(env.PI_OWNER_SIGNER_ENABLED)
            || input.approve_exact_storage_consent!==true) {
          throw Error('cloudflare_history_storage_not_admitted');
        }
        // Owner may approve ONLY the exact separate, nonexecuting CC proposal.
        // A hand-edited browser request or changed proposal must not obtain a
        // signer grant without the established review/publish stage.
        const staged=await readPendingHistoryStorage(env);
        if(canonicalPiJson(staged.request)!==canonicalPiJson(input.request)) {
          throw Error('pi_owner_history_storage_proposal_mismatch');
        }
        const approval=unsignedHistoryStorageGrant(input.request||{});
        await validatePiHistoryStorageConsent(approval,input.request);
        const issued=await doRequest(env,'POST','/sign',{
          kind:'history_storage',request:input.request,approval,
          approve_exact_storage_consent:true,operator:identity,
        });
        const dispatched=await publishPiStorageConsentGrant(
          env,input.request,issued.signed_grant);
        return response({...dispatched,cloudflare_signature_issued:true,
          root_execution_verified:false,maintenance_batch_verified:false},202);
      }
      if (url.pathname==='/api/approve-rejoin') {
        strict(input,['request','approve_exact_bot_rejoin']);
        if (!flag(env.PI_OWNER_BOT_REJOIN_ENABLED)
            || !flag(env.PI_OWNER_SIGNER_ENABLED)
            || input.approve_exact_bot_rejoin!==true)
          throw Error('cloudflare_bot_rejoin_not_admitted');
        const approval=unsignedRejoinGrant(input.request||{});
        await validatePiCloudBotRejoinApproval(approval,input.request);
        const issued=await doRequest(env,'POST','/sign',{
          kind:'rejoin',request:input.request,approval,
          approve_exact_release:true,operator:identity,
        });
        const dispatched=await publishPiOwnerGrant(
          env,'rejoin',approval,input.request,issued.signed_grant);
        return response({...dispatched,cloudflare_signature_issued:true,
          root_execution_verified:false},202);
      }
      if (url.pathname==='/api/approve-root') {
        strict(input,['request','approve_exact_release']);
        if (!flag(env.PI_OWNER_NORMAL_RELEASE_ENABLED)
            || !flag(env.PI_OWNER_SIGNER_ENABLED)
            || input.approve_exact_release!==true) throw Error('cloudflare_root_signing_not_admitted');
        const approval=unsignedGrant(input.request||{});
        await validatePiCloudRootReleaseApproval(approval,input.request);
        const issued=await doRequest(env,'POST','/sign',{
          kind:'root_release',request:input.request,approval,
          approve_exact_release:true,operator:identity,
        });
        const dispatched=await publishPiRootReleaseGrant(
          env,input.request,issued.signed_grant);
        return response({...dispatched,cloudflare_signature_issued:true,
          root_execution_verified:false},202);
      }
      return response({error:'unsupported_owner_action'},404);
    } catch(error) {
      // Never reflect activation code, GitHub token, signature or key material.
      const safe=String(error?.message||'rejected').slice(0,96);
      if (/token|secret|password|activation_code/i.test(safe))return response({error:'protected_owner_action_denied'},403);
      return response({error:safe},403);
    }
  },
};

 
// Private named Service Binding only. Does not inherit owner Access identity,
// issue grants, accept a caller-selected operation, or expose a public route.
// The independently admitted neutral maintainer may verify signer continuity
// without retaining a human session. Public owner UI remains unchanged.
export class PiSignerMaintenanceReadback extends WorkerEntrypoint {
  async fetch(){return response({error:"not_found"},404);}
  async inspect(){
    const s=await status(this.env);
    return {
      schema:"commandcenter.neutral.pi_signer_runtime_identity.v1",
      initialized:s.initialized===true,enrolled:s.enrolled===true,
      public_key_sha256:SHA256.test(s.public_key_sha256||"")?s.public_key_sha256:null,
      root_public_key_matches_enrolled_pin:SHA256.test(s.public_key_sha256||"")
        && s.public_key_sha256===this.env.PI_OWNER_ENROLLED_PUB_SHA256,
      queue_configured:s.queue_configured===true,
      isolated_cloudflare_signer_enabled:s.isolated_cloudflare_signer_enabled===true,
      first_issue_enabled:s.first_issue_enabled===true,
      root_enroll_enabled:s.root_enroll_enabled===true,
      normal_release_enabled:s.normal_release_enabled===true,
      bot_rejoin_enabled:s.bot_rejoin_enabled===true,
      scheduled_root_enabled:s.scheduled_root_enabled===true,
      history_storage_enabled:s.history_storage_enabled===true,
      independent_release_issuer_configured:s.independent_release_issuer_configured===true,
      issuer_owner_enrollment_enabled:s.issuer_owner_enrollment_enabled===true,
      bootstrap_permit_configured:s.bootstrap_permit_configured===true,
      public_ingress_authorized:false,root_authority_granted:false,secret_material_included:false
    };
  }
}
