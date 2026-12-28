import { piOwnerApprovalPage, piOwnerApprovalClientJs } from './pi_owner_approval_ui.js';
import { PiOwnerApprovalState, publishPiOwnerGrant, readPiOwnerRootReceipt, publishPiRootReleaseGrant, readPiRootReleaseReceipt } from './pi_owner_approval.js';
import { verifyPiOwnerDeviceGrant } from './pi_owner_device_grant.js';
export { PiOwnerApprovalState } from './pi_owner_approval.js';

import {
  machinePromotionProjection,
  readPromotionState,
  recordPromotionDecision,
  storePromotionCandidates,
  validatePromotionCandidateSnapshot,
} from './promotion_review_state.js';
import { validatePiObservationEnvelope, piOperatorView, piReplayIdentity, verifyPiOutboxSnapshotDigest } from './pi_account_observation.js';
import { nextPiReplayLedger } from './pi_replay_ledger.js';
import { validatePiBotLiveEnvelope, piBotLiveOperatorView, verifyPiBotRootDigest } from './pi_bot_live_observation.js';
import { FINANCE_MAX_BYTES, verifyPrivateFinancial, storePrivateFinancial, readPrivateFinancial,
  requireFinancePublisherAdmission, requireFinanceServiceClaims } from './pi_live_financial_private.js';

const GITHUB_ISSUER = 'https://token.actions.githubusercontent.com';
const GITHUB_JWKS = 'https://token.actions.githubusercontent.com/.well-known/jwks';
const GITHUB_AUDIENCE = 'mmibkr-operator-console';
const SNAPSHOT_SCHEMA = 'mmibkr.cloud_operator_snapshot.v1';
const MAX_SNAPSHOT_BYTES = 2 * 1024 * 1024;
const MAX_PROMOTION_BYTES = 2 * 1024 * 1024;
const MAX_PI_OBSERVATION_BYTES = 8192;
// A dedicated, not-yet-admitted read-only public bridge; ordinary publishers cannot impersonate cc-pi4.
const PI_OBSERVATION_PUBLISHER = Object.freeze({
  repository: 'XoticHaze/research-compute-public-',
  ref: 'refs/heads/main',
  workflow_ref: 'XoticHaze/research-compute-public-/.github/workflows/mmibkr-pi-operator-bridge-r1.yml@refs/heads/main',
});

const ALLOWED_PUBLISHERS = Object.freeze([
  Object.freeze({
    repository: 'XoticHaze/research-compute-public-',
    ref: 'refs/heads/main',
    workflow_ref:
      'XoticHaze/research-compute-public-/.github/workflows/mmibkr-selected-runtime-cloud-r1.yml@refs/heads/main',
  }),
  Object.freeze({
    repository: 'XoticHaze/research-compute-public-',
    ref: 'refs/heads/main',
    workflow_ref:
      'XoticHaze/research-compute-public-/.github/workflows/mmibkr-paper-account-hygiene-coordinator-r1.yml@refs/heads/main',
  }),
  Object.freeze({
    repository: 'XoticHaze/mm-ibkr-runtime',
    ref: 'refs/heads/main',
    workflow_ref:
      'XoticHaze/mm-ibkr-runtime/.github/workflows/mmibkr-selected-runtime-cloud-r1.yml@refs/heads/main',
  }),
]);

const ALLOWED_PROMOTION_PUBLISHERS = Object.freeze([
  Object.freeze({
    repository: 'XoticHaze/research-compute-public-',
    ref: 'refs/heads/main',
    workflow_ref:
      'XoticHaze/research-compute-public-/.github/workflows/mmibkr-promotion-candidate-publisher-r1.yml@refs/heads/main',
  }),
]);

const ALLOWED_MACHINE_READERS = Object.freeze([
  Object.freeze({
    repository: 'XoticHaze/research-compute-public-',
    ref: 'refs/heads/main',
    workflow_ref:
      'XoticHaze/research-compute-public-/.github/workflows/mmibkr-operator-snapshot-read-bridge-r1.yml@refs/heads/main',
    repository_visibility: 'public',
  }),
  Object.freeze({
    repository: 'XoticHaze/research-compute-public-',
    ref: 'refs/heads/main',
    workflow_ref:
      'XoticHaze/research-compute-public-/.github/workflows/mmibkr-paper-account-hygiene-coordinator-r1.yml@refs/heads/main',
    repository_visibility: 'public',
  }),
]);

function json(body, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'private, no-store',
      'content-security-policy': "default-src 'none'",
      'referrer-policy': 'no-referrer',
      'x-content-type-options': 'nosniff',
      ...extraHeaders,
    },
  });
}

function b64urlToBytes(value) {
  const padded = String(value || '')
    .replace(/-/g, '+')
    .replace(/_/g, '/')
    .padEnd(Math.ceil(String(value || '').length / 4) * 4, '=');
  const raw = atob(padded);
  return Uint8Array.from(raw, (char) => char.charCodeAt(0));
}

function decodeJsonSegment(value) {
  return JSON.parse(new TextDecoder().decode(b64urlToBytes(value)));
}

async function fetchJwks(url) {
  const response = await fetch(url, {
    headers: { accept: 'application/json' },
    cf: { cacheTtl: 300, cacheEverything: true },
  });
  if (!response.ok) throw new Error('jwks_unavailable');
  const node = await response.json();
  if (!node || !Array.isArray(node.keys)) throw new Error('jwks_invalid');
  return node.keys;
}

async function verifyRs256Jwt(jwt, jwksUrl) {
  const parts = String(jwt || '').split('.');
  if (parts.length !== 3) throw new Error('jwt_invalid');

  let header;
  let claims;
  try {
    header = decodeJsonSegment(parts[0]);
    claims = decodeJsonSegment(parts[1]);
  } catch {
    throw new Error('jwt_invalid');
  }
  if (header.alg !== 'RS256' || typeof header.kid !== 'string' || !header.kid) {
    throw new Error('jwt_header_rejected');
  }

  const keys = await fetchJwks(jwksUrl);
  const jwk = keys.find((key) => key && key.kid === header.kid && key.kty === 'RSA');
  if (!jwk) throw new Error('jwt_key_unknown');

  const key = await crypto.subtle.importKey(
    'jwk',
    { ...jwk },
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['verify'],
  );
  const ok = await crypto.subtle.verify(
    'RSASSA-PKCS1-v1_5',
    key,
    b64urlToBytes(parts[2]),
    new TextEncoder().encode(`${parts[0]}.${parts[1]}`),
  );
  if (!ok) throw new Error('jwt_signature_rejected');

  const now = Math.floor(Date.now() / 1000);
  const skew = 30;
  const exp = Number(claims.exp);
  const iat = Number(claims.iat);
  const nbf = claims.nbf === undefined ? iat : Number(claims.nbf);
  if (!Number.isFinite(exp) || !Number.isFinite(iat) || !Number.isFinite(nbf)) {
    throw new Error('jwt_time_invalid');
  }
  if (exp < now - skew || nbf > now + skew || iat > now + skew) {
    throw new Error('jwt_time_rejected');
  }
  return claims;
}

function claimAudience(claims) {
  return Array.isArray(claims.aud) ? claims.aud : [claims.aud];
}

function identityMatches(claims, expected) {
  return Boolean(
    claims.repository === expected.repository
    && claims.ref === expected.ref
    && claims.workflow_ref === expected.workflow_ref
  );
}

async function verifyPublisher(request) {
  const auth = String(request.headers.get('authorization') || '');
  if (!auth.startsWith('Bearer ') || auth.length > 16384) {
    throw new Error('publisher_unauthorized');
  }
  const callerRunId = String(request.headers.get('x-mmibkr-caller-run-id') || '');
  if (!/^\d{4,24}$/.test(callerRunId)) throw new Error('publisher_run_id_rejected');

  const claims = await verifyRs256Jwt(auth.slice(7), GITHUB_JWKS);
  if (
    claims.iss !== GITHUB_ISSUER
    || !claimAudience(claims).includes(GITHUB_AUDIENCE)
    || claims.repository_visibility !== 'public'
    || claims.runner_environment !== 'github-hosted'
    || !['push', 'workflow_dispatch'].includes(String(claims.event_name || ''))
    || String(claims.run_id || '') !== callerRunId
    || !ALLOWED_PUBLISHERS.some((identity) => identityMatches(claims, identity))
  ) {
    throw new Error('publisher_identity_rejected');
  }

  return {
    repository: claims.repository,
    ref: claims.ref,
    workflow_ref: claims.workflow_ref,
    workflow_sha: claims.workflow_sha,
    event_name: claims.event_name,
    run_id: callerRunId,
    run_attempt: String(claims.run_attempt || ''),
  };
}

