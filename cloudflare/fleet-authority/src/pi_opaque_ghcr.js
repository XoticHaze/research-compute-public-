// GHCR image-only source selection from the existing private MM repository.
// Trigger, public GitHub logs and public artifacts contain no private source SHA.
export const PI_GHCR_OPAQUE_PUBLISH_IDENTITY = Object.freeze({
  repository: 'XoticHaze/mm-ibkr-runtime',
  ref: 'refs/heads/main',
  workflow_ref:
    'XoticHaze/mm-ibkr-runtime/.github/workflows/mmibkr-ghcr-opaque-publish-r1.yml@refs/heads/main',
});

const PRIVATE_REPO = 'XoticHaze/mm-IBKR';
const CANDIDATE = 'deploy/pi-bot/ghcr_release_candidate_current.v1.json';
const SUITES = Object.freeze([
  'test_pi_root_external_baseline_owner_epoch_20261106',
  'test_pi_canonical_live_fill_commit_bridge_20261106',
  'test_pi_canonical_pending_live_fill_recovery_20261106',
  'test_pi_canonical_account_margin_cap_bridge_20261106',
  'test_pi_canonical_margin_call_binding_20261106',
  'test_selected_runtime_live_execution_ledger_v1',
]);

async function resolveLegacyPiImageCandidate(env, {
  fetchImpl = fetch, nowMs = Date.now(),
} = {}) {
  const token = String(env.MMIBKR_PRIVATE_SOURCE_TOKEN || '');
  if (!token || token.length > 512 || /[\r\n\0]/.test(token)) {
    throw new Error('private_pi_candidate_credential_missing');
  }
  const base = 'https://api.github.com/repos/' + PRIVATE_REPO;
  const get = async (path) => {
    let response;
    try {
      response = await fetchImpl(base + path, {
        method: 'GET',
        headers: {
          Accept: 'application/vnd.github+json',
          Authorization: 'Bearer ' + token,
          'User-Agent': 'mmibkr-pi-opaque-ghcr-publisher-r1',
        },
      });
    } catch {
      throw new Error('private_pi_candidate_github_unavailable');
    }
    if (!response.ok) throw new Error('private_pi_candidate_github_denied');
    return response.json();
  };
  const file = await get('/contents/' + CANDIDATE + '?ref=main');
  if (file.encoding !== 'base64' || typeof file.content !== 'string'
      || file.content.length > 32768) {
    throw new Error('private_pi_candidate_file_invalid');
  }
  let doc;
  try {
    doc = JSON.parse(atob(file.content.replace(/\s/g, '')));
  } catch {
    throw new Error('private_pi_candidate_json_invalid');
  }
  const sha = doc && doc.source_sha;
  const branch = doc && doc.source_branch_at_review;
  const expiry = Date.parse(doc && doc.release_expiry_utc);
  if (!doc || doc.schema !== 'mmibkr.pi_ghcr_release_candidate.v1'
      || doc.approval_level !== 'GHCR_PRIVATE_IMAGE_BUILD_AND_PUBLISH_ONLY_NOT_RUNTIME_OR_BROKER_APPROVAL'
      || doc.source_repository !== PRIVATE_REPO
      || !/^[a-f0-9]{40}$/.test(String(sha || ''))
      || doc.source_branch_head_at_review !== sha
      || typeof branch !== 'string' || !/^release\/pi-bot-[a-z0-9-]+$/.test(branch)
      || doc.require_exact_commit_sha !== true
      || doc.target_registry !== 'ghcr.io/xotichaze/mmibkr-pi-canonical-private-20261030'
      || doc.target_visibility !== 'private' || doc.platform !== 'linux/arm64'
      || doc.dockerfile !== 'deploy/pi-bot/Dockerfile'
      || doc.approval_not_sufficient_for_live !== true
      || !Array.isArray(doc.native_brokerless_suites)
      || doc.native_brokerless_suites.length !== SUITES.length
      || !SUITES.every((suite, i) => doc.native_brokerless_suites[i] === suite)
      || !Number.isFinite(expiry) || expiry <= nowMs) {
    throw new Error('private_pi_candidate_policy_invalid');
  }
  const ref = await get('/git/ref/heads/' + branch);
  if (!ref || !ref.object || ref.object.sha !== sha) {
    throw new Error('private_pi_candidate_branch_drift');
  }
  return { source_sha: sha, native_brokerless_suites: [...SUITES],
    image_only: true, broker_authorized: false };
}

