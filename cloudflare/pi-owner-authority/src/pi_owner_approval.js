import { scheduledRootPermit, validateIndependentIssuerIdentity } from './scheduled_root_permit.js';
// Pi owner grants use the installed cc-pi4 root verifier byte contract.
// Source implementation only: no signing identity, root key or queue authority is installed by this file.
const KEY_ID = 'ccpi-owner-bootstrap-ed25519-v1';
const DOMAINS = Object.freeze({
  bootstrap: 'commandcenter.pi.bot_owner_bootstrap_approval.v1\u0000',
  replace: 'commandcenter.pi.bot_replace_approval.v1\u0000',
  root_release: 'commandcenter.pi.release_request_approval.v1\u0000',
  rejoin: 'commandcenter.pi.bot_rejoin_approval.v1\u0000',
  history_storage: 'commandcenter.pi.history_storage_approval.v1\u0000',
  history_archive: 'commandcenter.pi.history_archive.enrollment_grant.v1\u0000',
  ibkr_bars: 'commandcenter.pi.ibkr_bars_readonly_approval.v1\u0000',
});
const B_FIELDS = [
  'schema', 'node_id', 'request_id', 'request_sha256', 'source_sha', 'image_ref',
  'expires_at', 'snapshot_sha256', 'expected_account_sha256',
  'canonical_start_receipt_sha256', 'writer_lease_receipt_sha256',
  'review_epoch_utc', 'no_pi_live_orders_before_epoch_verified',
  'exclusive_writer_lease_reviewed', 'selected_strategy_pins_sha256',
  'approve_new_pi_owned_zero_only',
];
const R_FIELDS = [
  'schema', 'request_id', 'source_sha', 'image_ref',
  'expected_active_source_sha', 'expected_active_image_ref',
  'artifact_manifest_blob_sha', 'client_id', 'inspect_client_id',
  'expected_release', 'runtime_mode', 'acknowledge_existing_live_mode_preserved',
  'expires_at',
];
const REJOIN_APPROVAL_FIELDS = [
  'schema', 'request_id', 'source_sha', 'image_ref', 'client_id',
  'inspect_client_id', 'artifact_manifest_blob_sha', 'expected_release',
  'expires_at', 'acknowledge_exact_existing_bot_restart',
  'gateway_restart_forbidden', 'new_live_authority_granted',
];
const ROOT_RELEASE_APPROVAL_FIELDS = [
  'schema', 'request_id', 'source_sha', 'expected_release', 'expires_at',
];
const ROOT_RELEASE_REQUEST_FIELDS = [
  'schema', 'node_id', 'request_id', 'action', 'source_repo',
  'source_sha', 'expected_release', 'created_at', 'expires_at',
];
const STORAGE_CONSENT_REQUEST_FIELDS = [
  'schema', 'node_id', 'request_id', 'action', 'expected_release',
  'helper_git_blob', 'scope', 'created_at', 'expires_at',
];
const STORAGE_CONSENT_GRANT_FIELDS = [
  'schema', 'node_id', 'request_id', 'action', 'expected_release',
  'helper_git_blob', 'scope', 'created_at', 'expires_at',
];
const STORAGE_HELPER_BLOB = 'd83c712b657a2e1b40c1a829ced48ab49de4da8f';
const STORAGE_SCOPE = 'LOSSLESS_IDENTICAL_27A_27B_ONLY';
const COMPACT_STORAGE_SCOPE = 'VERIFIED_CLOSED_MARKET_EQUITY_IDLE_ONLY';
const COMPACT_STORAGE_HELPER_BLOB = 'f114e4409079bd35e67fdfa043e102b03345f367';
function storageScopeMatches(value) {
  return (value?.scope === STORAGE_SCOPE && value.helper_git_blob === STORAGE_HELPER_BLOB)
    || (value?.scope === COMPACT_STORAGE_SCOPE && value.helper_git_blob === COMPACT_STORAGE_HELPER_BLOB
        && ['pi.storage.maintenance_consent.apply_standing','pi.storage.maintenance_consent.revoke'].includes(value.action));
}
const STORAGE_REQUEST = 'pi-node/storage-consent-request.json';
const STORAGE_GRANT = 'pi-node/storage-consent-signed-approval.json';
const BASE_REQUEST = [
  'schema', 'node_id', 'request_id', 'action', 'source_repo', 'source_sha',
  'image_ref', 'client_id', 'inspect_client_id', 'artifact_manifest_blob_sha',
  'expected_release', 'created_at', 'expires_at',
];
const B_REQUEST = [
  'schema', 'node_id', 'request_id', 'action', 'source_sha', 'image_ref',
  'expected_release', 'created_at', 'expires_at',
];
const QUEUE_REPO = 'XoticHaze/CommandCenter-gate-control';
const QUEUE_REF = 'pi-node-inbox';
const APPROVAL_PATHS = Object.freeze({
  bootstrap: 'pi-node/bot-owner-signed-approval.json',
  replace: 'pi-node/bot-replace-signed-approval.json',
  rejoin: 'pi-node/bot-rejoin-signed-approval.json',
});
const REQUEST_PATH = 'pi-node/bot-release-request.json';
const te = new TextEncoder();

function object(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function strictFields(value, fields) {
  if (!object(value) || Object.keys(value).length !== fields.length
      || !fields.every((key) => Object.hasOwn(value, key))) {
    throw new Error('pi_owner_exact_fields_required');
  }
}
function stable(value) {
  if (Array.isArray(value)) return value.map(stable);
  if (object(value)) return Object.fromEntries(Object.keys(value).sort().map((key) => [key, stable(value[key])]));
  if (typeof value === 'string') {
    // All supported Pi approval fields are ASCII. Avoid Python ensure_ascii
    // versus JavaScript UTF-16 escape differences and reject hidden controls.
    if (!/^[\x20-\x7e]*$/.test(value)) throw new Error('pi_owner_non_ascii_or_control');
    return value;
  }
  if (typeof value === 'boolean' || value === null || Number.isSafeInteger(value)) return value;
  throw new Error('pi_owner_json_value_invalid');
}
export function canonicalPiJson(value) {
  return JSON.stringify(stable(value)) + '\n';
}
function shaHex(bytes) {
  return crypto.subtle.digest('SHA-256', bytes).then((digest) =>
    [...new Uint8Array(digest)].map((v) => v.toString(16).padStart(2, '0')).join(''));
}
const SHA40 = /^[0-9a-f]{40}$/;
const SHA64 = /^[0-9a-f]{64}$/;
const REQ = /^[A-Za-z0-9._:-]{6,100}$/;
const IMAGE = /^[A-Za-z0-9._:/-]+@sha256:[0-9a-f]{64}$/;
function time(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|\+00:00)$/.test(value)) {
    throw new Error('pi_owner_utc_time_required');
  }
  const result = Date.parse(value);
  if (!Number.isFinite(result)) throw new Error('pi_owner_time_invalid');
  return result;
}
export async function validatePiOwnerApproval(kind, approval, request, now = Date.now()) {
  if (!Object.hasOwn(DOMAINS, kind)) throw new Error('pi_owner_operation_unknown');
  strictFields(approval, kind === 'bootstrap' ? B_FIELDS : R_FIELDS);
  strictFields(request, kind === 'bootstrap' ? B_REQUEST : [...BASE_REQUEST, 'expected_active_source_sha', 'expected_active_image_ref', 'runtime_mode']);
  if (approval.schema !== 'commandcenter.pi.bot_' + (kind === 'bootstrap' ? 'owner_bootstrap' : 'replace') + '_approval.v1'
      || request.schema !== 'commandcenter.pi.bot_' + (kind === 'bootstrap' ? 'owner_bootstrap' : 'release') + '_request.v1'
      || request.node_id !== 'cc-pi4' || !REQ.test(request.request_id)
      || request.action !== (kind === 'bootstrap' ? 'pi.bot.owner_bootstrap' : 'pi.bot.replace_existing')
      || !SHA40.test(request.source_sha) || !IMAGE.test(request.image_ref)
      || !/^r[0-9a-f]{12}$/.test(request.expected_release)
      || request.request_id !== approval.request_id
      || request.source_sha !== approval.source_sha
      || request.image_ref !== approval.image_ref
      || request.expires_at !== approval.expires_at) {
    throw new Error('pi_owner_request_identity_mismatch');
  }
  const created = time(request.created_at);
  const expires = time(request.expires_at);
  if (created > now + 120000 || expires <= now || created >= expires
      || expires - created > 3600000 || expires > now + (kind === 'bootstrap' ? 180000 : 600000)) {
    throw new Error('pi_owner_request_not_fresh');
  }
  if (kind === 'bootstrap') {
    if (approval.node_id !== 'cc-pi4'
        || approval.request_sha256 !== await shaHex(te.encode(canonicalPiJson(request)))
        || ![approval.snapshot_sha256, approval.expected_account_sha256,
          approval.canonical_start_receipt_sha256, approval.writer_lease_receipt_sha256,
          approval.selected_strategy_pins_sha256].every((v) => typeof v === 'string' && SHA64.test(v))
        || approval.no_pi_live_orders_before_epoch_verified !== true
        || approval.exclusive_writer_lease_reviewed !== true
        || approval.approve_new_pi_owned_zero_only !== true
        || now - time(approval.review_epoch_utc) < 0
        || now - time(approval.review_epoch_utc) > 180000) {
      throw new Error('pi_owner_independent_bootstrap_proof_required');
    }
  } else {
    if (request.source_repo !== 'XoticHaze/mm-IBKR'
        || request.runtime_mode !== 'PRESERVE_EXISTING_LIVE'
        || request.expected_active_source_sha !== approval.expected_active_source_sha
        || request.expected_active_image_ref !== approval.expected_active_image_ref
        || request.artifact_manifest_blob_sha !== approval.artifact_manifest_blob_sha
        || request.client_id !== approval.client_id
        || request.inspect_client_id !== approval.inspect_client_id
        || request.expected_release !== approval.expected_release
        || approval.runtime_mode !== 'PRESERVE_EXISTING_LIVE'
        || approval.acknowledge_existing_live_mode_preserved !== true
        || !SHA40.test(approval.expected_active_source_sha)
        || !IMAGE.test(approval.expected_active_image_ref)
        || !SHA40.test(approval.artifact_manifest_blob_sha)
        || !Number.isInteger(approval.client_id) || !Number.isInteger(approval.inspect_client_id)
        || approval.client_id < 1 || approval.client_id > 65535 || approval.client_id === 79
        || approval.inspect_client_id < 1 || approval.inspect_client_id > 65535
        || [79, approval.client_id].includes(approval.inspect_client_id)
        || approval.expected_active_source_sha === approval.source_sha
        || approval.expected_active_image_ref === approval.image_ref) {
      throw new Error('pi_owner_exact_live_preservation_required');
    }
  }
  const raw = te.encode(canonicalPiJson(approval));
  if (raw.length > 3500 || /\b(?:broker_net_qty|password|account_number|private_key)\b/i.test(canonicalPiJson(approval))) {
    throw new Error('pi_owner_grant_private_data_rejected');
  }
  return { request_id: request.request_id, approval_hash: await shaHex(raw) };
}
/** Exact storage-only consent. No key, Worker or broker scope is created. */
export async function validatePiHistoryStorageConsent(approval, request, now = Date.now()) {
  strictFields(request, STORAGE_CONSENT_REQUEST_FIELDS);
  strictFields(approval, STORAGE_CONSENT_GRANT_FIELDS);
  if (request.schema !== 'commandcenter.pi.history_storage_request.v1'
      || request.node_id !== 'cc-pi4'
      || !['pi.storage.maintenance_consent.apply',
             'pi.storage.maintenance_consent.revoke',
             'pi.storage.maintenance_consent.apply_standing'].includes(request.action)
      || !REQ.test(request.request_id)
      || !/^r[0-9a-f]{12}$/.test(request.expected_release)
      || !storageScopeMatches(request)
      || approval.schema !== 'commandcenter.pi.history_storage_grant.v1'
      || approval.node_id !== 'cc-pi4'
      || approval.request_id !== request.request_id
      || approval.action !== request.action
      || approval.created_at !== request.created_at
      || approval.expected_release !== request.expected_release
      || approval.helper_git_blob !== request.helper_git_blob
      || approval.scope !== request.scope
      || approval.expires_at !== request.expires_at) {
    throw new Error('pi_owner_history_storage_scope_mismatch');
  }
  const created = time(request.created_at), expires = time(request.expires_at);
  if (created > now + 120000 || created >= expires || expires <= now
      || expires - created > 3600000 || expires > now + 3600000) {
    throw new Error('pi_owner_history_storage_expired_or_overlong');
  }
  const raw = canonicalPiJson(approval);
  if (te.encode(raw).length > 1024
      || /\b(?:password|token|private_key|broker_net_qty|account_number)\b/i.test(raw)) {
    throw new Error('pi_owner_history_storage_data_rejected');
  }
  return {request_id: request.request_id, approval_hash: await shaHex(te.encode(raw))};
}