async function verifyPiObservationPublisher(request, env) {
  const auth = String(request.headers.get('authorization') || '');
  const callerRunId = String(request.headers.get('x-mmibkr-caller-run-id') || '');
  if (!auth.startsWith('Bearer ') || auth.length > 16384
      || !/^\d{4,24}$/.test(callerRunId)) throw new Error('pi_publisher_unauthorized');
  const claims = await verifyRs256Jwt(auth.slice(7), GITHUB_JWKS);
  if (claims.iss !== GITHUB_ISSUER
      || !claimAudience(claims).includes(GITHUB_AUDIENCE)
      || claims.repository_visibility !== 'public'
      || claims.runner_environment !== 'github-hosted'
      || !['push', 'workflow_dispatch'].includes(String(claims.event_name || ''))
      || String(claims.run_id || '') !== callerRunId
      // Exact source identity is independently owner-pinned; workflow_ref alone is insufficient.
      || !/^[0-9a-f]{40}$/.test(String(env.PI_OBSERVATION_PUBLISHER_APPROVED_SHA || ''))
      || claims.workflow_sha !== env.PI_OBSERVATION_PUBLISHER_APPROVED_SHA
      || claims.sha !== env.PI_OBSERVATION_PUBLISHER_APPROVED_SHA
      || !identityMatches(claims, PI_OBSERVATION_PUBLISHER)) {
    throw new Error('pi_publisher_identity_rejected');
  }
  return { repository: claims.repository, workflow_ref: claims.workflow_ref,
    run_id: callerRunId, run_attempt: String(claims.run_attempt || '') };
}

async function verifyPromotionPublisher(request) {
  const auth = String(request.headers.get('authorization') || '');
  if (!auth.startsWith('Bearer ') || auth.length > 16384) {
    throw new Error('promotion_publisher_unauthorized');
  }
  const callerRunId = String(request.headers.get('x-mmibkr-caller-run-id') || '');
  if (!/^\d{4,24}$/.test(callerRunId)) throw new Error('promotion_publisher_run_id_rejected');

  const claims = await verifyRs256Jwt(auth.slice(7), GITHUB_JWKS);
  if (
    claims.iss !== GITHUB_ISSUER
    || !claimAudience(claims).includes(GITHUB_AUDIENCE)
    || claims.repository_visibility !== 'public'
    || claims.runner_environment !== 'github-hosted'
    || !['push', 'workflow_dispatch'].includes(String(claims.event_name || ''))
    || String(claims.run_id || '') !== callerRunId
    || !ALLOWED_PROMOTION_PUBLISHERS.some((identity) => identityMatches(claims, identity))
  ) {
    throw new Error('promotion_publisher_identity_rejected');
  }

  return {
    repository: claims.repository,
    ref: claims.ref,
    workflow_ref: claims.workflow_ref,
    workflow_sha: claims.workflow_sha,
    event_name: claims.event_name,
    run_id: callerRunId,
    run_attempt: String(claims.run_attempt || ''),
  };
}

async function verifySnapshotReader(request) {
  const auth = String(request.headers.get('authorization') || '');
  if (!auth.startsWith('Bearer ') || auth.length > 16384) {
    throw new Error('reader_unauthorized');
  }
  const callerRunId = String(request.headers.get('x-mmibkr-caller-run-id') || '');
  if (!/^\d{4,24}$/.test(callerRunId)) throw new Error('reader_run_id_rejected');

  const claims = await verifyRs256Jwt(auth.slice(7), GITHUB_JWKS);
  const trustedPublisherReader = Boolean(
    claims.repository_visibility === 'public'
    && ALLOWED_PUBLISHERS.some((identity) => identityMatches(claims, identity))
  );
  const trustedMachineReader = Boolean(
    ALLOWED_MACHINE_READERS.some((identity) => (
      identityMatches(claims, identity)
      && claims.repository_visibility === identity.repository_visibility
    ))
  );
  if (
    claims.iss !== GITHUB_ISSUER
    || !claimAudience(claims).includes(GITHUB_AUDIENCE)
    || claims.runner_environment !== 'github-hosted'
    || !['push', 'workflow_dispatch'].includes(String(claims.event_name || ''))
    || String(claims.run_id || '') !== callerRunId
    || (!trustedPublisherReader && !trustedMachineReader)
  ) {
    throw new Error('reader_identity_rejected');
  }

  return {
    repository: claims.repository,
    repository_visibility: claims.repository_visibility,
    ref: claims.ref,
    workflow_ref: claims.workflow_ref,
    workflow_sha: claims.workflow_sha,
    actor_id: String(claims.actor_id || ''),
    repository_id: String(claims.repository_id || ''),
    repository_owner_id: String(claims.repository_owner_id || ''),
    job_workflow_ref: String(claims.job_workflow_ref || ''),
    job_workflow_sha: String(claims.job_workflow_sha || ''),
    event_name: claims.event_name,
    run_id: callerRunId,
    run_attempt: String(claims.run_attempt || ''),
  };
}

const LIVE_READ_SCOPE = 'live_presentation';
const LIVE_READ_SCHEMA = 'mmibkr.operator_console_live_presentation_read.v1';
const LIVE_READ_REPO = 'XoticHaze/research-compute-public-';
const LIVE_READ_CALLER = LIVE_READ_REPO+'/.github/workflows/mmibkr-operator-snapshot-read-bridge-r1.yml@refs/heads/main';
const LIVE_READ_JOB = LIVE_READ_REPO+'/.github/workflows/mmibkr-operator-live-presentation-read-r1.yml';
const SHA40 = /^[a-f0-9]{40}$/;
const FRESH_PANEL_MS = 420000;

function livePresentationReaderAllowed(reader, env) {
  const pin=String(env.MMIBKR_AGENT_LIVE_READ_REUSABLE_SHA || '');
  const actor=String(env.MMIBKR_AGENT_LIVE_READ_ACTOR_ID || '');
  return env.MMIBKR_AGENT_LIVE_READ_ENABLED === '1' && SHA40.test(pin)
    && /^[0-9]{1,24}$/.test(actor) && reader.actor_id === actor
    && reader.repository === LIVE_READ_REPO && reader.repository_visibility === 'public'
    && reader.repository_id === '1358005162' && reader.repository_owner_id === '152584286'
    && reader.ref === 'refs/heads/main' && reader.workflow_ref === LIVE_READ_CALLER
    && reader.event_name === 'push'
    && reader.job_workflow_sha === pin && reader.job_workflow_ref === LIVE_READ_JOB+'@'+pin;
}

function panelStamp(stamp, now) {
  const t=typeof stamp==='string' && stamp.length<=48 ? Date.parse(stamp) : NaN;
  return Number.isFinite(t) && /(?:Z|\+00:00)$/.test(stamp)
    && t<=now+60000 && now-t<=FRESH_PANEL_MS;
}
function accountPublisherProvenanceValid(p, env, now) {
  return p && Object.keys(p).length===4
    && p.schema==='mmibkr.pi_account_publisher_provenance.v1'
    && SHA40.test(String(env.PI_OBSERVATION_PUBLISHER_APPROVED_SHA||''))
    && p.workflow_sha===env.PI_OBSERVATION_PUBLISHER_APPROVED_SHA
    && /^[0-9]{4,24}$/.test(String(p.run_id||''))
    && panelStamp(p.verified_at_utc,now);
}
const LIVE_FINANCE_MONEY = ['net_liquidation','cash','buying_power','available_funds',
  'excess_liquidity','initial_margin','maintenance_margin','equity_with_loan_value',
  'day_pnl','realized_pnl','unrealized_pnl'];
const LIVE_POSITION_FIELDS = ['symbol','local_symbol','security_type','quantity','avg_cost',
  'market_value','unrealized_pnl','currency','ownership'];
const LIVE_ORDER_FIELDS = ['symbol','local_symbol','security_type','action','quantity',
  'remaining_quantity','order_type','limit_price','status','ownership','currency'];
