import { WorkerEntrypoint } from "cloudflare:workers";
import { scheduledRootPermit } from './scheduled_root_permit.js';
import { freshRootReviewFromTemplate } from './root_proposal_refresh.js';
// Independently administered neutral-account Cloudflare ONLY Pi root authorization service.
// This script MUST NOT be deployed by GitHub-controlled Worker credentials.
// No private key is accepted from a request, repository, or caller.
import {
  PiOwnerApprovalState,
  canonicalPiJson,
  validatePiCloudRootReleaseApproval,
  validatePiCloudBotRejoinApproval,
  validatePiHistoryStorageConsent,
  canonicalPiBarsJson, unsignedPiBarsGrant, validatePiBarsApproval, publishPiBarsGrant, readPiBarsReceipt,
  validatePiHistoryArchiveEnrollment, unsignedHistoryArchiveGrant, publishPiHistoryArchiveGrant, readPiHistoryArchiveReceipt,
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
async function doRequest(env,method,path,payload,serialize=canonicalPiJson) {
  const init={method};
  if (method==='POST') {
    init.headers={'content-type':'application/json'};
    init.body=serialize(payload);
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
    ibkr_bars_enabled:flag(env.PI_OWNER_IBKR_BARS_ENABLED),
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
    scope:request.scope,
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
       'x-github-api-version':'2022-11-28','user-agent':'commandcenter-pi-owner-authority-v1'},redirect:'manual'});
  if(!remote.ok) throw Error('pi_owner_storage_proposal_http_'+remote.status);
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

async function readPendingBars(env) {
  const token=String(env.PI_OWNER_QUEUE_GITHUB_TOKEN||'');
  if(token.length<20)throw Error('pi_owner_queue_credential_missing');
  const remote=await fetch('https://api.github.com/repos/XoticHaze/CommandCenter-gate-control/contents/pi-node/ibkr-bars-proposal.json?ref=pi-node-inbox',
    {headers:{authorization:'Bearer '+token,accept:'application/vnd.github+json','x-github-api-version':'2022-11-28',
      'user-agent':'commandcenter-pi-owner-authority-v1','cache-control':'no-cache, no-store, max-age=0'},redirect:'manual'});
  if(!remote.ok)throw Error('pi_owner_bars_proposal_http_'+remote.status);
  const file=await remote.json();
  if(!/^[a-f0-9]{40}$/.test(String(file?.sha||''))||file.encoding!=='base64'||!Number.isInteger(file.size)
    ||file.size<1||file.size>8192||typeof file.content!=='string')throw Error('pi_owner_bars_proposal_invalid');
  const raw=atob(file.content.replace(/\s/g,''));
  if(raw.length!==file.size||raw.length>8192||!/^[\x09\x0a\x0d\x20-\x7e]*$/.test(raw))throw Error('pi_owner_bars_proposal_invalid');
  const request=JSON.parse(raw);
  await validatePiBarsApproval(await unsignedPiBarsGrant(request),request);
  return {schema:'commandcenter.pi.ibkr_bars_proposal.v1',request,review_only:true,
    cloudflare_signature_issued:false,root_execution_verified:false,recipient_decryption_verified:false};
}