const ARCHIVE_SCOPE = 'PRE_DECEMBER_27ABC_HISTORY_CIPHERTEXT_ONLY';
const ARCHIVE_REQUEST = 'pi-node/history-archive-enrollment.json';
const ARCHIVE_GRANT = 'pi-node/history-archive-signed-approval.json';
const ARCHIVE_BASE = ['schema','node_id','request_id','action','expected_release','scope','policy_source_sha256','created_at','expires_at'];
const ARCHIVE_ENROLL = [...ARCHIVE_BASE,'source_repo','stage_branch','initial_stage_head','head_repo','head_branch','head_path','initial_recipient_head_revision','source_attestation_public_sha256','recipient_public_b64','ack_public_b64','cutoff'];
export async function unsignedHistoryArchiveGrant(request) {
  return {schema:'commandcenter.pi.history_archive.enrollment_grant.v1',
    request_sha256:await shaHex(te.encode(canonicalPiJson(request))),request_id:request.request_id,action:request.action,expires_at:request.expires_at};
}
export async function validatePiHistoryArchiveEnrollment(approval,request,now=Date.now()) {
  const enroll=request?.action==='pi.storage.archive_egress.enroll';
  strictFields(request,enroll?ARCHIVE_ENROLL:[...ARCHIVE_BASE,'enrollment_id']);
  strictFields(approval,['schema','request_sha256','request_id','action','expires_at']);
  if (request.schema!=='commandcenter.pi.history_archive.enrollment.v1'||request.node_id!=='cc-pi4'
    || (!enroll&&request.action!=='pi.storage.archive_egress.revoke')||!REQ.test(request.request_id)
    || !/^r[0-9a-f]{12}$/.test(request.expected_release)||request.scope!==ARCHIVE_SCOPE
    || !SHA64.test(request.policy_source_sha256)||approval.schema!=='commandcenter.pi.history_archive.enrollment_grant.v1'
    || approval.request_id!==request.request_id||approval.action!==request.action||approval.expires_at!==request.expires_at
    || approval.request_sha256!==await shaHex(te.encode(canonicalPiJson(request)))) throw Error('pi_owner_archive_scope_mismatch');
  const created=time(request.created_at),expires=time(request.expires_at);
  if(created>now+120000||created>=expires||expires<=now||expires-created>900000)
    throw Error('pi_owner_archive_not_fresh');
  if(enroll){
    if(request.source_repo!==QUEUE_REPO||request.stage_branch!=='pi-node-history-stage'||!SHA40.test(request.initial_stage_head)
      ||request.head_repo!=='XoticHaze/CommandCenter'||request.head_branch!=='pi-history-archive-head'
      ||request.head_path!=='head.json'||!SHA40.test(request.initial_recipient_head_revision)||!SHA64.test(request.source_attestation_public_sha256)||request.cutoff!=='20261201T000000Z')
      throw Error('pi_owner_archive_fixed_destination_mismatch');
    for(const key of [request.recipient_public_b64,request.ack_public_b64]){
      if(typeof key!=='string'||!/^[A-Za-z0-9+/]{43}=$/.test(key)||unb64(key).length!==32||b64(unb64(key))!==key||unb64(key).every(x=>x===0))
        throw Error('pi_owner_archive_recipient_key_invalid');
    }
    if(request.recipient_public_b64===request.ack_public_b64)throw Error('pi_owner_archive_recipient_roles_not_distinct');
  } else if(!REQ.test(request.enrollment_id))throw Error('pi_owner_archive_revoke_identity');
  return {request_id:request.request_id,approval_hash:await shaHex(te.encode(canonicalPiJson(approval)))};
}

// Retention contract is deliberately not registered with the live DO sign
// switch or HTTP dispatch until native retention and actual custody are admitted.
const RETENTION_SCOPE='PRE_DECEMBER_27ABC_ARCHIVED_PACKETS_ONLY';
const RETENTION_BASE=['schema','node_id','request_id','action','expected_release','scope','retention_source_sha256','created_at','expires_at'];
const RETENTION_ENROLL=[...RETENTION_BASE,'archive_enrollment_id','archive_source_sha256','recipient_key_id','ack_key_id','consumer_audit_source_sha256','cutoff'];
export async function unsignedHistoryRetentionGrant(request){
  return {schema:'commandcenter.pi.history_retention.enrollment_grant.v1',
    request_sha256:await shaHex(te.encode(canonicalPiJson(request))),request_id:request.request_id,
    action:request.action,expires_at:request.expires_at};
}
export async function validatePiHistoryRetentionEnrollment(approval,request,now=Date.now()){
  const enroll=request?.action==='pi.storage.retention.enroll';
  strictFields(request,enroll?RETENTION_ENROLL:[...RETENTION_BASE,'retention_enrollment_id']);
  strictFields(approval,['schema','request_sha256','request_id','action','expires_at']);
  if(request.schema!=='commandcenter.pi.history_retention.enrollment.v1'||request.node_id!=='cc-pi4'||
     (!enroll&&request.action!=='pi.storage.retention.revoke')||!REQ.test(request.request_id)||
     !/^r[0-9a-f]{12}$/.test(request.expected_release)||request.scope!==RETENTION_SCOPE||
     !SHA64.test(request.retention_source_sha256)||approval.schema!=='commandcenter.pi.history_retention.enrollment_grant.v1'||
     approval.request_id!==request.request_id||approval.action!==request.action||approval.expires_at!==request.expires_at||
     approval.request_sha256!==await shaHex(te.encode(canonicalPiJson(request))))throw Error('pi_owner_retention_scope_mismatch');
  const created=time(request.created_at),expires=time(request.expires_at);
  if(created>now+120000||created>=expires||expires<=now||expires-created>900000)throw Error('pi_owner_retention_not_fresh');
  if(enroll){
    if(!REQ.test(request.archive_enrollment_id)||request.cutoff!=='20261201T000000Z'||
       ![request.archive_source_sha256,request.recipient_key_id,request.ack_key_id,request.consumer_audit_source_sha256].every(v=>typeof v==='string'&&SHA64.test(v))||
       request.recipient_key_id===request.ack_key_id)throw Error('pi_owner_retention_archive_binding_mismatch');
  }else if(!REQ.test(request.retention_enrollment_id))throw Error('pi_owner_retention_revoke_identity');
  return {request_id:request.request_id,approval_hash:await shaHex(te.encode(canonicalPiJson(approval)))};
}