const LIVE_FINANCE_NUMERIC = /^-?(?:0|[1-9][0-9]{0,14})(?:\.[0-9]{1,8})?$/;
function safeLiveRow(row,fields) {
  // Only presentation fields; contract IDs, account/source IDs and arbitrary
  // strings are not handed to the machine recipient.
  const out={};
  for (const field of fields) {
    const v=row[field];
    if (v===null) {out[field]=null;continue;}
    if (field==='ownership') {if(v!=='UNVERIFIED')throw Error('held');}
    else if (field==='symbol' || field==='local_symbol') {
      if(typeof v!=='string'||! /^[A-Za-z0-9 ._/-]{1,32}$/.test(v))throw Error('held');
    } else if (field==='security_type') {
      if(!['STK','FUT','OPT','FOP','CASH','BOND','CFD','FUND','IND','BAG','WAR','CMDTY','CRYPTO','IOPT'].includes(v))throw Error('held');
    } else if (field==='currency') {
      if(typeof v!=='string'||! /^[A-Z]{3}$/.test(v))throw Error('held');
    } else if(field==='action') {
      if(!['BUY','SELL','BOT','SLD'].includes(v))throw Error('held');
    } else if(field==='order_type') {
      if(!['MKT','LMT','STP','STP LMT','TRAIL','TRAIL LIMIT','MOC','LOC','MIT','LIT','REL','PEG MKT','PEG MID'].includes(v))throw Error('held');
    } else if(field==='status') {
      if(!['PendingSubmit','PendingCancel','PreSubmitted','Submitted','ApiPending','ApiCancelled',
        'Cancelled','Filled','Inactive','Unknown'].includes(v))throw Error('held');
    } else if (!(typeof v==='string' && LIVE_FINANCE_NUMERIC.test(v))
               && !Number.isSafeInteger(v))throw Error('held');
    out[field]=v;
  }
  return out;
}
function liveFinancialPresentation(view, now) {
  // The existing internal finance view authenticates HMAC, exact account and
  // age. This additional projection is intentionally narrower than the human
  // view: no source cycle ID, contract IDs, MAC/hash, or unbounded free text.
  if(view?.schema!=='mmibkr.live_operator_account.v1'||view.mode!=='live'
     ||view.status!=='VERIFIED_FRESH'||view.presentation_only!==true
     ||view.broker_mutation_authority!==false||view.source?.node_id!=='cc-pi4'
     ||view.source?.account_scope_verified!==true
     ||!panelStamp(view.source.observed_at_utc,now))throw Error('held');
  const section=(value,fields)=>{
    if(!value||!Array.isArray(value.rows)||value.rows.length>300)throw Error('held');
    return {status:value.status,count:value.count,rows:value.rows.map(row=>safeLiveRow(row,fields))};
  };
  return {schema:view.schema, mode:'live',status:'VERIFIED_FRESH',presentation_only:true,
    broker_mutation_authority:false,
    source:{node_id:'cc-pi4',observed_at_utc:view.source.observed_at_utc,
      account_scope_verified:true,age_seconds:view.source.age_seconds},
    account:Object.fromEntries(LIVE_FINANCE_MONEY.map(k=>[k,{
      status:view.account[k].status,value:view.account[k].value,currency:view.account[k].currency}])),
    positions:section(view.positions,LIVE_POSITION_FIELDS),
    open_orders:section(view.open_orders,LIVE_ORDER_FIELDS),
    bot:{ownership_state:'UNVERIFIED',runtimes:[]},
    risk:{min_remaining_cushion_pct:30,observed_remaining_cushion_pct:null,
      pending_order_reservations_verified:false,effective_writer_and_fill_commit_verified:false,
      new_exposure_admitted:false}};
}
async function readLivePresentation(env, reader) {
  const now=Date.now(), stub=stateStub(env);
  const held=()=>({status:'HELD_UNAVAILABLE_OR_UNVERIFIED',data:null});
  const panel=async (path,project)=>{
    try {
      const res=await stub.fetch(new Request('https://operator-state.internal'+path));
      if(!res.ok)return held();
      return {status:'AVAILABLE',data:await project(await res.json())};
    }catch{return held();}
  };
  const [bot,account,finance]=await Promise.all([
    panel('/pi-bot/latest',async record=>{
      const v=piBotLiveOperatorView(record,now,env.PI_BOT_OPAQUE_SOURCE_BINDING_ID,
        env.PI_OBSERVATION_PUBLISHER_APPROVED_SHA);
      await verifyPiBotRootDigest(record.envelope);
      const {receipt_sha,root_observation_id,...presentation}=v;
      return presentation;
    }),
    panel('/pi/latest',async record=>{
      if(record?.schema!=='mmibkr.pi_account_store.v1'
        ||!accountPublisherProvenanceValid(record.publisher_provenance,env,now)
        ||!panelStamp(record.stored_at_utc,now))throw Error('held');
      await verifyPiOutboxSnapshotDigest(record.envelope);
      const v=piOperatorView(record,now);
      const {git_receipt_sha,reason,...presentation}=v;
      return {...presentation,reason:reason===null?null:
        reason==='EXPECTED_ACCOUNT_NOT_CONFIGURED'?reason:'SOURCE_REPORTED_HELD',
        public_publisher_oidc_verified:true};
    }),
    panel('/pi-finance/latest',view=>{
      requireFinancePublisherAdmission(env);
      return liveFinancialPresentation(view,now);
    }),
  ]);
  return json({ok:true,schema:LIVE_READ_SCHEMA,read_scope:LIVE_READ_SCOPE,
    observed_at_utc:new Date(now).toISOString(), independent_panel_cycles:true,
    panels:{bot,account,finance},
    reader:{repository:reader.repository,repository_visibility:reader.repository_visibility,
      workflow_ref:reader.workflow_ref,run_id:reader.run_id,
      job_workflow_sha:reader.job_workflow_sha},
    presentation_projection_only:true,broker_mutation_authority:false,live_execution_allowed:false},200);
}

async function verifyPiFinancePublisher(request, env) {
  // This is a separately admitted Cloudflare Access Service Auth *machine*.
  // The existing human allowlisted JWT and GitHub OIDC observers are never
  // eligible for private money publication.
  requireFinancePublisherAdmission(env);
  const issuer = normalizeTeamDomain(env.ACCESS_TEAM_DOMAIN);
  const assertion = request.headers.get('cf-access-jwt-assertion');
  if (!assertion || assertion.length > 16384) throw new Error('pi_finance_access_assertion_required');
  const claims = await verifyRs256Jwt(assertion, issuer + '/cdn-cgi/access/certs');
  requireFinanceServiceClaims(claims, env, issuer);
  return true;
}

function normalizeTeamDomain(value) {
  let domain = String(value || '').trim().replace(/\/$/, '');
  if (!domain) throw new Error('access_team_domain_missing');
  if (!/^https:\/\//i.test(domain)) domain = 'https://' + domain;
  const parsed = new URL(domain);
  if (parsed.protocol !== 'https:' || parsed.pathname !== '/' || parsed.search || parsed.hash) {
    throw new Error('access_team_domain_invalid');
  }
  return parsed.origin;
}

async function verifyAccess(request, env) {
  const teamDomain = normalizeTeamDomain(env.ACCESS_TEAM_DOMAIN);
  const audience = String(env.ACCESS_AUD || '').trim();
  if (!audience || audience.length > 512) throw new Error('access_audience_missing');

  const token = String(request.headers.get('cf-access-jwt-assertion') || '');
  if (!token || token.length > 16384) throw new Error('access_token_missing');

  const claims = await verifyRs256Jwt(
    token,
    teamDomain + '/cdn-cgi/access/certs',
  );
  if (
    claims.iss !== teamDomain
    || !claimAudience(claims).includes(audience)
  ) {
    throw new Error('access_identity_rejected');
  }

  const email = String(claims.email || '').trim().toLowerCase();
  const allowedEmails = String(env.ACCESS_ALLOWED_EMAILS || '')
    .split(',')
    .map((value) => value.trim().toLowerCase())
    .filter(Boolean);
  if (!allowedEmails.length || !email || !allowedEmails.includes(email)) {
    throw new Error('access_email_rejected');
  }

  return {
    email,
    sub: String(claims.sub || ''),
  };
}

// Browser promotion decisions mutate durable review state. Cloudflare Access
// authenticates the operator but is not, by itself, a cross-site request
// forgery boundary. Only same-origin JSON requests may reach the decision
// writer. Machine OIDC publisher/reader routes remain separate.
export function operatorDecisionRequestIsSameOrigin(request) {
  const url = new URL(request.url);
  const origin = request.headers.get('origin');
  const fetchSite = request.headers.get('sec-fetch-site');
  const contentType = String(request.headers.get('content-type') || '').trim();
  return origin === url.origin
    && (!fetchSite || fetchSite === 'same-origin')
    && /^application\/json(?:\s*;\s*charset\s*=\s*utf-8)?$/i.test(contentType);
}

function snapshotSourceSha(node) {
  const value = String(node?.runtime?.source_sha || '').trim().toLowerCase();
  // Carrying navigation-only rows requires an actual immutable source ID.
  // Two matching placeholders such as "unknown" are not source continuity.
  return /^[0-9a-f]{40}$/.test(value) ? value : '';
}

// GitHub publisher jobs can finish out of order. A later HTTP receipt is
// not proof that its underlying boundary snapshot is the latest observation.
function snapshotGeneratedAtMs(node) {
  const value = node?.generated_at_utc;
  if (typeof value !== 'string'
      || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/.test(value)) {
    return null;
  }
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) return null;
  // Date.parse normalizes impossible Gregorian dates and 24:00 into a
  // different instant. An invalid producer clock must not advance or roll
  // back the durable operator snapshot ordering authority.
  return new Date(parsed).toISOString().slice(0, 19) === value.slice(0, 19)
    ? parsed : null;
}

// Compare full signed UTC observation precision, not Date.parse's
// millisecond-truncated value. Python producers can emit microseconds;
// lexical UTC seconds + zero-padded nanoseconds preserves exact ordering.
function snapshotGeneratedAtOrderKey(node) {
  if (snapshotGeneratedAtMs(node) === null) return null;
  const value = node?.generated_at_utc;
  const match = typeof value === 'string'
    ? /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?Z$/.exec(value)
    : null;
  if (!match) return null;
  return `${match[1]}.${(match[2] || '').padEnd(9, '0')}`;
}