// Gateway uses the same opaque publisher identity/endpoints, but independent
// private owner-reviewed role and candidate records. No private target,
// source, context digest, or owner receipt is compiled into public source.
const CAMPAIGN_PATH = 'deploy/ghcr_release_campaign_current.v1.json';
const GATEWAY_ROLE_PATH = 'deploy/split-gateway/ghcr_role_registry_current.v1.json';
const GATEWAY_CANDIDATE_PATH = 'deploy/split-gateway/ghcr_release_candidate_current.v1.json';
const HEX40 = /^[a-f0-9]{40}$/;
const HEX64 = /^[a-f0-9]{64}$/;
const GATEWAY_PROFILE = 'gateway_controller_overlay';
const exactKeys = (obj, keys) => obj && typeof obj === 'object' && !Array.isArray(obj)
  && Object.keys(obj).sort().join(',') === [...keys].sort().join(',');

function decodePrivateFile(file, expectedBlob = null) {
  if (!file || file.encoding !== 'base64' || typeof file.content !== 'string'
      || file.content.length > 32768 || !HEX40.test(String(file.sha || ''))
      || (expectedBlob !== null && file.sha !== expectedBlob)) {
    throw new Error('private_gateway_review_blob_invalid');
  }
  try { return JSON.parse(atob(file.content.replace(/\s/g, ''))); }
  catch { throw new Error('private_gateway_review_json_invalid'); }
}
function exactExpiration(value, nowMs) {
  const t = Date.parse(value);
  return Number.isFinite(t) && t > nowMs && t - nowMs <= 3600000;
}