// Cloudflare-held signer: exact independent root release domain using the
// retained DO Ed25519 identity. This validates an owner decision only; it
// does NOT authorize the GitHub-deployable console to access signing custody.
export async function validatePiCloudRootReleaseApproval(approval, request, now = Date.now()) {
  strictFields(approval, ROOT_RELEASE_APPROVAL_FIELDS);
  strictFields(request, ROOT_RELEASE_REQUEST_FIELDS);
  if (approval.schema !== 'commandcenter.pi.release_request_approval.v1'
      || request.schema !== 'commandcenter.pi.release_request.v1'
      || request.node_id !== 'cc-pi4'
      || request.action !== 'pi.release.apply'
      || request.source_repo !== 'XoticHaze/CommandCenter'
      || !REQ.test(request.request_id)
      || !SHA40.test(request.source_sha)
      || !/^r[0-9a-f]{12}$/.test(request.expected_release)
      || approval.request_id !== request.request_id
      || approval.source_sha !== request.source_sha
      || approval.expected_release !== request.expected_release
      || approval.expires_at !== request.expires_at) {
    throw new Error('pi_owner_cloud_root_release_identity_mismatch');
  }
  const created = time(request.created_at);
  const expires = time(request.expires_at);
  if (created > now + 120000 || created >= expires || expires <= now
      || expires - created > 3600000 || expires > now + 600000) {
    throw new Error('pi_owner_cloud_root_release_not_fresh');
  }
  const raw = canonicalPiJson(approval);
  if (te.encode(raw).length > 600
      || /\b(?:broker_net_qty|password|account_number|private_key)\b/i.test(raw)) {
    throw new Error('pi_owner_cloud_root_release_private_data_rejected');
  }
  return {request_id: request.request_id,
    approval_hash: await shaHex(te.encode(raw))};
}

/** The incumbent Pi root worker already recognizes this exact separate domain.
 * No generic Docker action, Gateway restart, orders, account values or new
 * trading authority may be granted by this envelope.
 */
export async function validatePiCloudBotRejoinApproval(approval, request, now = Date.now()) {
  strictFields(approval, REJOIN_APPROVAL_FIELDS);
  strictFields(request, BASE_REQUEST);
  if (approval.schema !== 'commandcenter.pi.bot_rejoin_approval.v1'
      || request.schema !== 'commandcenter.pi.bot_release_request.v1'
      || request.node_id !== 'cc-pi4'
      || request.action !== 'pi.bot.rejoin_existing'
      || request.source_repo !== 'XoticHaze/mm-IBKR'
      || !REQ.test(request.request_id)
      || !SHA40.test(request.source_sha)
      || !IMAGE.test(request.image_ref)
      || !SHA40.test(request.artifact_manifest_blob_sha)
      || !/^r[0-9a-f]{12}$/.test(request.expected_release)
      || !Number.isInteger(request.client_id)
      || !Number.isInteger(request.inspect_client_id)
      || request.client_id < 1 || request.client_id > 65535
      || request.inspect_client_id < 1 || request.inspect_client_id > 65535
      || [79, request.inspect_client_id].includes(request.client_id)
      || request.inspect_client_id === 79
      || approval.request_id !== request.request_id
      || approval.source_sha !== request.source_sha
      || approval.image_ref !== request.image_ref
      || approval.client_id !== request.client_id
      || approval.inspect_client_id !== request.inspect_client_id
      || approval.artifact_manifest_blob_sha !== request.artifact_manifest_blob_sha
      || approval.expected_release !== request.expected_release
      || approval.expires_at !== request.expires_at
      || approval.acknowledge_exact_existing_bot_restart !== true
      || approval.gateway_restart_forbidden !== true
      || approval.new_live_authority_granted !== false) {
    throw new Error('pi_owner_cloud_bot_rejoin_identity_mismatch');
  }
  const created = time(request.created_at), expires = time(request.expires_at);
  if (created > now + 120000 || created >= expires || expires <= now
      || expires - created > 3600000 || expires > now + 600000) {
    throw new Error('pi_owner_cloud_bot_rejoin_not_fresh');
  }
  const raw = canonicalPiJson(approval);
  if (te.encode(raw).length > 1600
      || /\b(?:broker_net_qty|password|account_number|private_key)\b/i.test(raw)) {
    throw new Error('pi_owner_cloud_bot_rejoin_private_data_rejected');
  }
  return {request_id: request.request_id, approval_hash: await shaHex(te.encode(raw))};
}