export function mergeRuntimeProjection(previousRecord, incomingSnapshot) {
  // A duplicate or malformed incoming runtime ID must never be silently
  // collapsed by Map last-wins semantics before the UI sees the snapshot.
  validateSnapshot(incomingSnapshot);
  const previous = previousRecord?.snapshot;
  if (!previous || typeof previous !== 'object' || Array.isArray(previous)) {
    return {
      snapshot: incomingSnapshot,
      runtimeMergeApplied: false,
      previousRuntimeCount: 0,
    };
  }

  // Persisted state may predate the current runtime-ID/privacy validator.
  // Never carry legacy malformed rows through Map last-wins deduplication;
  // keep the independently validated incoming boundary without inheritance.
  try {
    validateSnapshot(previous);
  } catch {
    return {
      snapshot: incomingSnapshot,
      runtimeMergeApplied: false,
      previousRuntimeCount: Array.isArray(previous.runtimes)
        ? previous.runtimes.length : 0,
    };
  }

  const previousSource = snapshotSourceSha(previous);
  const incomingSource = snapshotSourceSha(incomingSnapshot);
  if (!previousSource || !incomingSource || previousSource !== incomingSource) {
    return {
      snapshot: incomingSnapshot,
      runtimeMergeApplied: false,
      previousRuntimeCount: Array.isArray(previous.runtimes)
        ? previous.runtimes.length
        : 0,
    };
  }

  const previousRuntimes = Array.isArray(previous.runtimes) ? previous.runtimes : [];
  const incomingRuntimes = Array.isArray(incomingSnapshot.runtimes)
    ? incomingSnapshot.runtimes
    : [];
  const merged = new Map();
  const incomingIds = new Set(incomingRuntimes.map((row) => String(row?.runtime_id || '').trim()));
  for (const row of previousRuntimes) {
    const runtimeId = String(row?.runtime_id || '').trim();
    if (!runtimeId || incomingIds.has(runtimeId)) continue;
    // A prior source-matched runtime is retained for navigation only. It is
    // NOT a new bar, position, quote, actionable signal or live owner proof.
    // The top-level generated_at_utc belongs to the incoming snapshot.
    merged.set(runtimeId, {
      // Rebuild a carried card from an explicit navigation-only schema.
      // Spreading the old row would retain unknown historical top-level
      // broker/order/authority fields even after nested policy is cleared.
      runtime_id: runtimeId,
      symbol: typeof row.symbol === 'string' ? row.symbol : null,
      signal_symbol: typeof row.signal_symbol === 'string' ? row.signal_symbol : null,
      strategy_id: typeof row.strategy_id === 'string' ? row.strategy_id : null,
      strategy_profile: typeof row.strategy_profile === 'string' ? row.strategy_profile : null,
      timeframe: typeof row.timeframe === 'string' ? row.timeframe : null,
      // Contract identity can roll while the runtime is unobserved; do not
      // present a prior conId/expiry as current on a navigation-only card.
      execution_contract: null,
      state: 'unobserved',
      position: null,
      broker_symbol_position: null,
      broker_symbol_position_observed: false,
      position_ownership: {
        // Explicit allowlist: no unknown historical ownership/ledger field may
        // leak into a new boundary's navigation-only projection.
        attributed: false,
        account_wide_position_is_not_strategy_ownership: true,
        // Prior ledger provenance belongs to the earlier observation, not
        // this unobserved boundary. The UI renders provenance_kind even when
        // attributed=false, so leaving it here falsely reports current
        // execution-backed inventory on a navigation-only carried card.
        source: null,
        provenance_kind: null,
        processed_execution_count: null,
        execution_history_present: null,
        reviewed_migration_seed_present: null,
        pre_seed_transition_continuity_proven: null,
        ledger_updated_at_utc: null,
        runtime_updated_at_utc: null,
        attribution_unverified_this_boundary: true,
        carried_from_previous_snapshot: true,
      },
      last_action: 'NOT_OBSERVED',
      // A carried runtime is navigation-only. Never inherit an earlier
      // eligible/execute disposition as if this boundary evaluated it.
      disposition: 'not_due_this_boundary',
      candidate_ready: false,
      broker_action: false,
      // Policy flags and limits can change between boundaries. The prior
      // paper/DCA settings are not a current authority observation either.
      execution_policy: {
        paper_submit_enabled: null,
        live_submit_enabled: null,
        dca_enabled: null,
        max_dca_adds: null,
        max_contracts: null,
        max_shares: null,
        carried_from_previous_snapshot: true,
        policy_unverified_this_boundary: true,
      },
      primary_metric: null,
      conditions: [],
      position_context: null,
      market_context: { features: [], quote: null },
      data_health: {
        // Explicit carry schema: only timestamps remain historical context.
        // Unknown previous health keys must not become fresh eligibility.
        target_bar_close_utc: row?.data_health?.target_bar_close_utc ?? null,
        latest_timestamp: row?.data_health?.latest_timestamp ?? null,
        current: false,
        observed_this_boundary: false,
        not_due_this_boundary: true,
        // Prior positive bar/refresh evidence is historical only. A carried
        // card cannot claim this boundary had a completed/no-new bar.
        bar_close_identity_ok: false,
        no_new_completed_target_bar: false,
        bar_close_gap_sec: null,
        warmup: {},
        freshness: {},
        carried_from_previous_snapshot: true,
      },
    });
  }
  for (const row of incomingRuntimes) {
    const runtimeId = String(row?.runtime_id || '').trim();
    if (runtimeId) merged.set(runtimeId, row);
  }

  const runtimes = Array.from(merged.values());
  const snapshot = validateSnapshot({
    ...incomingSnapshot,
    runtimes,
  });
  return {
    snapshot,
    runtimeMergeApplied: runtimes.length > incomingRuntimes.length,
    previousRuntimeCount: previousRuntimes.length,
  };
}

// Publisher privacy declarations are necessary but cannot authorize storing
// raw broker account IDs or credentials hidden in nested projection rows.
// The canonical producer emits only sanitized account summary/position fields.
const FORBIDDEN_OPERATOR_SNAPSHOT_KEYS = new Set([
  'accountid', 'accountnumber', 'accountcode', 'acctnumber', 'ibaccount',
  'username', 'ibusername', 'password', 'ibpassword', 'passwd',
  'apikey', 'accesstoken', 'refreshtoken', 'token', 'secret',
  'privatekey', 'credential', 'credentials',
]);
function rejectSensitiveSnapshotFields(value, depth = 0) {
  if (depth > 32) throw new Error('snapshot_nested_depth_rejected');
  if (!value || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    for (const child of value) rejectSensitiveSnapshotFields(child, depth + 1);
    return;
  }
  for (const [key, child] of Object.entries(value)) {
    // Canonical public snapshot keys are ASCII. Reject Unicode confusables,
    // invisible separators and non-ASCII aliases before any key matching.
    if (!/^[\x20-\x7e]+$/.test(key)) throw new Error('snapshot_sensitive_field_rejected');
    // Fold Unicode compatibility forms before the ASCII key denylist.
    // Fullwidth ａｃｃｏｕｎｔｉｄ must not bypass account-ID rejection.
    const normalized = key.normalize('NFKC').replace(/[^a-z0-9]/gi, '').toLowerCase();
    // The root account summary is an admitted numerical projection. A nested
    // account field is not, even when privacy.account_identifiers_included=false.
    // Only the exact root key `account` receives typed projection validation.
    // Case/punctuation/Unicode aliases must not bypass that validator.
    if (FORBIDDEN_OPERATOR_SNAPSHOT_KEYS.has(normalized)
        || (normalized === 'account' && (depth !== 0 || key !== 'account'))) {
      throw new Error('snapshot_sensitive_field_rejected');
    }
    rejectSensitiveSnapshotFields(child, depth + 1);
  }
}

// Root account summary is a narrowly typed financial projection. The generic
// nested-key privacy guard alone cannot reject an account ID disguised as
// account: "DU..." or account: { equity: "DU..." } at the allowed root key.
const ACCOUNT_MONEY_FIELDS = new Set([
  'equity', 'cash', 'buying_power', 'available_funds', 'excess_liquidity',
  'init_margin_req', 'maint_margin_req', 'equity_with_loan_value',
  'gross_position_value', 'unrealized_pnl', 'realized_pnl',
]);
const ACCOUNT_BOOLEAN_FIELDS = new Set([
  'positions_capability', 'positions_observed_complete',
  'open_orders_capability', 'open_orders_observed_complete',
  'account_scope_verified', 'expected_account_matched',
]);
const ACCOUNT_COUNT_FIELDS = new Set(['positions_count', 'open_orders_count']);
function validateAccountProjection(account) {
  if (account === undefined || account === null) return;
  if (typeof account !== 'object' || Array.isArray(account)) {
    throw new Error('snapshot_account_projection_rejected');
  }
  for (const [field, value] of Object.entries(account)) {
    if (ACCOUNT_MONEY_FIELDS.has(field)) {
      if (value !== null && (typeof value !== 'number' || !Number.isFinite(value))) {
        throw new Error('snapshot_account_projection_rejected');
      }
    } else if (ACCOUNT_BOOLEAN_FIELDS.has(field)) {
      if (value !== null && typeof value !== 'boolean') {
        throw new Error('snapshot_account_projection_rejected');
      }
    } else if (ACCOUNT_COUNT_FIELDS.has(field)) {
      if (value !== null && (!Number.isSafeInteger(value) || value < 0)) {
        throw new Error('snapshot_account_projection_rejected');
      }
    } else if (field === 'observed_at_utc') {
      if (value !== null && (typeof value !== 'string'
          || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(value))) {
        throw new Error('snapshot_account_projection_rejected');
      }
    } else if (field === 'currencies') {
      if (!value || typeof value !== 'object' || Array.isArray(value)) {
        throw new Error('snapshot_account_projection_rejected');
      }
      for (const [moneyField, currency] of Object.entries(value)) {
        if (!ACCOUNT_MONEY_FIELDS.has(moneyField)
            || typeof currency !== 'string'
            || !/^(?:[A-Z]{3}|BASE)$/.test(currency)) {
          throw new Error('snapshot_account_projection_rejected');
        }
      }
    } else {
      throw new Error('snapshot_account_projection_rejected');
    }
  }
}