async function readPendingHistoryArchive(env) {
  const token=String(env.PI_OWNER_QUEUE_GITHUB_TOKEN||'');
  if(token.length<20)throw Error('pi_owner_queue_credential_missing');
  const remote=await fetch('https://api.github.com/repos/XoticHaze/CommandCenter-gate-control/contents/pi-node/history-archive-proposal.json?ref=pi-node-inbox',
    {headers:{authorization:'Bearer '+token,accept:'application/vnd.github+json',
       'x-github-api-version':'2022-11-28','user-agent':'commandcenter-pi-owner-authority-v1'},redirect:'manual'});
  if(!remote.ok)throw Error('pi_owner_archive_proposal_http_'+remote.status);
  const file=await remote.json();
  if(!/^[a-f0-9]{40}$/.test(String(file?.sha||''))||file.encoding!=='base64'||!Number.isInteger(file.size)||file.size<1||file.size>4096||typeof file.content!=='string')throw Error('pi_owner_archive_proposal_invalid');
  const raw=atob(file.content.replace(/\s/g,''));
  if(raw.length>4096)throw Error('pi_owner_archive_proposal_oversize');
  const request=JSON.parse(raw);await validatePiHistoryArchiveEnrollment(await unsignedHistoryArchiveGrant(request),request);
  return {schema:'commandcenter.pi.history_archive.proposal.v1',request,review_only:true,cloudflare_signature_issued:false,root_policy_installed:false,deletion_authorized:false};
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
async function readFixedRootReviewFile(env,path,ref,max){
  const token=String(env.PI_OWNER_QUEUE_GITHUB_TOKEN||'');
  if(token.length<20)throw Error('pi_owner_queue_credential_missing');
  const remote=await fetch('https://api.github.com/repos/XoticHaze/CommandCenter-gate-control/contents/'+path+'?ref='+ref,{
    headers:{authorization:'Bearer '+token,accept:'application/vnd.github+json','x-github-api-version':'2022-11-28','user-agent':'commandcenter-pi-owner-authority-v1'},redirect:'manual'});
  if(!remote.ok)throw Error('pi_owner_fixed_review_file_unavailable');
  const file=await remote.json();
  if(!/^[a-f0-9]{40}$/.test(String(file?.sha||''))||file.encoding!=='base64'||!Number.isInteger(file.size)||file.size<1||file.size>max||typeof file.content!=='string')
    throw Error('pi_owner_fixed_review_file_invalid');
  const raw=Uint8Array.from(atob(file.content.replace(/\s/g,'')),x=>x.charCodeAt(0));
  if(raw.length!==file.size)throw Error('pi_owner_fixed_review_file_size_mismatch');
  return raw;
}
async function readRootReviewTemplate(env){
  const json=raw=>JSON.parse(new TextDecoder().decode(raw));
  const t=json(await readFixedRootReviewFile(env,'pi-node/root-release-review-template.json','pi-node-inbox',4096));
  return await freshRootReviewFromTemplate(t,{
    readPriorRequest:async()=>json(await readFixedRootReviewFile(env,'pi-node/release-request.json','pi-node-inbox',4096)),
    readPriorTerminal:async rid=>readPiRootReleaseReceipt(env,rid),
    readManifest:async sourceSha=>{
      if(!/^[a-f0-9]{40}$/.test(sourceSha))throw Error('pi_owner_artifact_source_identity_invalid');
      return readFixedRootReviewFile(env,'pi-node/artifacts/ccpi-update-'+sourceSha.slice(0,12)+'/manifest.json','pi-node-release-artifacts',20000);
    }
  });
}
async function readPendingCCRootRelease(env) {
  // Off unless independently reviewed and enabled on the existing owner
  // signer. A template mismatch is a hold, never a silent legacy fallback.
  if(flag(env.PI_OWNER_ROOT_REVIEW_TEMPLATE_ENABLED))return readRootReviewTemplate(env);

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
<title>Cloudflare Pi root approval</title>
<style>body{font:16px system-ui;margin:2rem auto;max-width:48rem;padding:1rem;background:#101822;color:#e8f1ff}
section{border:1px solid #455872;border-radius:10px;padding:1rem;margin:1rem 0}
textarea,input{box-sizing:border-box;width:100%;padding:.6rem;color:#fff;background:#192a3c;border:1px solid #8ba5c9}
textarea{height:9rem}button{margin:.5rem 0;padding:.7rem 1rem}
pre,dl{white-space:pre-wrap;overflow-wrap:anywhere}small{color:#aebed0}dt{font-weight:bold}dd{margin:0 0 .65rem}a{color:#a9d4ff}</style></head><body>
<h1>Cloudflare primary Pi root release</h1>
<p>This is the separately protected Cloudflare owner signer. Each request binds one source SHA,
one installed predecessor, expiry and request ID. Pi root independently verifies before installation.</p>
<section><h2>Readiness</h2><button id="refresh">Check protected signer</button><pre id="status"></pre></section>
<section><h2>One-time owner initialization</h2>
<p><small>Only when independently approved and first issuance is enabled by Cloudflare admin.</small></p>
<label>Owner activation code (not saved)</label><input id="activation" type="password" autocomplete="off">
<button id="initialize">Issue initial Cloudflare Ed25519 key</button></section>
<section><h2>One-time public-key enrollment acknowledgement</h2>
<p><small>Only after independent root-side PEM fingerprint verification.</small></p>
<label>Pi-verified public SPKI SHA-256</label><input id="key-fp">
<label>Activation code</label><input id="enroll-code" type="password" autocomplete="off">
<button id="enroll">Acknowledge verified root enrollment</button></section>
<section><h2>Independent machine issuer admission</h2>
<p>One-time enrollment of a separately operated, reviewed release issuer. Public key only. Do not enter private keys or accept a key supplied by a Git proposal. Revocation stops subsequent issuance; a previously issued permit may remain valid until expiry.</p>
<label>Independently verified issuer SPKI (base64)</label><input id="issuer-spki" autocomplete="off">
<label>Independently verified SHA-256 fingerprint</label><input id="issuer-fp" autocomplete="off">
<p><label><input id="issuer-confirm" type="checkbox" style="width:auto">I independently verified the issuer identity, protected key custody and review scope.</label></p>
<button id="issuer-admit">Admit exact issuer</button>
<p><label><input id="issuer-revoke-confirm" type="checkbox" style="width:auto">Revoke the exact fingerprint above.</label></p>
<button id="issuer-revoke">Revoke issuer</button><pre id="issuer-result"></pre></section>
<section><h2>Approve exact root release</h2>
<button id="load-proposal">Load non-executing root release proposal</button>
<dl id="release-summary" hidden aria-label="Release to review"></dl>
<label for="request">Exact pi.release.apply request JSON</label><textarea id="request" spellcheck="false"></textarea>
<p><label><input id="approved" type="checkbox" style="width:auto">
I reviewed this exact source SHA, installed predecessor, expiry and request ID.</label></p>
<p id="root-freshness">Load or enter the exact request to see its expiry.</p>
<button id="approve" disabled>Cloudflare-sign and dispatch once</button>
<label>Request ID for receipt</label><input id="rid"><button id="receipt">Check root receipt</button>
<pre id="result" role="status" aria-live="polite"></pre></section>
<section><h2>Bot-only namespace rejoin (no Gateway restart)</h2>
<p>The Pi already has a bounded rejoin operation. This signs only the exact existing
bot restart, retains the image, mounts and Gateway, and grants no live-order authority.</p>
<button id="load-rejoin">Load current CC bot rejoin proposal</button>
<label>Exact fresh pi.bot.rejoin_existing request JSON</label><textarea id="rejoin-request" spellcheck="false"></textarea>
<p><label><input id="rejoin-approved" type="checkbox" style="width:auto">
I approve only this exact existing bot restart, not Gateway restart or trading authority.</label></p>
<p id="rejoin-freshness">Load or enter the exact request to see its expiry.</p>
<button id="approve-rejoin" disabled>Sign and dispatch bot-only rejoin once</button>
<label>Rejoin request ID for receipt</label><input id="rejoin-rid">
<button id="rejoin-receipt">Check bot rejoin receipt</button>
<pre id="rejoin-result" role="status" aria-live="polite"></pre></section>

<section><h2>Storage maintenance authorization</h2>
<p>Two distinct fixed scopes: byte-identical 14TH27A/27B history deduplication; or verified closed-market equity idle history compaction, retaining all verified compact audits and raw hourly witnesses. Compact history is not a lossless backup and permits removal of explicitly eligible old raw records only, never current/in-session, order, error or ambiguous records. This is separate from software installation, Gateway/BOT recovery and trading permission. The exact action apply is timed consent. The separate apply_standing action authorizes routine maintenance until revoked or the reviewed maintenance policy/helper changes; its expiry limits dispatch only. Approval enables the installed timer, not immediate cleanup. Revocation stops new batches, not a batch already running.</p>
<button id="load-storage">Load non-executing consent proposal</button>
<label>Exact fresh typed request</label><textarea id="storage-request" spellcheck="false"></textarea>
<p><label><input id="storage-approved" type="checkbox" style="width:auto"> I approve this exact timed apply, standing apply, or revoke action, installed release, helper, lossless scope and dispatch expiry. Standing means until revoked or policy drift.</label></p>
<p id="storage-freshness">Load or enter the exact request to see its expiry.</p>
<button id="approve-storage" disabled>Sign and dispatch exact history consent action</button>
<label>Storage request ID</label><input id="storage-rid">
<button id="storage-receipt">Check root consent receipt</button>
<pre id="storage-result" role="status" aria-live="polite"></pre></section>
<section><h2>Pi encrypted history archive authorization</h2>
<p>Only the fixed private GitHub stage and recipient head, pre-December 27A/B/C history, the exact reviewed policy source, verified Pi source attestation and separately bound recipient public keys. Enrollment permits bounded encrypted archive publication until revoked or reviewed policy drift; it does NOT authorize deletion or trading. The fresh expiry limits dispatch only.</p>
<button id="load-archive">Load non-executing archive proposal</button>
<label>Exact fresh typed request</label><textarea id="archive-request" spellcheck="false"></textarea>
<p><label><input id="archive-approved" type="checkbox" style="width:auto"> I approve the exact archive-only enrollment or revocation, private destination, recipient keys, scope, and reviewed policy source.</label></p>
<p id="archive-freshness">Load the exact request to see its expiry.</p>
<button id="approve-archive" disabled>Sign and dispatch exact archive authorization</button>
<label>Archive request ID</label><input id="archive-rid">
<button id="archive-receipt">Check native archive authorization receipt</button>
<pre id="archive-result" role="status" aria-live="polite"></pre></section>
<section><h2>Pi read-only IBKR historical bars</h2>
<p>One exact bounded completed-bar request on the existing authenticated Gateway (no new login, account state, order or trading approval). Review the contract conId, expiry where relevant, bar interval, duration, installed source, recipient public-key fingerprint and expiry. Only the independently authenticated private recipient can decrypt. A passed root receipt is not decryption or market-data acceptance.</p>
<button id="load-bars">Load non-executing read-only bars proposal</button>
<label>Exact fresh typed request</label><textarea id="bars-request" spellcheck="false"></textarea>
<p><label><input id="bars-approved" type="checkbox" style="width:auto"> I approve this exact read-only request and independently verified one-run private recipient; no orders or Gateway changes.</label></p>
<p id="bars-freshness">Load the exact request to see its expiry.</p>
<button id="approve-bars" disabled>Sign and dispatch exact bars read once</button>
<label>Bars request ID</label><input id="bars-rid"><button id="bars-receipt">Check native bars receipt</button>
<pre id="bars-result" role="status" aria-live="polite"></pre></section>
<script src="/owner.js" defer></script></body></html>`;
const client=`const $=x=>document.getElementById(x);
async function api(path,doc){
 const opt=doc===undefined?{}:{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(doc)};
 const res=await fetch('/api/'+path,{...opt,credentials:'same-origin'});
 let obj;
 try { obj=await res.json(); } catch { throw Error('Expected JSON but received another response (HTTP '+res.status+'). Reopen the Operator UI in the same browser and check your sign-in.'); }
 if(!res.ok){const error=Error(obj?.error||'HTTP '+res.status);error.serverCode=obj?.error;throw error;}
 return obj;
}
async function show(fn,target='result',step='Owner action'){
 const out=$(target);
 out.textContent=step+'…';
 try{out.textContent=step+': '+JSON.stringify(await fn(),null,2)}
 catch(e){out.textContent=step+' failed: '+e.message}
}
function showRootReview(req){
 const summary=$('release-summary');
 summary.replaceChildren();
 summary.hidden=!req;
 if(!req)return;
 function row(label,value,href){
  const title=document.createElement('dt'), detail=document.createElement('dd');
  title.textContent=label;
  if(href){
   const link=document.createElement('a');
   link.href=href; link.target='_blank'; link.rel='noopener noreferrer'; link.textContent=value;
   detail.append(link);
  }else{detail.textContent=value;}
  summary.append(title,detail);
 }
 row('Operation',req.action);
 row('Target Pi',req.node_id);
 row('Source repository',req.source_repo);
 const fixedRepo=req.source_repo==='XoticHaze/CommandCenter';
 const exactSha=typeof req.source_sha==='string' && /^[a-f0-9]{40}$/.test(req.source_sha);
 row('Exact source commit',req.source_sha,fixedRepo&&exactSha?'https://github.com/XoticHaze/CommandCenter/commit/'+req.source_sha:null);
 row('Required installed predecessor',req.expected_release);
 const digest=/^ccpi2-([a-f0-9]{64})-[a-f0-9]{16}$/.exec(req.request_id);
 if(digest)row('Artifact manifest SHA-256 (bound in the request ID)',digest[1]);
 row('Expires',req.expires_at);
 row('Exact request ID',req.request_id);
}
async function refresh(){try{$('status').textContent=JSON.stringify(await api('status'),null,2)}
catch(e){$('status').textContent='Read signer status failed: '+e.message}}
$('refresh').onclick=refresh;
async function issuerAction(admit){
 try{
  if(!$(admit?'issuer-confirm':'issuer-revoke-confirm').checked)throw Error('Explicit independent review required');
  const sha256=$('issuer-fp').value.trim();
  const result=await api(admit?'admit-issuer':'revoke-issuer',admit?{spki_b64:$('issuer-spki').value.trim(),sha256,confirm_independent_custody:true}:{sha256,confirm_revoke:true});
  $('issuer-result').textContent=JSON.stringify(result,null,2);
  $('issuer-confirm').checked=false;$('issuer-revoke-confirm').checked=false;await refresh();
 }catch(e){$('issuer-result').textContent=(admit?'Admit existing issuer':'Revoke existing issuer')+' failed: '+e.message}
}
$('issuer-admit').onclick=()=>issuerAction(true);
$('issuer-revoke').onclick=()=>issuerAction(false);
$('initialize').onclick=()=>show(async()=>{const code=$('activation').value;$('activation').value='';
return api('initialize',{activation_code:code,confirm_first_issue:true})},'result','Initialize signer');
$('enroll').onclick=()=>show(async()=>{const code=$('enroll-code').value;$('enroll-code').value='';
return api('enroll',{activation_code:code,pi_enrolled_public_key_sha256:$('key-fp').value.trim(),confirm_independently_enrolled_on_pi:true})},'result','Enroll signer');
function bindReview(cfg){
 const input=$(cfg.input), checkbox=$(cfg.checkbox), submit=$(cfg.submit), load=$(cfg.load);
 const output=$(cfg.output), freshness=$(cfg.freshness), receipt=$(cfg.receiptId), checkReceipt=$(cfg.receiptButton);
 let busy=false, rejected=null;
 const parse=()=>{try{return JSON.parse(input.value)}catch{return null}};
 function localState(req){
  if(!req)return ['empty','Load or enter an exact '+cfg.operation+' request.'];
  const expiry=typeof req.expires_at==='string'?Date.parse(req.expires_at):NaN;
  if(!Number.isFinite(expiry))return ['invalid','Invalid expiry. Load a fresh '+cfg.operation+' proposal.'];
  const remaining=expiry-Date.now(), at=new Date(expiry).toISOString();
  if(remaining<=0)return ['expired','Expired at '+at+'. Prepare and load a fresh '+cfg.operation+' proposal; do not replay this one.'];
  if(rejected===req.request_id)return ['rejected','Signer rejected freshness. Load a fresh '+cfg.operation+' proposal; do not replay this one.'];
  const seconds=Math.ceil(remaining/1000);
  return ['fresh','Expires '+at+' · about '+Math.floor(seconds/60)+'m '+(seconds%60)+'s left (browser clock; signer decides).'];
 }
 function sync(){
  const req=parse(), [state,message]=localState(req);
  if(freshness.textContent!==message)freshness.textContent=message;
  if(state!=='fresh')checkbox.checked=false;
  submit.disabled=busy||state!=='fresh'||!checkbox.checked;
  checkbox.disabled=busy||state!=='fresh';
  input.disabled=busy;
  load.disabled=busy;
  checkReceipt.disabled=busy;
 }
 function errorText(e){
  if(e.serverCode!==cfg.stale)return e.message;
  return e.serverCode+'. The signer rejected this proposal\\'s freshness. Prepare and load a fresh '+cfg.operation+' proposal; do not replay this one.';
 }
 input.oninput=()=>{
  checkbox.checked=false;
  if(cfg.summary)showRootReview(parse());
  sync();
 };
 checkbox.onchange=sync;
 load.onclick=async()=>{
  if(busy)return;
  busy=true;checkbox.checked=false;input.value='';receipt.value='';
  if(cfg.summary)showRootReview(null);
  sync();
  output.textContent='Load '+cfg.operation+'…';
  try{
   const proposal=await api(cfg.proposal);
   if(!proposal?.request||typeof proposal.request.request_id!=='string')throw Error('No exact request was returned.');
   input.value=JSON.stringify(proposal.request,null,2);
   receipt.value=proposal.request.request_id;
   if(cfg.summary)showRootReview(proposal.request);
   const [state,message]=localState(proposal.request);
   output.textContent=state==='fresh'?'Loaded for review only. Nothing has been signed or dispatched.':message;
  }catch(e){output.textContent='Load '+cfg.operation+' failed: '+errorText(e)}
  finally{busy=false;sync()}
 };
 submit.onclick=async()=>{
  if(busy)return;
  const req=parse(),[state,message]=localState(req);
  if(state!=='fresh'){sync();output.textContent='Sign and dispatch '+cfg.operation+' blocked: '+message;return;}
  if(!checkbox.checked){output.textContent='Sign and dispatch '+cfg.operation+' blocked: Exact owner review required.';return;}
  receipt.value=req.request_id;
  busy=true;checkbox.checked=false;sync();
  await show(async()=>{
   try{return await api(cfg.approve,{request:req,[cfg.confirm]:true})}
   catch(e){
    if(e.serverCode===cfg.stale){rejected=req.request_id;throw Error(errorText(e))}
    throw Error(e.message+' Check this request\\'s receipt before trying again; a missing response does not prove nothing was dispatched.');
   }
  },cfg.output,'Sign and dispatch '+cfg.operation);
  busy=false;sync();
 };
 checkReceipt.onclick=async()=>{
  if(busy)return;
  busy=true;sync();
  await show(()=>api(cfg.receipt+'?request_id='+encodeURIComponent(receipt.value.trim())),cfg.output,cfg.receiptLabel);
  busy=false;sync();
 };
 sync();
 return sync;
}
const refreshReview=[
 bindReview({operation:'root release',input:'request',checkbox:'approved',submit:'approve',load:'load-proposal',
  output:'result',freshness:'root-freshness',receiptId:'rid',receiptButton:'receipt',
  receiptLabel:'Check native root receipt',receipt:'receipt',proposal:'proposal',approve:'approve-root',
  confirm:'approve_exact_release',stale:'pi_owner_cloud_root_release_not_fresh',summary:true}),
 bindReview({operation:'bot-only rejoin',input:'rejoin-request',checkbox:'rejoin-approved',submit:'approve-rejoin',load:'load-rejoin',
  output:'rejoin-result',freshness:'rejoin-freshness',receiptId:'rejoin-rid',receiptButton:'rejoin-receipt',
  receiptLabel:'Check native bot-only rejoin receipt',receipt:'rejoin-receipt',proposal:'rejoin-proposal',approve:'approve-rejoin',
  confirm:'approve_exact_bot_rejoin',stale:'pi_owner_cloud_bot_rejoin_not_fresh'}),
 bindReview({operation:'history storage consent',input:'storage-request',checkbox:'storage-approved',submit:'approve-storage',load:'load-storage',
  output:'storage-result',freshness:'storage-freshness',receiptId:'storage-rid',receiptButton:'storage-receipt',
  receiptLabel:'Check native history storage consent receipt',receipt:'storage-receipt',proposal:'storage-proposal',approve:'approve-storage',
  confirm:'approve_exact_storage_consent',stale:'pi_owner_history_storage_expired_or_overlong'}),
 bindReview({operation:'encrypted history archive',input:'archive-request',checkbox:'archive-approved',submit:'approve-archive',load:'load-archive',
  output:'archive-result',freshness:'archive-freshness',receiptId:'archive-rid',receiptButton:'archive-receipt',
  receiptLabel:'Check native archive authorization receipt',receipt:'archive-receipt',proposal:'archive-proposal',approve:'approve-archive',
  confirm:'approve_exact_archive_egress',stale:'pi_owner_archive_not_fresh'}),
 bindReview({operation:'IBKR read-only bars',input:'bars-request',checkbox:'bars-approved',submit:'approve-bars',load:'load-bars',
  output:'bars-result',freshness:'bars-freshness',receiptId:'bars-rid',receiptButton:'bars-receipt',
  receiptLabel:'Check native read-only bars receipt',receipt:'bars-receipt',proposal:'bars-proposal',approve:'approve-bars',
  confirm:'approve_exact_bars_readonly',stale:'pi_owner_bars_not_fresh'})
];
if(typeof window!=='undefined')window.setInterval(()=>refreshReview.forEach(sync=>sync()),1000);
refresh();`;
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
      if (request.method==='GET' && url.pathname==='/api/bars-proposal')
        return response(await readPendingBars(env));
      if (request.method==='GET' && url.pathname==='/api/bars-receipt')
        return response(await readPiBarsReceipt(env,url.searchParams.get('request_id')));
      if (request.method==='GET' && url.pathname==='/api/archive-proposal')
        return response(await readPendingHistoryArchive(env));
      if (request.method==='GET' && url.pathname==='/api/archive-receipt')
        return response(await readPiHistoryArchiveReceipt(env,url.searchParams.get('request_id')));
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
      if (url.pathname==='/api/approve-bars') {
        strict(input,['request','approve_exact_bars_readonly']);
        if(!flag(env.PI_OWNER_IBKR_BARS_ENABLED)||!flag(env.PI_OWNER_SIGNER_ENABLED)||input.approve_exact_bars_readonly!==true)
          throw Error('cloudflare_ibkr_bars_readonly_not_admitted');
        const staged=await readPendingBars(env);
        if(canonicalPiBarsJson(staged.request)!==canonicalPiBarsJson(input.request))
          throw Error('pi_owner_bars_proposal_mismatch');
        const approval=await unsignedPiBarsGrant(input.request);
        await validatePiBarsApproval(approval,input.request);
        const issued=await doRequest(env,'POST','/sign',{
          kind:'ibkr_bars',request:input.request,approval,approve_exact_bars_readonly:true,operator:identity,
        },canonicalPiBarsJson);
        const dispatched=await publishPiBarsGrant(env,input.request,issued.signed_grant);
        return response({...dispatched,cloudflare_signature_issued:true,root_execution_verified:false},202);
      }
      if (url.pathname==='/api/approve-archive') {
        strict(input,['request','approve_exact_archive_egress']);
        if(!flag(env.PI_OWNER_HISTORY_ARCHIVE_ENABLED)||!flag(env.PI_OWNER_SIGNER_ENABLED)||input.approve_exact_archive_egress!==true)
          throw Error('cloudflare_history_archive_not_admitted');
        const staged=await readPendingHistoryArchive(env);
        if(canonicalPiJson(staged.request)!==canonicalPiJson(input.request))throw Error('pi_owner_archive_proposal_mismatch');
        const approval=await unsignedHistoryArchiveGrant(input.request);
        await validatePiHistoryArchiveEnrollment(approval,input.request);
        const issued=await doRequest(env,'POST','/sign',{kind:'history_archive',request:input.request,approval,approve_exact_archive_egress:true,operator:identity});
        const dispatched=await publishPiHistoryArchiveGrant(env,input.request,issued.signed_grant);
        return response({...dispatched,cloudflare_signature_issued:true,root_execution_verified:false},202);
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