function b64(bytes) {
  let s = '';
  for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b);
  return btoa(s);
}
function unb64(value) {
  const s = atob(value);
  return Uint8Array.from(s, (c) => c.charCodeAt(0));
}
function pem(spki) {
  const s = b64(spki);
  return '-----BEGIN PUBLIC KEY-----\n' + (s.match(/.{1,64}/g) || []).join('\n')
    + '\n-----END PUBLIC KEY-----\n';
}
function safeEq(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  });
}
function requireOwner(env, operator) {
  const email = String(operator?.email || '').trim().toLowerCase();
  const emails = String(env.PI_OWNER_SIGNER_ALLOWED_EMAILS || '').split(',')
    .map((s) => s.trim().toLowerCase()).filter(Boolean);
  if (!email || !emails.length || !emails.includes(email) || !operator?.sub) {
    throw new Error('pi_owner_distinct_operator_allowlist_required');
  }
}
async function requireActivation(env, code) {
  const expected = String(env.PI_OWNER_INIT_CODE_SHA256 || '').trim().toLowerCase();
  if (!SHA64.test(expected) || typeof code !== 'string' || code.length < 24 || code.length > 256
      || !safeEq(await shaHex(te.encode(code)), expected)) {
    throw new Error('pi_owner_independent_activation_required');
  }
}
const ISSUER_STATE='pi_owner_independent_release_issuer_v1';
function staticIssuer(env){return Boolean(env.PI_OWNER_RELEASE_ISSUER_SPKI_B64||env.PI_OWNER_RELEASE_ISSUER_SHA256);}
function issuerEnrollable(env){return env.PI_OWNER_ISSUER_OWNER_ENROLL_ENABLED==='1'&&!staticIssuer(env);}
export class PiOwnerApprovalState {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
  }
  async fetch(request) {
    const url = new URL(request.url);
    try {
      if (request.method === 'GET' && url.pathname === '/status') {
        const key = await this.ctx.storage.get('pi_owner_key_v1');
        const enrollment = await this.ctx.storage.get('pi_owner_enrollment_v1');
        const issuer=await this.ctx.storage.get(ISSUER_STATE);
        return json({ independent_release_issuer_configured:staticIssuer(this.env)||issuer?.active===true,
          independent_release_issuer_fingerprint:staticIssuer(this.env)?this.env.PI_OWNER_RELEASE_ISSUER_SHA256||null:issuer?.active===true?issuer.sha256:null,
          issuer_owner_enrollment_enabled:issuerEnrollable(this.env),
          schema: 'commandcenter.pi.owner_signer_status.v1',
          initialized: Boolean(key), enrolled: Boolean(enrollment),
          public_key_pem: key?.public_key_pem || null,
          public_key_sha256: key?.public_key_sha256 || null,
          signing_enabled: this.env.PI_OWNER_SIGNER_ENABLED === '1',
          github_transport_configured: Boolean(this.env.PI_OWNER_QUEUE_GITHUB_TOKEN),
        });
      }
      if (request.method !== 'POST') return json({error:'pi_owner_route_unsupported'},404);
      const raw = await request.text();
      if (te.encode(raw).length > 8192) return json({error:'pi_owner_payload_oversize'},413);
      const body = JSON.parse(raw);
      // Only the protected Worker's scheduled path calls this DO endpoint.
      // Never forward it through the HTTP owner API or a Git-controlled service.
      const scheduled = url.pathname === '/sign-scheduled-root';
      if (!scheduled) requireOwner(this.env, body.operator);
      if (url.pathname === '/initialize') {
        await requireActivation(this.env, body.activation_code);
        let entry = await this.ctx.storage.get('pi_owner_key_v1');
        if (entry) return json({error:'pi_owner_key_already_initialized'},409);
        const kp = await crypto.subtle.generateKey('Ed25519', true, ['sign', 'verify']);
        const spki = new Uint8Array(await crypto.subtle.exportKey('spki', kp.publicKey));
        const pkcs8 = new Uint8Array(await crypto.subtle.exportKey('pkcs8', kp.privateKey));
        const candidate = {
          private_pkcs8_b64: b64(pkcs8), public_key_pem: pem(spki),
          public_key_sha256: await shaHex(spki),
        };
        const result = await this.ctx.storage.transaction(async (txn) => {
          if (await txn.get('pi_owner_key_v1')) return false;
          await txn.put('pi_owner_key_v1', candidate);
          return true;
        });
        if (!result) return json({error:'pi_owner_key_already_initialized'},409);
        entry = await this.ctx.storage.get('pi_owner_key_v1');
        if (entry?.public_key_sha256 !== candidate.public_key_sha256) throw new Error('pi_owner_key_readback_failed');
        return json({schema:'commandcenter.pi.owner_key_issue.v1',
          public_key_pem: entry.public_key_pem,
          public_key_sha256: entry.public_key_sha256,
          one_time_created: true, pi_root_enrolled: false},201);
      }
      if (url.pathname === '/enroll') {
        await requireActivation(this.env, body.activation_code);
        const entry = await this.ctx.storage.get('pi_owner_key_v1');
        if (!entry || !safeEq(body.pi_enrolled_public_key_sha256, entry.public_key_sha256)
            || body.confirm_independently_enrolled_on_pi !== true) {
          throw new Error('pi_owner_root_enrollment_confirmation_required');
        }
        const current = await this.ctx.storage.get('pi_owner_enrollment_v1');
        if (current) return json({error:'pi_owner_enrollment_already_recorded'},409);
        const enrollment = {key_sha256: entry.public_key_sha256,
          confirmed_by_operator: body.operator.email, confirmed_at_utc: new Date().toISOString(),
          evidence_kind: 'operator-attested-not-pi-attested'};
        await this.ctx.storage.put('pi_owner_enrollment_v1', enrollment);
        return json({recorded: true, pi_root_independent_readback: false},201);
      }
      if (url.pathname === '/admit-issuer' || url.pathname === '/revoke-issuer') {
        if(!issuerEnrollable(this.env)||this.env.PI_OWNER_SIGNER_ENABLED!=='1'||
           this.env.PI_OWNER_NORMAL_RELEASE_ENABLED!=='1'||this.env.PI_OWNER_SCHEDULED_ROOT_PERMIT)
          throw Error('independent_issuer_enrollment_not_admitted');
        const entry=await this.ctx.storage.get('pi_owner_key_v1');
        const enrolled=await this.ctx.storage.get('pi_owner_enrollment_v1');
        if(!entry||!enrolled||entry.public_key_sha256!==enrolled.key_sha256||
           entry.public_key_sha256!==this.env.PI_OWNER_ENROLLED_PUB_SHA256)
          throw Error('pi_owner_trust_anchor_not_activated');
        const admit=url.pathname==='/admit-issuer';
        strictFields(body,admit?['spki_b64','sha256','confirm_independent_custody','operator']:
          ['sha256','confirm_revoke','operator']);
        if(admit){
          if(body.confirm_independent_custody!==true)throw Error('independent_custody_confirmation_required');
          await validateIndependentIssuerIdentity(body.spki_b64,body.sha256,entry.public_key_sha256);
        }else if(body.confirm_revoke!==true||!SHA64.test(String(body.sha256||'')))
          throw Error('issuer_revocation_confirmation_required');
        const record=await this.ctx.storage.transaction(async txn=>{
          const old=await txn.get(ISSUER_STATE);
          if(admit && old?.active===true) {
            if(old.sha256===body.sha256&&old.spki_b64===body.spki_b64)return old;
            throw Error('active_issuer_requires_explicit_revocation');
          }
          if(!admit&&(!old?.active||old.sha256!==body.sha256))throw Error('issuer_revocation_identity_mismatch');
          const next={active:admit,sha256:body.sha256,revision:(old?.revision||0)+1,
            observed_at_utc:new Date().toISOString(),operator_email:body.operator.email,
            ...(admit?{spki_b64:body.spki_b64}:{})};
          await txn.put(ISSUER_STATE,next);
          return next;
        });
        return json({schema:'commandcenter.pi.independent_issuer_admission.v1',
          active:record.active,sha256:record.sha256,revision:record.revision,
          observed_at_utc:record.observed_at_utc},200);
      }
      if (url.pathname === '/sign' || scheduled) {
        let permit = null, issuerRevision=null;
        if (scheduled) {
          strictFields(body,['kind','request','approval','permit_envelope']);
          if (body.kind !== 'root_release') throw Error('scheduled_root_kind_invalid');
          let permitEnv=this.env;
          if(body.permit_envelope!==null&&!staticIssuer(this.env)){
            const issuer=await this.ctx.storage.get(ISSUER_STATE);
            if(!issuerEnrollable(this.env)||issuer?.active!==true)throw Error('independent_issuer_not_enrolled');
            issuerRevision=issuer.revision;
            permitEnv={...this.env,PI_OWNER_RELEASE_ISSUER_SPKI_B64:issuer.spki_b64,
              PI_OWNER_RELEASE_ISSUER_SHA256:issuer.sha256};
          }
          permit = await scheduledRootPermit(permitEnv, body.request, body.permit_envelope);
        }
        if (this.env.PI_OWNER_SIGNER_ENABLED !== '1'
            || !this.env.PI_OWNER_QUEUE_GITHUB_TOKEN
            || (body.kind === 'history_storage'
                && (this.env.PI_OWNER_HISTORY_STORAGE_ENABLED !== '1'
                    || body.approve_exact_storage_consent !== true))
            || (body.kind === 'history_archive'
                && (this.env.PI_OWNER_HISTORY_ARCHIVE_ENABLED !== '1'
                    || body.approve_exact_archive_egress !== true))
            || (body.kind === 'ibkr_bars'
                && (this.env.PI_OWNER_IBKR_BARS_ENABLED !== '1'
                    || body.approve_exact_bars_readonly !== true))) {
          throw new Error('pi_owner_protected_activation_incomplete');
        }
        const entry = await this.ctx.storage.get('pi_owner_key_v1');
        const enrolled = await this.ctx.storage.get('pi_owner_enrollment_v1');
        if (!entry || !enrolled || enrolled.key_sha256 !== entry.public_key_sha256
            || (!scheduled && body.kind !== 'history_storage' && body.kind !== 'history_archive' && body.kind !== 'ibkr_bars' && body.approve_exact_release !== true)
            || !safeEq(String(this.env.PI_OWNER_ENROLLED_PUB_SHA256 || ''), entry.public_key_sha256)) {
          throw new Error('pi_owner_trust_anchor_not_activated');
        }
        const accepted = body.kind === 'root_release'
          ? await validatePiCloudRootReleaseApproval(body.approval, body.request)
          : body.kind === 'rejoin'
            ? await validatePiCloudBotRejoinApproval(body.approval, body.request)
            : body.kind === 'history_storage'
              ? await validatePiHistoryStorageConsent(body.approval, body.request)
              : body.kind === 'history_archive'
                ? await validatePiHistoryArchiveEnrollment(body.approval, body.request)
                : body.kind === 'ibkr_bars'
                  ? await validatePiBarsApproval(body.approval, body.request)
                  : await validatePiOwnerApproval(body.kind, body.approval, body.request);
        const storageKey = 'pi_owner_issued_v1/' + accepted.request_id;
        const permitKey = permit ? 'pi_owner_scheduled_permit_v1/' + permit.permit_id : null;
        const previous = await this.ctx.storage.get(storageKey);
        if (permitKey) {
          const used = await this.ctx.storage.get(permitKey);
          if (used && (used.request_id !== accepted.request_id
              || used.approval_hash !== accepted.approval_hash))
            throw Error('scheduled_root_permit_consumed');
          if (previous && (!used || previous.permit_id !== permit.permit_id))
            throw Error('scheduled_root_existing_grant_not_bound');
        }
        if (previous) {
          if (previous.approval_hash !== accepted.approval_hash) {
            return json({error:'pi_owner_request_id_replay_conflict'},409);
          }
          return json({schema:'commandcenter.pi.owner_grant_issued.v1',
            signed_grant:previous.signed_grant, recovered:true,
            key_sha256:entry.public_key_sha256, request_id:accepted.request_id});
        }
        const key = await crypto.subtle.importKey('pkcs8',
          unb64(entry.private_pkcs8_b64), 'Ed25519', false, ['sign']);
        const signature = await crypto.subtle.sign('Ed25519', key,
          te.encode(DOMAINS[body.kind] + canonicalPiJson(body.approval)));
        const signedGrant = {...body.approval, key_id: KEY_ID, signature_b64: b64(signature)};
        const result = await this.ctx.storage.transaction(async (txn) => {
          if(issuerRevision!==null){
            const current=await txn.get(ISSUER_STATE);
            if(current?.active!==true||current.revision!==issuerRevision)throw Error('independent_issuer_changed_before_issue');
          }
          if (await txn.get(storageKey)) return false;
          if (permitKey) {
            if (await txn.get(permitKey)) return false;
            // Consume the independent permit atomically with its one grant.
            // Retries may recover the identical grant, never issue a new ID.
            await txn.put(permitKey,{request_id:accepted.request_id,
              approval_hash:accepted.approval_hash});
          }
          await txn.put(storageKey, {approval_hash:accepted.approval_hash,
            signed_grant:signedGrant, issued_at_utc:new Date().toISOString(),
            operator_email:scheduled?null:body.operator.email, kind:body.kind,
            authorization_class:scheduled?'neutral_scheduled_permit':'access_owner',
            permit_id:permit?.permit_id||null});
          return true;
        });
        if (!result) return json({error:'pi_owner_concurrent_issue_retry'},409);
        return json({schema:'commandcenter.pi.owner_grant_issued.v1',
          signed_grant:signedGrant, recovered:false,
          key_sha256:entry.public_key_sha256, request_id:accepted.request_id},201);
      }
      return json({error:'pi_owner_route_unsupported'},404);
    } catch (error) {
      return json({error:String(error?.message || 'pi_owner_rejected')},403);
    }
  }
}
async function githubFile(token, path, ref = QUEUE_REF) {
  const url = 'https://api.github.com/repos/' + QUEUE_REPO + '/contents/' + path
    + '?ref=' + encodeURIComponent(ref);
  const response = await fetch(url, {
    headers: {'authorization':'Bearer ' + token, 'accept':'application/vnd.github+json',
      'x-github-api-version':'2022-11-28','user-agent':'commandcenter-pi-owner-authority-v1',
      'cache-control':'no-cache, no-store, max-age=0'}, redirect:'manual',
  });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error('pi_owner_private_queue_read_unavailable');
  const doc = await response.json();
  if (!SHA40.test(doc.sha) || typeof doc.content !== 'string' || doc.encoding !== 'base64') {
    throw new Error('pi_owner_private_queue_snapshot_invalid');
  }
  return {sha:doc.sha, text:new TextDecoder().decode(unb64(doc.content.replace(/\s/g,'')))};
}
function queueSlotFree(old, newRequestId, now) {
  if (!old) return true;
  let previous;
  try { previous = JSON.parse(old.text); }
  catch { return false; }
  if (!REQ.test(previous?.request_id || '')) return false;
  if (previous.request_id === newRequestId) return false;
  const expiry = Date.parse(previous.expires_at || '');
  return Number.isFinite(expiry) && expiry <= now - 120000;
}
async function githubPut(token, path, doc, old, serialize=canonicalPiJson) {
  const body = {message:'ccpi owner-signed exact approval: protected phone action',
    content:b64(te.encode(serialize(doc))), branch:QUEUE_REF};
  if (old) body.sha = old.sha;
  const url = 'https://api.github.com/repos/' + QUEUE_REPO + '/contents/' + path;
  const response = await fetch(url, {
    method:'PUT', redirect:'manual',
    headers:{'authorization':'Bearer ' + token, 'accept':'application/vnd.github+json',
      'content-type':'application/json', 'x-github-api-version':'2022-11-28','user-agent':'commandcenter-pi-owner-authority-v1'},
    body:JSON.stringify(body),
  });
  if (!response.ok) throw new Error('pi_owner_private_queue_write_failed');
  const result = await response.json();
  if (!SHA40.test(result?.content?.sha || '') || !SHA40.test(result?.commit?.sha || '')) {
    throw new Error('pi_owner_private_queue_write_unverified');
  }
  const expected = {sha:result.content.sha, text:serialize(doc)};
  const exact = observed => observed?.sha === expected.sha && observed.text === expected.text;
  // Verify the bytes from the immutable commit returned by this single PUT.
  // Never treat a stale moving-branch response as a failed write to replay.
  if (!exact(await githubFile(token, path, result.commit.sha))) {
    throw new Error('pi_owner_private_queue_immutable_readback_mismatch');
  }
  // The executable second write still requires exact current branch visibility.
  // Only the known old snapshot (including prior absence) is retryable.
  // Any third value is a concurrent conflict, not a stale read to ignore.
  for (const delay of [0, 100, 300, 600]) {
    if (delay) await new Promise(resolve => setTimeout(resolve, delay));
    const observed = await githubFile(token, path);
    if (exact(observed)) return expected.sha;
    const unchanged = old ? observed?.sha === old.sha && observed.text === old.text : observed === null;
    if (!unchanged) throw new Error('pi_owner_private_queue_readback_conflict');
  }
  throw new Error('pi_owner_private_queue_readback_mismatch');
}
export async function publishPiOwnerGrant(env, kind, approval, request, signedGrant) {
  const token = String(env.PI_OWNER_QUEUE_GITHUB_TOKEN || '');
  if (token.length < 20) throw new Error('pi_owner_queue_credential_missing');
  if (kind === 'rejoin') await validatePiCloudBotRejoinApproval(approval, request);
  else await validatePiOwnerApproval(kind, approval, request);
  if (signedGrant?.key_id !== KEY_ID || signedGrant?.signature_b64?.length < 80) {
    throw new Error('pi_owner_signed_grant_missing');
  }
  const fields = kind === 'bootstrap' ? B_FIELDS : kind === 'rejoin' ? REJOIN_APPROVAL_FIELDS : R_FIELDS;
  if (!object(signedGrant) || Object.keys(signedGrant).length !== fields.length + 2) {
    throw new Error('pi_owner_signed_grant_shape_mismatch');
  }
  for (const key of [...fields, 'key_id', 'signature_b64']) {
    if (!Object.hasOwn(signedGrant, key)) throw new Error('pi_owner_signed_grant_incomplete');
  }
  const requestOld = await githubFile(token, REQUEST_PATH);
  const grantPath = APPROVAL_PATHS[kind];
  const grantOld = await githubFile(token, grantPath);
  const oldGrantExact = grantOld?.text === canonicalPiJson(signedGrant);
  const oldRequestExact = requestOld?.text === canonicalPiJson(request);
  // An interrupted approval-first write may be resumed only with byte-for-byte
  // identical content. Changed requests under an existing ID always fail.
  if ((!oldRequestExact && !queueSlotFree(requestOld, request.request_id, Date.now()))
      || (!oldGrantExact && !queueSlotFree(grantOld, request.request_id, Date.now()))) {
    throw new Error('pi_owner_private_queue_occupied_or_replay');
  }
  if (oldRequestExact && !oldGrantExact) {
    throw new Error('pi_owner_request_exists_without_matching_grant');
  }
  const grantBlob = oldGrantExact ? grantOld.sha
    : await githubPut(token, grantPath, signedGrant, grantOld);
  // Approval first; the Pi never sees a mutating request without its exact grant.
  if (!oldRequestExact && !(Date.parse(request.expires_at) > Date.now())) throw new Error('pi_owner_request_not_fresh');
  const requestBlob = oldRequestExact ? requestOld.sha
    : await githubPut(token, REQUEST_PATH, request, requestOld);
  return {schema:'commandcenter.pi.owner_grant_dispatched.v1',
    request_id:request.request_id, kind, branch:QUEUE_REF,
    signed_grant_blob_sha:grantBlob, request_blob_sha:requestBlob,
    recovered_exact_same_id: Boolean(oldRequestExact || oldGrantExact),
    root_receipt_verified:false, protected_mutation_claimed:false};
}