function validateSnapshot(node) {
  if (!node || typeof node !== 'object' || Array.isArray(node)) {
    throw new Error('snapshot_object_required');
  }
  if (node.schema !== SNAPSHOT_SCHEMA) throw new Error('snapshot_schema_rejected');
  if (node.mode !== 'paper' || node.live_enabled !== false) {
    throw new Error('snapshot_paper_only_required');
  }

  const privacy = node.privacy && typeof node.privacy === 'object' ? node.privacy : {};
  const authority = node.authority && typeof node.authority === 'object' ? node.authority : {};
  if (
    privacy.private_operator_state !== true
    || privacy.account_identifiers_included !== false
    || privacy.credentials_included !== false
    || privacy.tokens_included !== false
    || privacy.private_source_included !== false
    || privacy.execution_authority_included !== false
  ) {
    throw new Error('snapshot_privacy_contract_rejected');
  }
  if (
    authority.presentation_projection_only !== true
    || authority.strategy_authority !== false
    || authority.execution_policy_authority !== false
    || authority.sizing_authority !== false
    || authority.broker_mutation_authority !== false
    || authority.live_execution_allowed !== false
  ) {
    throw new Error('snapshot_authority_contract_rejected');
  }

  const runtimes = Array.isArray(node.runtimes) ? node.runtimes : null;
  const positions = Array.isArray(node.positions) ? node.positions : null;
  if (!runtimes || !positions) throw new Error('snapshot_collection_contract_rejected');
  if (runtimes.length > 100 || positions.length > 500) {
    throw new Error('snapshot_collection_size_rejected');
  }
  rejectSensitiveSnapshotFields(node);
  validateAccountProjection(node.account);
  const seenRuntimeIds = new Set();
  for (const row of runtimes) {
    const id = row?.runtime_id;
    if (!row || typeof row !== 'object' || Array.isArray(row)
        || typeof id !== 'string' || !id || id !== id.trim()
        || seenRuntimeIds.has(id)) {
      throw new Error('snapshot_runtime_identity_invalid_or_duplicate');
    }
    seenRuntimeIds.add(id);
  }
  return node;
}

function stateStub(env) {
  if (!env.OPERATOR_STATE) throw new Error('operator_state_binding_missing');
  const id = env.OPERATOR_STATE.idFromName('global');
  return env.OPERATOR_STATE.get(id);
}

function piOwnerStub(env) {
  if (!env.PI_OWNER_APPROVER) throw new Error('pi_owner_approver_binding_missing');
  return env.PI_OWNER_APPROVER.get(env.PI_OWNER_APPROVER.idFromName('cc-pi4-owner-v1'));
}