export async function resolvePiImageCandidate(env, {
  fetchImpl = fetch, nowMs = Date.now(),
} = {}) {
  const token = String(env.MMIBKR_PRIVATE_SOURCE_TOKEN || '');
  if (!token || token.length > 512 || /[\r\n\0]/.test(token)) {
    throw new Error('private_pi_candidate_credential_missing');
  }
  const base = 'https://api.github.com/repos/' + PRIVATE_REPO;
  const get = async (path, allowMissing = false) => {
    let response;
    try {
      response = await fetchImpl(base + path, {
        method: 'GET',
        headers: {Accept: 'application/vnd.github+json',
          Authorization: 'Bearer ' + token,
          'User-Agent': 'mmibkr-pi-opaque-ghcr-publisher-r1'},
      });
    } catch { throw new Error('private_gateway_candidate_github_unavailable'); }
    if (allowMissing && response.status === 404) return null;
    if (!response.ok) throw new Error('private_gateway_candidate_github_denied');
    return response.json();
  };
  const marker = await get('/contents/' + CAMPAIGN_PATH + '?ref=main', true);
  // Existing BOT path and all its existing gates remain exactly as before
  // when no independently activated Gateway campaign exists.
  if (marker === null) return resolveLegacyPiImageCandidate(env, {fetchImpl, nowMs});
  const selection = decodePrivateFile(marker);
  if (!exactKeys(selection, ['schema','role','candidate_blob','role_registry_blob','campaign_id',
        'expires_at','owner_admission_receipt_sha256'])
      || selection.schema !== 'mmibkr.pi_ghcr_gateway_campaign_selector.v1'
      || selection.role !== 'GATEWAY'
      || !HEX40.test(String(selection.candidate_blob || ''))
      || !HEX40.test(String(selection.role_registry_blob || ''))
      || !HEX64.test(String(selection.owner_admission_receipt_sha256 || ''))
      || !/^[A-Za-z0-9_.:-]{8,100}$/.test(String(selection.campaign_id || ''))
      || !exactExpiration(selection.expires_at, nowMs)) {
    throw new Error('private_gateway_campaign_selector_invalid');
  }
  const registry = decodePrivateFile(
    await get('/contents/' + GATEWAY_ROLE_PATH + '?ref=main'), selection.role_registry_blob);
  if (!exactKeys(registry, ['schema','status','role','target_registry','package_id','visibility',
      'publisher_workflow_ref','source_repository','owner_admission_receipt_sha256',
      'encrypted_transport_admitted','profile'])
      || registry.schema !== 'mmibkr.pi_ghcr_gateway_role_registry.v1'
      || registry.status !== 'OWNER_APPROVED_GATEWAY_PUBLISHER_SCOPE'
      || registry.role !== 'GATEWAY' || registry.visibility !== 'private'
      || registry.source_repository !== PRIVATE_REPO
      || registry.profile !== GATEWAY_PROFILE
      || registry.publisher_workflow_ref !== PI_GHCR_OPAQUE_PUBLISH_IDENTITY.workflow_ref
      || registry.owner_admission_receipt_sha256 !== selection.owner_admission_receipt_sha256
      || registry.encrypted_transport_admitted !== true
      || !/^ghcr\.io\/xotichaze\/[a-z0-9][a-z0-9._-]{0,90}$/.test(String(registry.target_registry || ''))
      || registry.target_registry === 'ghcr.io/xotichaze/mmibkr-pi-canonical-private-20261030'
      || !Number.isSafeInteger(registry.package_id) || registry.package_id <= 0) {
    throw new Error('private_gateway_role_registry_invalid');
  }
  const doc = decodePrivateFile(
    await get('/contents/' + GATEWAY_CANDIDATE_PATH + '?ref=main'), selection.candidate_blob);
  if (!exactKeys(doc, ['schema','role','approval_level','source_repository','source_sha',
      'source_branch_at_review','source_branch_head_at_review','require_exact_commit_sha',
      'target_registry','target_visibility','package_id','platform','profile','parent_image',
      'controller_git_blob','controller_sha256','context_sha256','campaign_id',
      'owner_admission_receipt_sha256','release_expiry_utc',
      'approval_not_sufficient_for_live'])
      || doc.schema !== 'mmibkr.pi_gateway_ghcr_release_candidate.v1'
      || doc.role !== 'GATEWAY' || doc.profile !== GATEWAY_PROFILE
      || doc.approval_level !== 'GHCR_PRIVATE_IMAGE_BUILD_AND_PUBLISH_ONLY_NOT_RUNTIME_OR_BROKER_APPROVAL'
      || doc.source_repository !== PRIVATE_REPO || !HEX40.test(String(doc.source_sha || ''))
      || doc.source_branch_head_at_review !== doc.source_sha
      || !/^release\/pi-gateway-[a-z0-9-]+$/.test(String(doc.source_branch_at_review || ''))
      || doc.require_exact_commit_sha !== true || doc.approval_not_sufficient_for_live !== true
      || doc.platform !== 'linux/arm64' || doc.target_visibility !== 'private'
      || doc.target_registry !== registry.target_registry || doc.package_id !== registry.package_id
      || doc.campaign_id !== selection.campaign_id
      || doc.owner_admission_receipt_sha256 !== selection.owner_admission_receipt_sha256
      || doc.release_expiry_utc !== selection.expires_at
      || !/^ghcr\.io\/code-hustler-ft3d\/ibg-controller@sha256:[a-f0-9]{64}$/.test(String(doc.parent_image || ''))
      || !HEX40.test(String(doc.controller_git_blob || '')) || !HEX64.test(String(doc.controller_sha256 || ''))
      || !HEX64.test(String(doc.context_sha256 || ''))) {
    throw new Error('private_gateway_candidate_policy_invalid');
  }
  const ref = await get('/git/ref/heads/' + doc.source_branch_at_review);
  if (!ref || !ref.object || ref.object.sha !== doc.source_sha) {
    throw new Error('private_gateway_candidate_branch_drift');
  }
  // Only the authenticated private caller receives the exact fields. The
  // existing archive HTTP and Durable Object gates call this same resolver.
  return {role:'GATEWAY', source_sha:doc.source_sha, profile:doc.profile,
    target_registry:doc.target_registry, package_id:doc.package_id,
    parent_image:doc.parent_image, controller_git_blob:doc.controller_git_blob,
    controller_sha256:doc.controller_sha256, context_sha256:doc.context_sha256,
    campaign_id:doc.campaign_id, publication_only:true,
    image_only:true, broker_authorized:false};
}