export async function readPiOwnerRootReceipt(env, requestId) {
  if (typeof requestId !== 'string' || !REQ.test(requestId)) {
    throw new Error('pi_owner_result_request_id_invalid');
  }
  const token = String(env.PI_OWNER_QUEUE_GITHUB_TOKEN || '');
  if (token.length < 20) throw new Error('pi_owner_queue_credential_missing');
  const resultPath = 'pi-node/bot-release-results/' + requestId + '.json';
  const url = 'https://api.github.com/repos/' + QUEUE_REPO + '/contents/'
    + resultPath + '?ref=pi-node-outbox';
  const response = await fetch(url, {
    headers: {'authorization':'Bearer ' + token, 'accept':'application/vnd.github+json',
      'x-github-api-version':'2022-11-28','user-agent':'commandcenter-pi-owner-authority-v1'}, redirect:'manual',
  });
  if (response.status === 404) {
    return {schema:'commandcenter.pi.owner_root_result_projection.v1',
      request_id:requestId, status:'PENDING', root_receipt_verified:false};
  }
  if (!response.ok) throw new Error('pi_owner_root_outbox_unavailable');
  const doc = await response.json();
  if (!SHA40.test(doc?.sha || '') || doc.encoding !== 'base64'
      || typeof doc.content !== 'string' || doc.size > 8192) {
    throw new Error('pi_owner_root_receipt_file_invalid');
  }
  const raw = new TextDecoder().decode(unb64(doc.content.replace(/\s/g, '')));
  if (te.encode(raw).length > 8192) throw new Error('pi_owner_root_receipt_oversize');
  const receipt = JSON.parse(raw);
  if (receipt?.schema !== 'commandcenter.pi.bot_release_result.v1'
      || receipt.request_id !== requestId
      || receipt.node_id !== 'cc-pi4'
      || !['passed','failed','indeterminate'].includes(receipt.status)) {
    throw new Error('pi_owner_root_receipt_identity_invalid');
  }
  const status = receipt.status;
  return {
    schema:'commandcenter.pi.owner_root_result_projection.v1',
    request_id:requestId,
    action:typeof receipt.action === 'string' ? receipt.action : null,
    status, root_receipt_verified:true,
    source_sha:typeof receipt.source_sha === 'string' ? receipt.source_sha : null,
    finished_at:typeof receipt.finished_at === 'string' ? receipt.finished_at : null,
    // Git source readback is not an independent attest of active Docker state.
    production_readback_verified:false,
  };
}


// Root-agent one-shot updates use a distinct fixed inbox + Ed25519 domain.
// The caller must verify the owner's *device-held* detached signature before
// reaching this transport. The existing Pi root worker re-verifies independently.
export async function publishPiRootReleaseGrant(env, request, signedGrant, requirePriorTerminal=false) {
  const token=String(env.PI_OWNER_QUEUE_GITHUB_TOKEN||'');
  if(token.length<20)throw new Error('pi_owner_queue_credential_missing');
  const requestPath='pi-node/release-request.json';
  const grantPath='pi-node/release-signed-approval.json';
  const priorReq=await githubFile(token,requestPath);
  const priorGrant=await githubFile(token,grantPath);
  if(!REQ.test(request.request_id)||signedGrant.request_id!==request.request_id){
    throw new Error('pi_owner_release_identity_invalid');
  }
  const oldGrantExact=priorGrant?.text===canonicalPiJson(signedGrant);
  const oldRequestExact=priorReq?.text===canonicalPiJson(request);
  if(requirePriorTerminal && !oldRequestExact){
    if(!priorReq)throw Error('scheduled_root_prior_request_missing');
    const previous=JSON.parse(priorReq.text);
    const terminal=await readPiRootReleaseReceipt(env,previous.request_id);
    const priorIdentity=terminal.root_receipt_verified===true&&terminal.replay_allowed===false&&
      terminal.source_sha===previous.source_sha&&terminal.predecessor===previous.expected_release;
    // A fresh independently signed permit may request recovery of the same
    // predecessor after a known failure. The root journal, not this projection,
    // determines whether the accepted generation is actually stable.
    const priorPassed=terminal.status==='passed'&&terminal.accepted_generation===request.expected_release;
    const priorFailed=terminal.status==='failed'&&previous.expected_release===request.expected_release;
    if(!priorIdentity||!(priorPassed||priorFailed))
      throw Error('scheduled_root_prior_terminal_or_generation_unverified');
  }
  if ((!oldRequestExact && !queueSlotFree(priorReq,request.request_id,Date.now()))
      ||(!oldGrantExact && !queueSlotFree(priorGrant,request.request_id,Date.now()))) {
    throw new Error('pi_owner_root_release_queue_occupied_or_replay');
  }
  if (oldRequestExact && !oldGrantExact) {
    throw new Error('pi_owner_root_request_exists_without_matching_grant');
  }
  const grantSha=oldGrantExact?priorGrant.sha
    :await githubPut(token,grantPath,signedGrant,priorGrant);
  if (!oldRequestExact && !(Date.parse(request.expires_at) > Date.now())) throw new Error('pi_owner_cloud_root_release_not_fresh');
  const requestSha=oldRequestExact?priorReq.sha
    :await githubPut(token,requestPath,request,priorReq);
  return {schema:'commandcenter.pi.root_device_grant_dispatched.v1',
    action:'pi.release.apply',request_id:request.request_id,
    branch:QUEUE_REF,signed_grant_blob_sha:grantSha,request_blob_sha:requestSha,
    recovered_exact_same_id:Boolean(oldRequestExact||oldGrantExact),
    root_receipt_verified:false,protected_mutation_claimed:false};
}