function secureAssetResponse(response) {
  const headers = new Headers(response.headers);
  headers.set('cache-control', 'private, no-store');
  headers.set('referrer-policy', 'no-referrer');
  headers.set('x-content-type-options', 'nosniff');
  headers.set('x-frame-options', 'DENY');
  headers.set(
    'content-security-policy',
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
  );
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

export class OperatorState {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
  }

  async fetch(request) {
    const url = new URL(request.url);

    if (request.method === 'POST' && url.pathname === '/pi-finance/store') {
      // Internal Durable Object private state. Never accept money from a
      // browser, public Git status, paper snapshot or unverified signer.
      let receipt;
      try {
        requireFinancePublisherAdmission(this.env);
        const incoming = await request.json();
        if (!incoming || !incoming.envelope) throw new Error('missing_finance_envelope');
        receipt = await storePrivateFinancial(this.ctx.storage, incoming.envelope, this.env);
      } catch {
        return json({error:'pi_financial_private_store_rejected'},503);
      }
      return json(receipt, receipt.accepted ? 201 : 200);
    }
    if (request.method === 'GET' && url.pathname === '/pi-finance/latest') {
      try {
        if (this.env.PI_LIVE_FINANCE_ORIGIN_ADMITTED !== '1')
          throw new Error('pi_financial_not_admitted');
        const payload = await readPrivateFinancial(this.ctx.storage, this.env);
        return json(payload, 200);
      } catch {
        return json({error:'pi_financial_stale_or_unverified'},503);
      }
    }

    if (request.method === 'POST' && url.pathname === '/pi/store') {
      let envelope;
      let sourceEnvelope, provenance;
      try {
        const payload=await request.json();
        sourceEnvelope = payload.envelope;
        provenance=payload.publisher_provenance;
        if(provenance!==undefined && !accountPublisherProvenanceValid(provenance,this.env,Date.now()))
          throw Error("publisher_provenance_rejected");
        envelope = validatePiObservationEnvelope(sourceEnvelope);
        await verifyPiOutboxSnapshotDigest(sourceEnvelope);
      } catch {
        return json({ error: 'pi_observation_rejected' }, 400);
      }
      const result = await this.ctx.storage.transaction(async (txn) => {
        // Typed request IDs or distinct root outbox IDs, plus Git commits, are replay-fenced atomically.
        // A malformed/full ledger fails closed; a caller cannot reset it.
        let replayLedger;
        try {
          replayLedger = nextPiReplayLedger(await txn.get('pi_replay_ledger'), envelope, Date.now());
        } catch {
          return { rejected: 'pi_observation_replay_or_ledger_held' };
        }
        const prior = await txn.get('pi_account_latest');
        const currentTime = Date.parse(envelope.observation.observed_at);
        const priorTime = Date.parse(prior?.envelope?.observation?.observed_at
          || prior?.envelope?.record?.snapshot?.observed_at || '');
        if (Number.isFinite(priorTime) && priorTime >= currentTime) {
          return { rejected: true };
        }
        const record = {
          schema: 'mmibkr.pi_account_store.v1', write_id: crypto.randomUUID(),
          stored_at_utc: new Date().toISOString(), envelope: sourceEnvelope,
          ...(provenance===undefined?{}:{publisher_provenance:provenance}),
        };
        await txn.put('pi_replay_ledger', replayLedger);
        await txn.put('pi_account_latest', record);
        return { record };
      });
      if (result.rejected) return json({ error: result.rejected === true
        ? 'pi_observation_out_of_order' : result.rejected }, 409);
      const observed = await this.ctx.storage.get('pi_account_latest');
      const seen = await this.ctx.storage.get('pi_replay_ledger');
      if (!observed || observed.write_id !== result.record.write_id
          || observed.envelope?.result_commit_sha !== envelope.result_commit_sha
          || !Array.isArray(seen?.entries)
          || !seen.entries.some(row => row.request_id === piReplayIdentity(envelope)
            && row.result_commit_sha === envelope.result_commit_sha)) {
        return json({ error: 'pi_observation_readback_failed' }, 502);
      }
      return json({ ok: true, durable_readback_verified: true,
        stored_at_utc: result.record.stored_at_utc, observed_at: envelope.observation.observed_at }, 201);
    }
    if (request.method === 'POST' && url.pathname === '/pi-bot/store') {
      let envelope, validated, provenance;
      try {
        const payload=await request.json();
        envelope=payload.envelope;
        provenance=payload.publisher_provenance;
        const pk=['schema','workflow_sha','run_id','verified_at_utc'];
        if (!provenance || Object.keys(provenance).length!==pk.length
            || !pk.every(k=>Object.prototype.hasOwnProperty.call(provenance,k))
            || provenance.schema!=='mmibkr.pi_bot_publisher_provenance.v1'
            || provenance.workflow_sha!==this.env.PI_OBSERVATION_PUBLISHER_APPROVED_SHA
            || !/^[0-9a-f]{40}$/.test(String(provenance.workflow_sha||''))
            || !/^[0-9]{4,24}$/.test(String(provenance.run_id||''))
            || !Number.isFinite(Date.parse(provenance.verified_at_utc))
            || Date.parse(provenance.verified_at_utc)>Date.now()+60000
            || Date.now()-Date.parse(provenance.verified_at_utc)>60000) throw new Error('publisher_provenance_rejected');
        validated = validatePiBotLiveEnvelope(envelope, Date.now(), this.env.PI_BOT_OPAQUE_SOURCE_BINDING_ID);
        await verifyPiBotRootDigest(envelope);
      } catch { return json({ error:'pi_bot_observation_rejected' },400); }
      const outcome = await this.ctx.storage.transaction(async txn => {
        const old = await txn.get('pi_bot_live_latest');
        const ledger = await txn.get('pi_bot_live_ledger') || [];
        if (!Array.isArray(ledger) || ledger.length > 256) return { reject:'pi_bot_ledger_invalid' };
        const rid=validated.replayId, proof=validated.sourceReceiptId;
        // Keep a bounded nonreplay window longer than the 420s signed-input
        // freshness limit. A stale replay is rejected before this transaction,
        // while a healthy 2-minute producer must never fill all 256 slots.
        const minSeen=Date.now()-15*60*1000;
        const liveLedger=ledger.filter(row => {
          if (!row || typeof row.request_id !== 'string' || typeof row.source_receipt_id !== 'string'
              || !/^[a-f0-9]{64}$/.test(row.source_receipt_id)) return true; // fail-closed legacy entry
          if (!Number.isSafeInteger(row.observed_at_ms)) return true; // legacy entry
          return row.observed_at_ms>=minSeen;
        });
        if (liveLedger.some(row=>row?.request_id===rid || row?.source_receipt_id===proof))
          return { reject:'pi_bot_observation_replay' };
        const oldTime = Date.parse(old?.envelope?.receipt?.finished_at
          || old?.envelope?.record?.observed_at || '');
        if (Number.isFinite(oldTime) && validated.observedAtMs <= oldTime)
          return { reject:'pi_bot_observation_out_of_order' };
        if (liveLedger.length >= 256) return { reject:'pi_bot_ledger_capacity_held' };
        const record = {
          schema:'mmibkr.pi_bot_live_store.v1',write_id:crypto.randomUUID(),
          stored_at_utc:new Date().toISOString(), envelope, publisher_provenance:provenance
        };
        await txn.put('pi_bot_live_ledger',[...liveLedger,{request_id:rid,source_receipt_id:proof,observed_at_ms:validated.observedAtMs}]);
        await txn.put('pi_bot_live_latest',record);
        return { record };
      });
      if (outcome.reject) return json({error:outcome.reject},409);
      const readback=await this.ctx.storage.get('pi_bot_live_latest');
      if (!readback || readback.write_id!==outcome.record.write_id
          || readback.envelope.source_receipt_id!==validated.sourceReceiptId)
        return json({error:'pi_bot_observation_readback_failed'},502);
      return json({ok:true,durable_readback_verified:true,
        observed_at:validated.observedAt,
        stored_at_utc:readback.stored_at_utc},201);
    }
    if (request.method === 'GET' && url.pathname === '/pi-bot/latest') {
      const record=await this.ctx.storage.get('pi_bot_live_latest');
      return record ? json(record,200) : json({error:'pi_bot_observation_not_available'},404);
    }

    if (request.method === 'GET' && url.pathname === '/pi/latest') {
      const record = await this.ctx.storage.get('pi_account_latest');
      return record ? json(record, 200) : json({ error: 'pi_observation_not_available' }, 404);
    }

    if (request.method === 'POST' && url.pathname === '/store') {
      const body = await request.json();
      const incomingSnapshot = validateSnapshot(body.snapshot);
      const incomingGeneratedAt = snapshotGeneratedAtMs(incomingSnapshot);
      const incomingOrderKey = snapshotGeneratedAtOrderKey(incomingSnapshot);
      if (incomingGeneratedAt === null || incomingOrderKey === null || incomingGeneratedAt > Date.now() + 60_000) {
        return json({ error: 'snapshot_generated_at_invalid' }, 400);
      }
      // Compare-and-store must share a Durable Object storage transaction.
      // Independent read/put awaits can otherwise interleave concurrent
      // publishers and allow an older completion to overwrite a newer bar.
      const accepted = await this.ctx.storage.transaction(async (txn) => {
        const previousRecord = await txn.get('latest');
        const previousOrderKey = snapshotGeneratedAtOrderKey(previousRecord?.snapshot);
        if (previousOrderKey !== null && incomingOrderKey < previousOrderKey) {
          return { outOfOrder: true };
        }
        const merged = mergeRuntimeProjection(previousRecord, incomingSnapshot);
        const snapshot = merged.snapshot;
        const transport = body.transport && typeof body.transport === 'object'
          ? body.transport
          : {};
        const record = {
          schema: 'mmibkr.operator_console_state.v1',
          // A timestamp plus collection counts is not a durable record
          // identity: another publisher can replace the value before the
          // independent readback. Generate a unique private write identity.
          write_id: crypto.randomUUID(),
          stored_at_utc: new Date().toISOString(),
          snapshot,
          transport: {
            publisher: transport.publisher || {},
            published_at_utc: transport.published_at_utc || null,
            received_runtime_count: incomingSnapshot.runtimes.length,
            stored_runtime_count: snapshot.runtimes.length,
            runtime_merge_applied: merged.runtimeMergeApplied,
          },
        };
        await txn.put('latest', record);
        return { record, merged, snapshot };
      });
      if (accepted.outOfOrder) return json({ error: 'snapshot_out_of_order' }, 409);
      const { record, merged, snapshot } = accepted;
      const readback = await this.ctx.storage.get('latest');
      const readbackVerified = Boolean(
        readback
        && readback.schema === record.schema
        && readback.stored_at_utc === record.stored_at_utc
        && typeof record.write_id === 'string'
        && readback.write_id === record.write_id
        && readback.snapshot?.schema === snapshot.schema
        && Array.isArray(readback.snapshot?.runtimes)
        && readback.snapshot.runtimes.length === snapshot.runtimes.length
        && Array.isArray(readback.snapshot?.positions)
        && readback.snapshot.positions.length === snapshot.positions.length
      );
      if (!readbackVerified) {
        return json({ error: 'operator_snapshot_readback_failed' }, 502);
      }
      return json({
        ok: true,
        stored_at_utc: record.stored_at_utc,
        durable_readback_verified: true,
        received_runtime_count: incomingSnapshot.runtimes.length,
        runtime_count: snapshot.runtimes.length,
        previous_runtime_count: merged.previousRuntimeCount,
        runtime_merge_applied: merged.runtimeMergeApplied,
      }, 201);
    }

    if (request.method === 'GET' && url.pathname === '/latest') {
      const record = await this.ctx.storage.get('latest');
      if (!record) return json({ error: 'operator_snapshot_not_available' }, 404);
      return json(record, 200);
    }

    if (request.method === 'POST' && url.pathname === '/promotion/candidates') {
      const body = await request.json();
      try {
        const receipt = await storePromotionCandidates(
          this.ctx.storage,
          body.snapshot,
          body.publisher || {},
        );
        return json(receipt, 201);
      } catch (error) {
        return json({
          error: 'promotion_candidates_rejected',
          reason: String(error?.message || 'invalid'),
        }, 400);
      }
    }

    if (request.method === 'GET' && url.pathname === '/promotion/latest') {
      return json(await readPromotionState(this.ctx.storage), 200);
    }

    if (request.method === 'POST' && url.pathname === '/promotion/decision') {
      const body = await request.json();
      try {
        const receipt = await recordPromotionDecision(
          this.ctx.storage,
          body.decision,
          body.operator || {},
        );
        return json(receipt, 201);
      } catch (error) {
        return json({
          error: 'promotion_decision_rejected',
          reason: String(error?.message || 'invalid'),
        }, 409);
      }
    }

    return json({ error: 'not_found' }, 404);
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    // Version URLs can be public and share production Durable Objects.
    // Admit only the existing Access-locked canonical HTTPS origin before
    // ANY machine, human, or static-asset route. Do not trust forwarded hosts.
    if (url.origin !== 'https://mmibkr-operator-console.slenderiq.workers.dev') {
      return json({ error: 'operator_origin_not_admitted' }, 403);
    }

    if (request.method === 'POST' && url.pathname === '/v1/pi-live-financial') {
      // The owner-approved, Access-service-authenticated direct Pi path.
      // This never reads or writes Git and cannot grant broker authorization.
      try { await verifyPiFinancePublisher(request, env); }
      catch { return json({error:'pi_financial_machine_not_admitted'},403); }
      const statedSize = Number(request.headers.get('content-length') || 0);
      if (!Number.isFinite(statedSize) || statedSize > FINANCE_MAX_BYTES) {
        return json({error:'pi_financial_payload_too_large'},413);
      }
      let body, count=0;
      const chunks=[];
      try {
        const stream = request.body?.getReader();
        if (!stream) throw new Error('empty_body');
        while (true) {
          const {done,value} = await stream.read();
          if (done) break;
          count += value?.byteLength || 0;
          if (count > FINANCE_MAX_BYTES) {
            await stream.cancel().catch(() => {});
            return json({error:'pi_financial_payload_too_large'},413);
          }
          chunks.push(value);
        }
        if (!count) throw new Error('empty_body');
        const raw=new Uint8Array(count); let at=0;
        for (const chunk of chunks) { raw.set(chunk,at); at+=chunk.byteLength; }
        body=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(raw));
        await verifyPrivateFinancial(body,env);
      } catch {
        return json({error:'pi_financial_envelope_rejected'},400);
      }
      const stored=await stateStub(env).fetch(new Request('https://operator-state.internal/pi-finance/store',{
        method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({envelope:body}),
      }));
      if (!stored.ok) return stored;
      const accepted=await stored.json();
      if (accepted.ok !== true || accepted.broker_mutation_authority !== false) {
        return json({error:'pi_financial_durable_store_unverified'},502);
      }
      return json({ok:true,accepted:accepted.accepted === true,
        durable_readback_verified:true,broker_mutation_authority:false},202);
    }

    if (request.method === 'POST' && url.pathname === '/v1/pi-bot-live-status') {
      // Same approved exact-source OIDC publisher, distinct bot-origin action
      // and replay scope. Never derive it from the paper/account envelope.
      let publisher;
      try { publisher=await verifyPiObservationPublisher(request, env); }
      catch { return json({error:'unauthorized'},401); }
      const length=Number(request.headers.get('content-length')||0);
      if (Number.isFinite(length) && length>8192) return json({error:'pi_bot_payload_too_large'},413);
      let envelope;
      try {
        const raw=await request.text();
        if (new TextEncoder().encode(raw).length>8192) throw new Error('too_large');
        envelope=JSON.parse(raw);
        validatePiBotLiveEnvelope(envelope, Date.now(), env.PI_BOT_OPAQUE_SOURCE_BINDING_ID);
        await verifyPiBotRootDigest(envelope);
      } catch { return json({error:'pi_bot_observation_rejected'},400); }
      const result=await stateStub(env).fetch(new Request('https://operator-state.internal/pi-bot/store',{
        method:'POST',headers:{'content-type':'application/json'},
        body:JSON.stringify({envelope,publisher_provenance:{
          schema:'mmibkr.pi_bot_publisher_provenance.v1',
          workflow_sha:env.PI_OBSERVATION_PUBLISHER_APPROVED_SHA,
          run_id:publisher.run_id,verified_at_utc:new Date().toISOString(),
        }}),
      }));
      if (!result.ok) return result;
      const receipt=await result.json();
      if (receipt.durable_readback_verified!==true)
        return json({error:'pi_bot_readback_unverified'},502);
      return json({ok:true,schema:'mmibkr.pi_bot_live_publish_receipt.v1',
        observed_at:receipt.observed_at,stored_at_utc:receipt.stored_at_utc,
        durable_readback_verified:true,broker_mutation_authority:false},201);
    }

    if (request.method === 'POST' && url.pathname === '/v1/pi-account-observation') {
      // Machine ingress is deliberately separate from browser Access and paper-only ingestion.
      let publisher;
      try { publisher = await verifyPiObservationPublisher(request, env); }
      catch { return json({ error: 'unauthorized' }, 401); }
      const size = Number(request.headers.get('content-length') || 0);
      if (Number.isFinite(size) && size > MAX_PI_OBSERVATION_BYTES) {
        return json({ error: 'pi_observation_too_large' }, 413);
      }
      let envelope;
      let incoming;
      try {
        const raw = await request.text();
        if (new TextEncoder().encode(raw).length > MAX_PI_OBSERVATION_BYTES) {
          return json({ error: 'pi_observation_too_large' }, 413);
        }
        incoming = JSON.parse(raw);
        envelope = validatePiObservationEnvelope(incoming);
        await verifyPiOutboxSnapshotDigest(incoming);
      } catch {
        return json({ error: 'pi_observation_rejected' }, 400);
      }
      const stored = await stateStub(env).fetch(new Request('https://operator-state.internal/pi/store', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ envelope: incoming, publisher,
          publisher_provenance:{schema:"mmibkr.pi_account_publisher_provenance.v1",
            workflow_sha:env.PI_OBSERVATION_PUBLISHER_APPROVED_SHA,
            run_id:publisher.run_id,verified_at_utc:new Date().toISOString()} }),
      }));
      if (!stored.ok) return stored;
      const receipt = await stored.json();
      if (receipt.durable_readback_verified !== true) {
        return json({ error: 'pi_observation_readback_unverified' }, 502);
      }
      return json({ ok: true, schema: 'mmibkr.pi_operator_publish_receipt.v1',
        stored_at_utc: receipt.stored_at_utc, observed_at: receipt.observed_at,
        durable_readback_verified: true, broker_mutation_authority: false,
        live_execution_allowed: false }, 201);
    }

    if (request.method === 'POST' && url.pathname === '/v1/operator-snapshot') {
      const length = Number(request.headers.get('content-length') || 0);
      if (Number.isFinite(length) && length > MAX_SNAPSHOT_BYTES) {
        return json({ error: 'snapshot_too_large' }, 413);
      }

      let publisher;
      try {
        publisher = await verifyPublisher(request);
      } catch {
        return json({ error: 'unauthorized' }, 401);
      }

      let text;
      let snapshot;
      try {
        text = await request.text();
        if (new TextEncoder().encode(text).length > MAX_SNAPSHOT_BYTES) {
          return json({ error: 'snapshot_too_large' }, 413);
        }
        snapshot = validateSnapshot(JSON.parse(text));
      } catch (error) {
        return json({
          error: 'snapshot_rejected',
          reason: String(error?.message || 'invalid'),
        }, 400);
      }

      const stub = stateStub(env);
      const stored = await stub.fetch(new Request('https://operator-state.internal/store', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          snapshot,
          transport: {
            publisher,
            published_at_utc: new Date().toISOString(),
          },
        }),
      }));
      if (stored.status === 409) return json({ error: 'snapshot_out_of_order' }, 409);
      if (!stored.ok) return json({ error: 'snapshot_store_failed' }, 502);
      const receipt = await stored.json();
      if (receipt.durable_readback_verified !== true) {
        return json({ error: 'snapshot_readback_unverified' }, 502);
      }
      return json({
        ok: true,
        schema: 'mmibkr.operator_console_publish_receipt.v1',
        stored_at_utc: receipt.stored_at_utc,
        source_sha: snapshot?.runtime?.source_sha || null,
        received_runtime_count: receipt.received_runtime_count,
        runtime_count: receipt.received_runtime_count,
        stored_runtime_count: receipt.runtime_count,
        previous_runtime_count: receipt.previous_runtime_count,
        runtime_merge_applied: receipt.runtime_merge_applied === true,
        positions_count: snapshot.positions.length,
        durable_readback_verified: true,
        credentials_included: false,
        tokens_included: false,
        broker_mutation_authority: false,
        live_execution_allowed: false,
      }, 201);
    }

    if (request.method === 'POST' && url.pathname === '/v1/promotion-candidates') {
      const length = Number(request.headers.get('content-length') || 0);
      if (Number.isFinite(length) && length > MAX_PROMOTION_BYTES) {
        return json({ error: 'promotion_payload_too_large' }, 413);
      }

      let publisher;
      try {
        publisher = await verifyPromotionPublisher(request);
      } catch {
        return json({ error: 'unauthorized' }, 401);
      }

      let snapshot;
      try {
        const raw = await request.text();
        if (new TextEncoder().encode(raw).length > MAX_PROMOTION_BYTES) {
          return json({ error: 'promotion_payload_too_large' }, 413);
        }
        snapshot = validatePromotionCandidateSnapshot(JSON.parse(raw));
      } catch (error) {
        return json({
          error: 'promotion_candidates_rejected',
          reason: String(error?.message || 'invalid'),
        }, 400);
      }

      const stored = await stateStub(env).fetch(
        new Request('https://operator-state.internal/promotion/candidates', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ snapshot, publisher }),
        }),
      );
      if (!stored.ok) return stored;
      const receipt = await stored.json();
      return json({
        ...receipt,
        private_source_included: false,
        broker_mutation_authority: false,
        live_execution_allowed: false,
      }, 201);
    }

    if (request.method === 'GET' && url.pathname === '/v1/promotion-review-read') {
      try {
        await verifySnapshotReader(request);
      } catch {
        return json({ error: 'unauthorized' }, 401);
      }
      const stored = await stateStub(env).fetch(
        new Request('https://operator-state.internal/promotion/latest'),
      );
      if (!stored.ok) return stored;
      return json(machinePromotionProjection(await stored.json()), 200);
    }

    if (request.method === 'GET' && url.pathname === '/v1/operator-snapshot-read') {
      let reader;
      try {
        reader = await verifySnapshotReader(request);
      } catch {
        return json({ error: 'unauthorized' }, 401);
      }

      const scope=request.headers.get('x-mmibkr-read-scope');
      if(scope!==null && scope!== 'operator_snapshot') {
        if(scope!==LIVE_READ_SCOPE || !livePresentationReaderAllowed(reader,env))
          return json({error:'live_presentation_scope_not_admitted'},403);
        return readLivePresentation(env,reader);
      }

      const stored = await stateStub(env).fetch(
        new Request('https://operator-state.internal/latest'),
      );
      if (!stored.ok) return stored;

      const record = await stored.json();
      let snapshot;
      try {
        snapshot = validateSnapshot(record.snapshot);
      } catch {
        return json({ error: 'operator_snapshot_state_invalid' }, 502);
      }

      return json({
        ok: true,
        schema: 'mmibkr.operator_console_machine_read.v1',
        stored_at_utc: record.stored_at_utc || null,
        snapshot,
        reader: {
          repository: reader.repository,
          repository_visibility: reader.repository_visibility,
          workflow_ref: reader.workflow_ref,
          run_id: reader.run_id,
        },
        broker_mutation_authority: false,
        live_execution_allowed: false,
      }, 200);
    }

    let accessIdentity;
    try {
      accessIdentity = await verifyAccess(request, env);
    } catch {
      return json({ error: 'access_denied' }, 403);
    }

    if (request.method === 'GET' && url.pathname === '/operator/pi-owner-approval') {
      return piOwnerApprovalPage();
    }
    if (request.method === 'GET' && url.pathname === '/operator/pi-owner-approval.js') {
      return piOwnerApprovalClientJs();
    }

    // This dedicated Access-locked host is the operator console, not the
    // full MM backend. React's generic '/' route targets unsupported Markets.
    if (request.method === 'GET' && url.pathname === '/') {
      return new Response(null, {
        status: 302,
        headers: { location: '/bot-console', 'cache-control': 'private, no-store' },
      });
    }

    if (request.method === 'GET' && url.pathname === '/healthz') {
      return json({
        ok: true,
        service: 'mmibkr-operator-console',
        access_configured: Boolean(env.ACCESS_TEAM_DOMAIN && env.ACCESS_AUD),
        operator_state_configured: Boolean(env.OPERATOR_STATE),
        static_assets_configured: Boolean(env.ASSETS),
        live_execution_allowed: false,
      });
    }

    // Independent on-device Ed25519 signature. The GitHub-deployable Worker
    // never creates, imports or persists the operator's private signing key.
    if (request.method === 'GET' && url.pathname === '/api/pi-owner/device-status') {
      return json({schema:'commandcenter.pi.device_signing_transport.v1',
        device_signer_required:true, worker_signing_retired:true,
        owner_public_key_configured:Boolean(env.PI_OWNER_ROOT_PUBLIC_KEY_PEM
          && env.PI_OWNER_ENROLLED_PUB_SHA256),
        private_queue_transport_configured:Boolean(env.PI_OWNER_QUEUE_GITHUB_TOKEN),
        legacy_worker_signer_disabled:env.PI_OWNER_SIGNER_ENABLED !== '1',
      },200);
    }
    if (request.method === 'POST' && url.pathname === '/api/pi-owner/dispatch-signed') {
      if (!operatorDecisionRequestIsSameOrigin(request)) {
        return json({error:'pi_owner_origin_rejected'},403);
      }
      let input;
      try {
        const raw=await request.text();
        if (new TextEncoder().encode(raw).length>10000) return json({error:'pi_owner_payload_too_large'},413);
        input=JSON.parse(raw);
        if (!input || typeof input !== 'object' || input.approve_exact_release !== true) {
          return json({error:'pi_owner_explicit_review_required'},403);
        }
      } catch {
        return json({error:'pi_owner_payload_rejected'},400);
      }
      let verified;
      try {
        verified=await verifyPiOwnerDeviceGrant(env, accessIdentity,
          input.kind,input.request,input.approval,input.signed_grant);
      } catch (error) {
        return json({error:'pi_owner_independent_signature_rejected',
          reason:String(error?.message || 'invalid_approval')},403);
      }
      try {
        const receipt=input.kind==='root_release'
          ? await publishPiRootReleaseGrant(env,input.request,input.signed_grant)
          : await publishPiOwnerGrant(
            env,input.kind,input.approval,input.request,input.signed_grant);
        return json({...receipt,ok:true,signer_key_sha256:verified.key_sha256,
          independent_device_signature_verified:true,
          pi_root_execution_verified:false},202);
      } catch(error) {
        return json({error:'pi_owner_signed_grant_transport_failed',
          reason:String(error?.message || 'queue_unavailable'),
          request_id:verified.request_id,signature_verified:true,
          pi_root_execution_verified:false},503);
      }
    }
    if (request.method === 'GET' && url.pathname === '/api/pi-owner/receipt') {
      try {
        const result = url.searchParams.get('kind')==='root_release'
          ? await readPiRootReleaseReceipt(env,url.searchParams.get('request_id'))
          : await readPiOwnerRootReceipt(
            env, url.searchParams.get('request_id'),
          );
        return json(result, result.status === 'PENDING' ? 202 : 200);
      } catch {
        return json({error:'pi_owner_root_outbox_read_unavailable'},503);
      }
    }
    if (request.method === 'GET' && url.pathname === '/api/pi-owner/status') {
      try {
        return await piOwnerStub(env).fetch(new Request('https://pi-owner.internal/status'));
      } catch {
        return json({error:'pi_owner_status_unavailable'},503);
      }
    }

    if (request.method === 'POST' && (
      url.pathname === '/api/pi-owner/initialize'
      || url.pathname === '/api/pi-owner/enroll'
      || url.pathname === '/api/pi-owner/approve'
    )) {
      return json({error:'pi_owner_cloud_private_key_issuer_retired',
        next:'sign_locally_then_dispatch_signed_grant'},410);
    }

    if (request.method === 'GET' && url.pathname === '/api/promotion-review') {
      const stored = await stateStub(env).fetch(
        new Request('https://operator-state.internal/promotion/latest'),
      );
      return stored;
    }

    if (request.method === 'POST' && url.pathname === '/api/promotion-review/decision') {
      if (!operatorDecisionRequestIsSameOrigin(request)) {
        return json({ error: 'operator_mutation_origin_rejected' }, 403);
      }
      let decision;
      try {
        const raw = await request.text();
        if (new TextEncoder().encode(raw).length > 64 * 1024) {
          return json({ error: 'promotion_decision_too_large' }, 413);
        }
        decision = JSON.parse(raw);
      } catch {
        return json({ error: 'invalid_json' }, 400);
      }
      const stored = await stateStub(env).fetch(
        new Request('https://operator-state.internal/promotion/decision', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ decision, operator: accessIdentity }),
        }),
      );
      return stored;
    }

    if (request.method === 'GET' && url.pathname === '/api/pi-bot-live-status') {
      // Access-verified human only. No browser-to-Pi/broker requests.
      const stored=await stateStub(env).fetch(new Request('https://operator-state.internal/pi-bot/latest'));
      if (!stored.ok) return stored;
      try { return json(piBotLiveOperatorView(await stored.json(), Date.now(), env.PI_BOT_OPAQUE_SOURCE_BINDING_ID, env.PI_OBSERVATION_PUBLISHER_APPROVED_SHA),200); }
      catch { return json({error:'pi_bot_observation_stale_or_unverified'},503); }
    }

    if (request.method === 'GET' && url.pathname === '/api/operator/live-account') {
      // The existing human Access email+RS256 identity was checked above.
      // Never return HMAC, account hash or machine credentials.
      const result=await stateStub(env).fetch(new Request('https://operator-state.internal/pi-finance/latest'));
      return new Response(result.body,{status:result.status,headers:{
        'content-type':'application/json; charset=utf-8',
        'cache-control':'private, no-store, max-age=0',
        'pragma':'no-cache','x-content-type-options':'nosniff',
      }});
    }

    if (request.method === 'GET' && url.pathname === '/api/pi-account-observation') {
      // Cloudflare Access already authenticated the human above. No browser broker socket.
      const stored = await stateStub(env).fetch(new Request('https://operator-state.internal/pi/latest'));
      if (!stored.ok) return stored;
      try { return json(piOperatorView(await stored.json()), 200); }
      catch { return json({ error: 'pi_observation_stale_or_unverified' }, 503); }
    }

    if (request.method === 'GET' && url.pathname === '/api/operator-snapshot') {
      const stored = await stateStub(env).fetch(
        new Request('https://operator-state.internal/latest'),
      );
      if (!stored.ok) return stored;
      const record = await stored.json();
      let snapshot;
      try {
        snapshot = validateSnapshot(record.snapshot);
      } catch {
        return json({ error: 'operator_snapshot_state_invalid' }, 502);
      }
      return json(snapshot, 200);
    }

    // This Worker only exposes the explicitly admitted read-only/operator APIs.
    // Never return SPA HTML with HTTP 200 for an unsupported MM backend API.
    if (url.pathname === '/api' || url.pathname.startsWith('/api/')
        || url.pathname === '/v1' || url.pathname.startsWith('/v1/')) {
      return json({ error: 'operator_api_not_supported' }, 404);
    }

    // This Access-locked Worker is NOT the full /markets React application.
    // Cloudflare static-asset SPA fallback must not serve a convincing 200
    // for unsupported full-app or invented browser navigation routes.
    const dedicatedBrowserRoutes = new Set([
      '/bot-console',
      '/operator/forward-execution',
      '/operator/promotion-review',
    ]);
    // Full V4 route publication is a separate protected release from the
    // existing dedicated Bot Console. A real exact-build/served acceptance
    // must set this owner-managed gate; a generic SPA fallback never grants it.
    if (env.MMIBKR_FULL_V4_ROUTES_ADMITTED === '1') {
      for (const route of ['/markets', '/portfolio', '/portfolio/positions']) {
        dedicatedBrowserRoutes.add(route);
      }
    }
    const staticAssetPath = url.pathname.startsWith('/assets/')
      || /\.(?:ico|svg|png|webp|jpe?g|gif|webmanifest|txt|js|css|woff2?|ttf)$/.test(url.pathname);
    if (!dedicatedBrowserRoutes.has(url.pathname) && !staticAssetPath) {
      return json({ error: 'operator_browser_route_not_supported' }, 404);
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return json({ error: 'operator_browser_method_not_supported' }, 405);
    }
    if (!env.ASSETS) return json({ error: 'static_assets_not_deployed' }, 503);
    return secureAssetResponse(await env.ASSETS.fetch(request));
  },
};