export async function readPiRootReleaseReceipt(env,requestId) {
  if(typeof requestId!=='string'||!REQ.test(requestId)){
    throw new Error('pi_owner_release_receipt_request_invalid');
  }
  const token=String(env.PI_OWNER_QUEUE_GITHUB_TOKEN||'');
  if(token.length<20)throw new Error('pi_owner_queue_credential_missing');
  const path='pi-node/release-results/'+requestId+'.json';
  const url='https://api.github.com/repos/'+QUEUE_REPO+'/contents/'
    +path+'?ref=pi-node-outbox';
  const response=await fetch(url,{
    headers:{'authorization':'Bearer '+token,'accept':'application/vnd.github+json',
      'x-github-api-version':'2022-11-28','user-agent':'commandcenter-pi-owner-authority-v1'},redirect:'manual',
  });
  if(response.status===404)return{
    schema:'commandcenter.pi.root_release_result_projection.v1',
    request_id:requestId,status:'PENDING',root_receipt_verified:false};
  if(!response.ok)throw new Error('pi_owner_root_release_receipt_http_'+response.status);
  const file=await response.json();
  if(!SHA40.test(file?.sha||'')||file.encoding!=='base64'
      ||typeof file.content!=='string'||file.size>8192){
    throw new Error('pi_owner_root_release_receipt_invalid');
  }
  const raw=new TextDecoder().decode(unb64(file.content.replace(/\s/g,'')));
  if(te.encode(raw).length>8192)throw new Error('pi_owner_root_release_receipt_oversize');
  const receipt=JSON.parse(raw);
  if(receipt.schema!=='commandcenter.pi.release_result.v1'
      ||receipt.node_id!=='cc-pi4'||receipt.request_id!==requestId
      ||receipt.action!=='pi.release.apply'
      ||!['passed','failed','indeterminate'].includes(receipt.status)){
    throw new Error('pi_owner_root_release_receipt_identity_invalid');
  }
  return {schema:'commandcenter.pi.root_release_result_projection.v1',
    request_id:requestId,action:receipt.action,status:receipt.status,
    source_sha:typeof receipt.source_sha==='string'?receipt.source_sha:null,
    predecessor:typeof receipt.predecessor==='string'?receipt.predecessor:null,
    finished_at:typeof receipt.finished_at==='string'?receipt.finished_at:null,
    accepted_generation:receipt.status==='passed'&&receipt.replay_allowed===false?(/^exact main source accepted; new generation (r[0-9a-f]{12})$/.exec(String(receipt.message||''))?.[1]||null):null,
    replay_allowed:receipt.replay_allowed===false?false:null,
    root_receipt_verified:true,active_generation_readback_verified:false};
}


/** Private owner-reviewed approval-first mailbox using the existing Git queue.
 * No public route, new DO, new Git credential or root mutation at publication.
 */
export async function publishPiStorageConsentGrant(env, request, signedGrant) {
  const token = String(env.PI_OWNER_QUEUE_GITHUB_TOKEN || '');
  if (token.length < 20) throw new Error('pi_owner_queue_credential_missing');
  const {key_id, signature_b64, ...unsigned} = signedGrant || {};
  await validatePiHistoryStorageConsent(unsigned, request);
  if (key_id !== KEY_ID || typeof signature_b64 !== 'string'
      || !/^[A-Za-z0-9+/]{86}==$/i.test(signature_b64)) {
    throw new Error('pi_owner_history_storage_signature_shape_invalid');
  }
  const priorRequest = await githubFile(token, STORAGE_REQUEST);
  const priorGrant = await githubFile(token, STORAGE_GRANT);
  const oldReqExact = priorRequest?.text === canonicalPiJson(request);
  const oldGrantExact = priorGrant?.text === canonicalPiJson(signedGrant);
  if ((!oldReqExact && !queueSlotFree(priorRequest, request.request_id, Date.now()))
      || (!oldGrantExact && !queueSlotFree(priorGrant, request.request_id, Date.now()))
      || (oldReqExact && !oldGrantExact)) {
    throw new Error('pi_owner_history_storage_queue_occupied_or_replay');
  }
  const grantBlob = oldGrantExact ? priorGrant.sha
    : await githubPut(token, STORAGE_GRANT, signedGrant, priorGrant);
  if (!oldReqExact && !(Date.parse(request.expires_at) > Date.now())) throw new Error('pi_owner_history_storage_expired_or_overlong');
  const requestBlob = oldReqExact ? priorRequest.sha
    : await githubPut(token, STORAGE_REQUEST, request, priorRequest);
  return {
    schema:'commandcenter.pi.history_storage_consent_dispatch.v1',
    action:request.action,
    request_id:request.request_id, branch:QUEUE_REF,
    signed_grant_blob_sha:grantBlob, request_blob_sha:requestBlob,
    recovered_exact_same_id:Boolean(oldReqExact || oldGrantExact),
    root_receipt_verified:false, maintenance_batch_verified:false,
    broker_mutation_attempted:false, protected_mutation_claimed:false,
  };
}

export async function publishPiHistoryArchiveGrant(env,request,signedGrant) {
  const token=String(env.PI_OWNER_QUEUE_GITHUB_TOKEN||'');
  if(token.length<20)throw Error('pi_owner_queue_credential_missing');
  const {key_id,signature_b64,...unsigned}=signedGrant||{};
  await validatePiHistoryArchiveEnrollment(unsigned,request);
  if(key_id!==KEY_ID||typeof signature_b64!=='string'||!/^[A-Za-z0-9+/]{86}==$/.test(signature_b64))throw Error('pi_owner_archive_signature_shape_invalid');
  const priorRequest=await githubFile(token,ARCHIVE_REQUEST),priorGrant=await githubFile(token,ARCHIVE_GRANT);
  const oldReqExact=priorRequest?.text===canonicalPiJson(request),oldGrantExact=priorGrant?.text===canonicalPiJson(signedGrant);
  // Prior exact terminal or expired dispatch only; never mix a new request
  // with an old signature. Revoke remains separately owner-reviewed.
  let priorTerminal=false;
  if(priorRequest&&priorGrant&&!oldReqExact&&!oldGrantExact){
    try{
      const oldReq=JSON.parse(priorRequest.text),oldGrant=JSON.parse(priorGrant.text);
      if(oldReq.request_id===oldGrant.request_id&&oldReq.request_id!==request.request_id){
        const observed=await readPiHistoryArchiveReceipt(env,oldReq.request_id);
        priorTerminal=observed.root_receipt_verified===true&&observed.request_id===oldReq.request_id&&observed.action===oldReq.action&&observed.expected_release===oldReq.expected_release&&observed.request_sha256===await shaHex(te.encode(canonicalPiJson(oldReq)))&&observed.grant_sha256===await shaHex(te.encode(canonicalPiJson(oldGrant)))&&['passed','failed','indeterminate'].includes(observed.status);
      }
    }catch{}
  }
  if((!oldReqExact&&!priorTerminal&&!queueSlotFree(priorRequest,request.request_id,Date.now()))
     ||(!oldGrantExact&&!priorTerminal&&!queueSlotFree(priorGrant,request.request_id,Date.now()))
     ||(oldReqExact&&!oldGrantExact))throw Error('pi_owner_archive_queue_occupied_or_replay');
  const grantBlob=oldGrantExact?priorGrant.sha:await githubPut(token,ARCHIVE_GRANT,signedGrant,priorGrant);
  if(!oldReqExact&&!(Date.parse(request.expires_at)>Date.now()))throw Error('pi_owner_archive_not_fresh');
  const requestBlob=oldReqExact?priorRequest.sha:await githubPut(token,ARCHIVE_REQUEST,request,priorRequest);
  return {schema:'commandcenter.pi.history_archive.dispatch.v1',action:request.action,
    request_id:request.request_id,branch:QUEUE_REF,signed_grant_blob_sha:grantBlob,
    request_blob_sha:requestBlob,root_policy_verified:false,deletion_authorized:false,broker_mutation_attempted:false};
}

export async function readPiHistoryArchiveReceipt(env,requestId){
  if(typeof requestId!=='string'||!REQ.test(requestId))throw Error('pi_owner_archive_receipt_id_invalid');
  const token=String(env.PI_OWNER_QUEUE_GITHUB_TOKEN||'');
  if(token.length<20)throw Error('pi_owner_queue_credential_missing');
  const url='https://api.github.com/repos/'+QUEUE_REPO+'/contents/pi-node/history-archive-results/'+requestId+'.json?ref=pi-node-outbox';
  const response=await fetch(url,{redirect:'manual',headers:{authorization:'Bearer '+token,accept:'application/vnd.github+json','x-github-api-version':'2022-11-28','user-agent':'commandcenter-pi-owner-authority-v1'}});
  if(response.status===404)return {schema:'commandcenter.pi.history_archive.receipt_projection.v1',request_id:requestId,status:'PENDING',root_receipt_verified:false};
  if(!response.ok)throw Error('pi_owner_archive_receipt_http_'+response.status);
  const file=await response.json();
  if(!SHA40.test(file?.sha||'')||file.encoding!=='base64'||typeof file.content!=='string'||!Number.isInteger(file.size)||file.size<1||file.size>8192)throw Error('pi_owner_archive_receipt_shape');
  const r=JSON.parse(new TextDecoder().decode(unb64(file.content.replace(/\s/g,''))));
  if(r?.schema!=='commandcenter.pi.history_archive.enrollment_result.v1'||r.node_id!=='cc-pi4'||r.request_id!==requestId
    ||!['pi.storage.archive_egress.enroll','pi.storage.archive_egress.revoke'].includes(r.action)
    ||!/^r[0-9a-f]{12}$/.test(r.expected_release)||r.scope!==ARCHIVE_SCOPE||!SHA64.test(r.policy_source_sha256)
    ||!SHA64.test(r.request_sha256)||!SHA64.test(r.grant_sha256)||!REQ.test(r.enrollment_id||'')
    ||!['passed','failed','indeterminate'].includes(r.status)||r.replay_allowed!==false||r.deletion_authorized!==false||r.broker_mutation_attempted!==false
    ||(r.status==='passed'&&(r.root_policy_verified!==true||r.mode!==(r.action.endsWith('.revoke')?'REVOKED':'UNTIL_REVOKED_OR_POLICY_DRIFT'))))
    throw Error('pi_owner_archive_receipt_identity_mismatch');
  return {schema:'commandcenter.pi.history_archive.receipt_projection.v1',request_id:requestId,action:r.action,expected_release:r.expected_release,status:r.status,mode:r.mode,request_sha256:r.request_sha256,grant_sha256:r.grant_sha256,root_receipt_verified:true,deletion_authorized:false};
}

export async function readPiStorageConsentReceipt(env, requestId) {
  if (typeof requestId !== 'string' || !REQ.test(requestId)) {
    throw new Error('pi_owner_history_storage_receipt_id_invalid');
  }
  const token = String(env.PI_OWNER_QUEUE_GITHUB_TOKEN || '');
  if (token.length < 20) throw new Error('pi_owner_queue_credential_missing');
  const path = 'pi-node/storage-consent-results/' + requestId + '.json';
  const url = 'https://api.github.com/repos/' + QUEUE_REPO + '/contents/'
    + path + '?ref=pi-node-outbox';
  const response = await fetch(url, {redirect:'manual',
    headers:{authorization:'Bearer ' + token, accept:'application/vnd.github+json',
      'x-github-api-version':'2022-11-28','user-agent':'commandcenter-pi-owner-authority-v1'}});
  if (response.status === 404) {
    return {schema:'commandcenter.pi.history_storage_consent_projection.v1',
      request_id:requestId, status:'PENDING', root_receipt_verified:false};
  }
  if (!response.ok) throw new Error('pi_owner_history_storage_receipt_http_'+response.status);
  const file = await response.json();
  if (!SHA40.test(file?.sha || '') || file.encoding !== 'base64'
      || typeof file.content !== 'string' || file.size > 8192) {
    throw new Error('pi_owner_history_storage_receipt_file_invalid');
  }
  const raw = new TextDecoder().decode(unb64(file.content.replace(/\s/g,'')));
  if (te.encode(raw).length > 8192) throw new Error('pi_owner_history_storage_receipt_oversize');
  const receipt = JSON.parse(raw);
  const validPassedCode =
    (receipt.action === 'pi.storage.maintenance_consent.apply'
      && receipt.code === 'CONSENT_ROOT_READBACK_VERIFIED')
    || (receipt.action === 'pi.storage.maintenance_consent.apply_standing'
      && receipt.code === 'STANDING_CONSENT_ROOT_READBACK_VERIFIED')
    || (receipt.action === 'pi.storage.maintenance_consent.revoke'
      && ['CONSENT_REVOKED','CONSENT_ALREADY_ABSENT'].includes(receipt.code));
  const expiryValid = typeof receipt?.expires_at === 'string'
    && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|\+00:00)$/.test(receipt.expires_at)
    && Number.isFinite(Date.parse(receipt.expires_at));
  const releaseValid = /^r[0-9a-f]{12}$/.test(receipt?.release_id || '');
  if (receipt?.schema !== 'commandcenter.pi.history_storage_consent_result.v1'
      || receipt.node_id !== 'cc-pi4' || receipt.request_id !== requestId
      || !['pi.storage.maintenance_consent.apply',
              'pi.storage.maintenance_consent.revoke',
              'pi.storage.maintenance_consent.apply_standing'].includes(receipt.action)
      || !['passed','failed','indeterminate'].includes(receipt.status)
      || receipt.replay_allowed !== false
      || receipt.read_only !== false
      || receipt.broker_mutation_attempted !== false
      || receipt.gateway_mutation_attempted !== false
      || receipt.unique_content_deleted !== false
      || (!releaseValid && (receipt.status === 'passed' || receipt.release_id !== null))
      || (!expiryValid && (receipt.status === 'passed' || receipt.expires_at !== null))
      || !storageScopeMatches(receipt)
      || !SHA64.test(receipt.request_sha256 || '')
      || (receipt.status === 'passed'
        && (!SHA64.test(receipt.signed_grant_sha256 || '') || !validPassedCode))) {
    throw new Error('pi_owner_history_storage_receipt_identity_invalid');
  }
  return {
    schema:'commandcenter.pi.history_storage_consent_projection.v1',
    request_id:requestId, action:receipt.action, status:receipt.status, scope:receipt.scope,
    code:typeof receipt.code==='string'?receipt.code:null,
    release_id:typeof receipt.release_id==='string'?receipt.release_id:null,
    expires_at:typeof receipt.expires_at==='string'?receipt.expires_at:null,
    finished_at:typeof receipt.finished_at==='string'?receipt.finished_at:null,
    ...(receipt.action === 'pi.storage.maintenance_consent.apply_standing'
      ? {authorization_mode:'UNTIL_REVOKED_OR_POLICY_DRIFT',
         standing_consent_verified:receipt.status==='passed'
            && receipt.code==='STANDING_CONSENT_ROOT_READBACK_VERIFIED',
         dispatch_expires_at:receipt.expires_at}:{}),
    root_receipt_verified:true, maintenance_batch_verified:false,
    protected_release_verified:false,
  };
}

const BAR_REQ='pi-node/ibkr-bars-request.json', BAR_GRANT='pi-node/ibkr-bars-signed-approval.json';
const BAR_ACTION='pi.ibkr_bars_readonly', BAR_SCHEMA='commandcenter.pi.ibkr_bars_readonly_request.v1',
 BAR_APPROVAL='commandcenter.pi.ibkr_bars_readonly_approval.v1', BAR_RESULT='commandcenter.pi.ibkr_bars_readonly_result.v1';
const BAR_ID=/^[A-Za-z0-9._:-]{12,96}$/;
const BAR_FIELDS=['schema','node_id','action','request_id','run_id','source_repo','source_sha','expected_release',
 'created_at','expires_at','contracts','bar_size_setting','duration_str','recipient_b64','recipient_key_id'];
const BAR_CONTRACT=['symbol','secType','conId','exchange','currency'];
const BAR_EXTRA=['lastTradeDateOrContractMonth','right','strike','multiplier','tradingClass','localSymbol','primaryExchange'];
// Bound strike precision to a Python/JS canonical decimal intersection.
// No numeric relaxation in the existing approval or other request domains.
function barStrike(v){return typeof v==='number'&&Number.isFinite(v)&&v>=0.0001&&v<=1000000&&Math.round(v*10000)/10000===v;}
function barStable(v,key){
 if(Array.isArray(v))return v.map(x=>barStable(x));
 if(object(v))return Object.fromEntries(Object.keys(v).sort().map(k=>[k,barStable(v[k],k)]));
 if(key==='strike'&&barStrike(v))return v;
 return stable(v);
}
export function canonicalPiBarsJson(value){return JSON.stringify(barStable(value))+'\n';}
export async function unsignedPiBarsGrant(request){
 return {schema:BAR_APPROVAL,node_id:'cc-pi4',request_id:request.request_id,
  request_sha256:await shaHex(te.encode(canonicalPiBarsJson(request))),source_sha:request.source_sha,
  expected_release:request.expected_release,expires_at:request.expires_at,readonly_only:true,no_broker_mutation:true};
}
export async function validatePiBarsApproval(approval,req,now=Date.now()){
 strictFields(req,BAR_FIELDS);
 strictFields(approval,['schema','node_id','request_id','request_sha256','source_sha','expected_release','expires_at','readonly_only','no_broker_mutation']);
 if(req.schema!==BAR_SCHEMA||req.action!==BAR_ACTION||req.node_id!=='cc-pi4'||req.source_repo!=='XoticHaze/CommandCenter'
  ||typeof req.request_id!=='string'||!BAR_ID.test(req.request_id)||typeof req.run_id!=='string'||!/^[0-9]{17}$/.test(req.run_id)
  ||typeof req.source_sha!=='string'||!SHA40.test(req.source_sha)||typeof req.expected_release!=='string'||!/^r[0-9a-f]{12}$/.test(req.expected_release)
  ||!['1 min','2 mins','3 mins','5 mins','10 mins','15 mins','30 mins','1 hour'].includes(req.bar_size_setting)
  ||!['1800 S','3600 S','1 D','2 D'].includes(req.duration_str))throw Error('pi_owner_bars_scope_mismatch');
 const start=time(req.created_at),end=time(req.expires_at);
 if(start>now+90000||start>=end||end<=now||end-start>1200000)throw Error('pi_owner_bars_not_fresh');
 if(!Array.isArray(req.contracts)||req.contracts.length<1||req.contracts.length>3)throw Error('pi_owner_bars_contract_count');
 const names=new Set(),mult=v=>typeof v==='string'&&/^[0-9]{1,9}$/.test(v)&&Number(v)>0;
 for(const c of req.contracts){
  if(!object(c)||!BAR_CONTRACT.every(k=>Object.hasOwn(c,k))||Object.keys(c).some(k=>![...BAR_CONTRACT,...BAR_EXTRA].includes(k))
   ||typeof c.symbol!=='string'||!/^[A-Z][A-Z0-9.-]{0,23}$/.test(c.symbol)||names.has(c.symbol)
   ||!['STK','FUT','OPT'].includes(c.secType)||!Number.isSafeInteger(c.conId)||c.conId<1||c.conId>2147483647
   ||typeof c.exchange!=='string'||!/^[A-Z0-9.]{2,16}$/.test(c.exchange)
   ||typeof c.currency!=='string'||!/^[A-Z]{3}$/.test(c.currency))throw Error('pi_owner_bars_exact_contract_required');
  names.add(c.symbol);
  const exp=Object.hasOwn(c,'lastTradeDateOrContractMonth');
  if(c.secType==='STK'?exp:(!exp||typeof c.lastTradeDateOrContractMonth!=='string'||!/^[0-9]{6}(?:[0-9]{2})?$/.test(c.lastTradeDateOrContractMonth)))
   throw Error('pi_owner_bars_expiry_invalid');
  if(c.secType==='OPT'){
   if(!['C','P'].includes(c.right)||!barStrike(c.strike)||!mult(c.multiplier))throw Error('pi_owner_bars_option_identity_required');
  }else if(Object.hasOwn(c,'right')||Object.hasOwn(c,'strike')||(Object.hasOwn(c,'multiplier')&&(c.secType!=='FUT'||!mult(c.multiplier))))
   throw Error('pi_owner_bars_contract_fields');
  for(const k of ['tradingClass','localSymbol','primaryExchange'])if(Object.hasOwn(c,k)&&(typeof c[k]!=='string'||!/^[A-Za-z0-9 ._-]{1,40}$/.test(c[k])))throw Error('pi_owner_bars_contract_fields');
 }
 const key=req.recipient_b64;
 if(typeof key!=='string'||!/^[A-Za-z0-9+/]{43}=$/.test(key)||unb64(key).length!==32||b64(unb64(key))!==key||unb64(key).every(x=>x===0)
  ||req.recipient_key_id!=='sha256:'+await shaHex(unb64(key)))throw Error('pi_owner_bars_recipient_fingerprint_invalid');
 if(te.encode(canonicalPiBarsJson(req)).length>8192)throw Error('pi_owner_bars_request_oversize');
 if(canonicalPiJson(approval)!==canonicalPiJson(await unsignedPiBarsGrant(req)))throw Error('pi_owner_bars_approval_identity_mismatch');
 return {request_id:req.request_id,approval_hash:await shaHex(te.encode(canonicalPiJson(approval)))};
}
export async function publishPiBarsGrant(env,req,signedGrant){
 const token=String(env.PI_OWNER_QUEUE_GITHUB_TOKEN||'');
 if(token.length<20)throw Error('pi_owner_queue_credential_missing');
 const {key_id,signature_b64,...unsigned}=signedGrant||{};
 await validatePiBarsApproval(unsigned,req);
 if(key_id!==KEY_ID||typeof signature_b64!=='string'||!/^[A-Za-z0-9+/]{86}==$/.test(signature_b64))throw Error('pi_owner_bars_signature_shape_invalid');
 const priorReq=await githubFile(token,BAR_REQ),priorGrant=await githubFile(token,BAR_GRANT);
 const oldReqExact=priorReq?.text===canonicalPiBarsJson(req),oldGrantExact=priorGrant?.text===canonicalPiJson(signedGrant);
 let priorTerminal=false;
 if(priorReq&&priorGrant&&!oldReqExact&&!oldGrantExact){
  try{
   const oldReq=JSON.parse(priorReq.text),oldGrant=JSON.parse(priorGrant.text);
   const {key_id,signature_b64,...oldUnsigned}=oldGrant;
   if(oldReq.request_id!==req.request_id&&oldReq.request_id===oldGrant.request_id&&key_id===KEY_ID
    &&typeof signature_b64==='string'&&/^[A-Za-z0-9+/]{86}==$/.test(signature_b64)
    &&canonicalPiJson(oldUnsigned)===canonicalPiJson(await unsignedPiBarsGrant(oldReq))){
    const observed=await readPiBarsReceipt(env,oldReq.request_id);
    priorTerminal=observed.root_receipt_verified===true&&observed.replay_allowed===false&&observed.request_sha256===oldGrant.request_sha256
      &&observed.run_id===oldReq.run_id&&observed.source_sha===oldReq.source_sha&&observed.expected_release===oldReq.expected_release;
   }
  }catch{}
 }
 if((!oldReqExact&&!priorTerminal&&!queueSlotFree(priorReq,req.request_id,Date.now()))
   ||(!oldGrantExact&&!priorTerminal&&!queueSlotFree(priorGrant,req.request_id,Date.now()))
   ||(oldReqExact&&!oldGrantExact))throw Error('pi_owner_bars_queue_occupied_or_replay');
 const grantBlob=oldGrantExact?priorGrant.sha:await githubPut(token,BAR_GRANT,signedGrant,priorGrant);
 if(!oldReqExact&&!(Date.parse(req.expires_at)>Date.now()))throw Error('pi_owner_bars_not_fresh');
 const requestBlob=oldReqExact?priorReq.sha:await githubPut(token,BAR_REQ,req,priorReq,canonicalPiBarsJson);
 return {schema:'commandcenter.pi.ibkr_bars_readonly_dispatch.v1',action:BAR_ACTION,request_id:req.request_id,run_id:req.run_id,
  branch:QUEUE_REF,signed_grant_blob_sha:grantBlob,request_blob_sha:requestBlob,
  recovered_exact_same_id:Boolean(oldReqExact||oldGrantExact),root_receipt_verified:false,
  recipient_decryption_verified:false,broker_mutation_attempted:false,protected_mutation_claimed:false};
}
export async function readPiBarsReceipt(env,id){
 if(typeof id!=='string'||!BAR_ID.test(id))throw Error('pi_owner_bars_receipt_id_invalid');
 const token=String(env.PI_OWNER_QUEUE_GITHUB_TOKEN||'');
 if(token.length<20)throw Error('pi_owner_queue_credential_missing');
 const file=await githubFile(token,'pi-node/ibkr-bars-results/'+id+'/receipt.json','pi-node-outbox');
 if(file===null)return {schema:'commandcenter.pi.ibkr_bars_receipt_projection.v1',request_id:id,status:'PENDING',root_receipt_verified:false,recipient_decryption_verified:false};
 if(te.encode(file.text).length>8192)throw Error('pi_owner_bars_receipt_oversize');
 const r=JSON.parse(file.text);
 strictFields(r,['schema','node_id','action','request_id','run_id','request_sha256','source_sha','expected_release','status','message','started_at','finished_at','replay_allowed','broker_mutation_attempted','gateway_restart_attempted','market_bars_result']);
 if(r.schema!==BAR_RESULT||r.node_id!=='cc-pi4'||r.action!==BAR_ACTION||r.request_id!==id||typeof r.run_id!=='string'||!/^[0-9]{17}$/.test(r.run_id)
  ||!SHA64.test(r.request_sha256||'')||!SHA40.test(r.source_sha||'')||!/^r[0-9a-f]{12}$/.test(r.expected_release||'')
  ||!['passed','failed','indeterminate'].includes(r.status)||r.replay_allowed!==false||r.broker_mutation_attempted!==false||r.gateway_restart_attempted!==false)
  throw Error('pi_owner_bars_receipt_identity_mismatch');
 time(r.started_at);time(r.finished_at);
 let market=null;
 if(r.status==='passed'){
  const m=r.market_bars_result;
  strictFields(m,['schema','request_id','run_id','row_count','contracts_count','last_completed_bar_timestamp_utc','ciphertext_sha256','recipient_key_id','chunk_count','no_broker_mutation','raw_bars_published']);
  const bounded=(v,max)=>Number.isSafeInteger(v)&&v>=1&&v<=max;
  if(r.message!=='ENCRYPTED_OHLCV_ONLY'||m.schema!==BAR_RESULT||m.request_id!==id||m.run_id!==r.run_id
   ||!bounded(m.row_count,2400)||!bounded(m.contracts_count,3)||!bounded(m.chunk_count,32)||!SHA64.test(m.ciphertext_sha256||'')
   ||!/^sha256:[0-9a-f]{64}$/.test(m.recipient_key_id||'')||m.no_broker_mutation!==true||m.raw_bars_published!==false)
   throw Error('pi_owner_bars_receipt_metadata_invalid');
  time(m.last_completed_bar_timestamp_utc);
  market={row_count:m.row_count,contracts_count:m.contracts_count,last_completed_bar_timestamp_utc:m.last_completed_bar_timestamp_utc,
   ciphertext_sha256:m.ciphertext_sha256,recipient_key_id:m.recipient_key_id,chunk_count:m.chunk_count};
 }else if(r.market_bars_result!==null||(r.status==='failed'&&!['BROKER_READ_FAILED_REDACTED','CONTRACT_UNQUALIFIED','NO_BARS'].includes(r.message))
  ||(r.status==='indeterminate'&&r.message!=='PREVIOUS_READ_INTERRUPTED_NO_REPLAY'))throw Error('pi_owner_bars_receipt_metadata_invalid');
 return {schema:'commandcenter.pi.ibkr_bars_receipt_projection.v1',request_id:id,action:BAR_ACTION,run_id:r.run_id,
  request_sha256:r.request_sha256,source_sha:r.source_sha,expected_release:r.expected_release,status:r.status,code:r.message,
  finished_at:r.finished_at,root_receipt_verified:true,receipt_git_blob_sha:file.sha,replay_allowed:false,
  recipient_decryption_verified:false,broker_mutation_attempted:false,market_bars_result:market};
}
