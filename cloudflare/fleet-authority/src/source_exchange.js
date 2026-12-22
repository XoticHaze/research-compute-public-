import {
  PI_GHCR_OPAQUE_PUBLISH_IDENTITY,
  resolvePiImageCandidate,
} from './pi_opaque_ghcr.js';
import { sealPrivateOverEmploy, privateWebHeldReason } from './private_web_source_seal.js';

const GITHUB_ISSUER = 'https://token.actions.githubusercontent.com';
const GITHUB_JWKS = 'https://token.actions.githubusercontent.com/.well-known/jwks';
const EXPECTED_AUDIENCE = 'mmibkr-fleet-authority';

const TRANSITIONAL_RUNTIME_IDENTITY = {
  repository: 'XoticHaze/research-compute-public-',
  ref: 'refs/heads/main',
  workflow_ref:
    'XoticHaze/research-compute-public-/.github/workflows/mmibkr-selected-runtime-cloud-r1.yml@refs/heads/main',
};

const CANONICAL_RUNTIME_IDENTITY = {
  repository: 'XoticHaze/mm-ibkr-runtime',
  ref: 'refs/heads/main',
  workflow_ref:
    'XoticHaze/mm-ibkr-runtime/.github/workflows/mmibkr-selected-runtime-cloud-r1.yml@refs/heads/main',
};

const ALLOWED_RUNTIME_IDENTITIES = [
  TRANSITIONAL_RUNTIME_IDENTITY,
  CANONICAL_RUNTIME_IDENTITY,
];

const LIVE_BOT_SOURCE_UNWRAP_IDENTITY = {
  repository: 'XoticHaze/research-compute-public-',
  ref: 'refs/heads/main',
  workflow_ref:
    'XoticHaze/research-compute-public-/.github/workflows/mmibkr-selected-runtime-live-owner-r1.yml@refs/heads/main',
};

const UI_BUILD_VALIDATION_IDENTITY = {
  repository: 'XoticHaze/research-compute-public-',
  ref: 'refs/heads/main',
  workflow_ref:
    'XoticHaze/research-compute-public-/.github/workflows/mm-ui-react-exact-build-r1.yml@refs/heads/main',
};

const SOURCE_VAULT_BOOTSTRAP_IDENTITY = {
  repository: 'XoticHaze/mm-ibkr-runtime',
  ref: 'refs/heads/main',
  workflow_ref:
    'XoticHaze/mm-ibkr-runtime/.github/workflows/mmibkr-source-vault-bootstrap-r1.yml@refs/heads/main',
};

// A single dedicated, no-broker Cloudflare canary deployer. Do NOT reuse
// this identity for broker secrets, private-source publishing, or generic streams.
const CLOUD_CANARY_DEPLOY_IDENTITY = {
  repository: 'XoticHaze/research-compute-public-',
  ref: 'refs/heads/main',
  workflow_ref:
    'XoticHaze/research-compute-public-/.github/workflows/mmibkr-cloudflare-live-canary-r1.yml@refs/heads/main',
};
const CLOUD_CANARY_DEPLOY_APPROVED_SOURCE =
  '9a190fe66665c8f673d227a41c4544889a2cf2cb';

const PRIVATE_WEB_SOURCE_CAPSULE_IDENTITY = {
  repository: 'XoticHaze/research-compute-public-',
  ref: 'refs/heads/main',
  workflow_ref: 'XoticHaze/research-compute-public-/.github/workflows/cc-private-web-source-capsule-r1.yml@refs/heads/main',
};

const OPERATOR_CONSOLE_DEPLOY_IDENTITY = {
  repository: 'XoticHaze/research-compute-public-',
  ref: 'refs/heads/main',
  workflow_ref:
    'XoticHaze/research-compute-public-/.github/workflows/mmibkr-operator-console-deploy-r1.yml@refs/heads/main',
};

const MISSED_TRADE_AUDIT_IDENTITY = {
  repository: 'XoticHaze/research-compute-public-',
  ref: 'refs/heads/main',
  workflow_ref:
    'XoticHaze/research-compute-public-/.github/workflows/mmibkr-selected-runtime-missed-trade-audit-r1.yml@refs/heads/main',
};

const PAPER_ACCOUNT_HYGIENE_COORDINATOR_IDENTITY = {
  repository: 'XoticHaze/research-compute-public-',
  ref: 'refs/heads/main',
  workflow_ref:
    'XoticHaze/research-compute-public-/.github/workflows/mmibkr-paper-account-hygiene-coordinator-r1.yml@refs/heads/main',
};
const PAPER_ACCOUNT_HYGIENE_COORDINATOR_PRIVATE_SOURCE =
  '2e95486996f62bf2aafd22a2496fa1eff76e0b8c';
const PAPER_ACCOUNT_HYGIENE_COORDINATOR_OWNERSHIP_SOURCE =
  '35e6b44e5c2618f780a84c1c204fe14c76bdf0e5';
const PAPER_ACCOUNT_HYGIENE_COORDINATOR_RUNTIME_SOURCE =
  '07824b4ed9354a8519d4ce595735f7c1a610fdc2';
const PAPER_ACCOUNT_HYGIENE_COORDINATOR_EXPIRES_AT =
  Date.parse('2026-09-25T18:00:00Z');

const PRIVATE_PR_EXACT_VALIDATION_IDENTITY = {
  repository: 'XoticHaze/research-compute-public-',
  ref: 'refs/heads/main',
  workflow_ref:
    'XoticHaze/research-compute-public-/.github/workflows/mmibkr-private-pr-exact-validation-r1.yml@refs/heads/main',
};
const PRIVATE_PR_EXACT_VALIDATION_SOURCE =
  'aac81518231e776c28c646d974473c631d6e3a05';
const PRIVATE_PR_EXACT_VALIDATION_EXPIRES_AT =
  Date.parse('2026-09-23T12:00:00Z');

const PRIVATE_PR666_EXACT_VALIDATION_IDENTITY = {
  repository: 'XoticHaze/research-compute-public-',
  ref: 'refs/heads/main',
  workflow_ref:
    'XoticHaze/research-compute-public-/.github/workflows/mmibkr-private-pr666-ownership-final-validation-r1.yml@refs/heads/main',
};
const PRIVATE_PR666_EXACT_VALIDATION_SOURCE =
  'a303718aade958c98bc12d5e812de870eb6f229d';
const PRIVATE_PR666_EXACT_VALIDATION_EXPIRES_AT =
  Date.parse('2026-09-23T12:00:00Z');

const PRIVATE_PR670_EXACT_VALIDATION_IDENTITY = {
  repository: 'XoticHaze/research-compute-public-',
  ref: 'refs/heads/main',
  workflow_ref:
    'XoticHaze/research-compute-public-/.github/workflows/mmibkr-private-pr670-forward-lifecycle-validation-r1.yml@refs/heads/main',
};
const PRIVATE_PR670_EXACT_VALIDATION_SOURCE =
  '111beb2ddf88145477b6c568c41ff81fad80fa30';
const PRIVATE_PR670_EXACT_VALIDATION_EXPIRES_AT =
  Date.parse('2026-09-23T12:00:00Z');

const PRIVATE_PR709_BOUNDARY_EXPIRY_VALIDATION_IDENTITY = {
  repository: 'XoticHaze/research-compute-public-',
  ref: 'refs/heads/main',
  workflow_ref:
    'XoticHaze/research-compute-public-/.github/workflows/mmibkr-private-pr709-boundary-expiry-validation-r1.yml@refs/heads/main',
};
const PRIVATE_PR709_BOUNDARY_EXPIRY_VALIDATION_SOURCE =
  'e180c8b14df8411f099b694475dc0edffb50340f';
const PRIVATE_PR709_BOUNDARY_EXPIRY_VALIDATION_EXPIRES_AT =
  Date.parse('2026-09-23T18:00:00Z');

const PRIVATE_PR711_ACCOUNT_HYGIENE_VALIDATION_IDENTITY = {
  repository: 'XoticHaze/research-compute-public-',
  ref: 'refs/heads/main',
  workflow_ref:
    'XoticHaze/research-compute-public-/.github/workflows/mmibkr-private-pr711-account-hygiene-validation-r1.yml@refs/heads/main',
};
const PRIVATE_PR711_ACCOUNT_HYGIENE_VALIDATION_SOURCE =
  '2e95486996f62bf2aafd22a2496fa1eff76e0b8c';
const PRIVATE_PR711_ACCOUNT_HYGIENE_VALIDATION_EXPIRES_AT =
  Date.parse('2026-09-23T22:00:00Z');

const PRIVATE_PR671_EXACT_VALIDATION_IDENTITY = {
  repository: 'XoticHaze/research-compute-public-',
  ref: 'refs/heads/main',
  workflow_ref:
    'XoticHaze/research-compute-public-/.github/workflows/mmibkr-private-pr671-forward-evidence-validation-r1.yml@refs/heads/main',
};
const PRIVATE_PR671_EXACT_VALIDATION_SOURCE =
  '70aec26cd98b2c2273c1b762694d55f2698baa7d';
const PRIVATE_PR671_EXACT_VALIDATION_EXPIRES_AT =
  Date.parse('2026-09-23T12:00:00Z');

const PRIVATE_PR733_EXACT_VALIDATION_IDENTITY = {
  repository: 'XoticHaze/research-compute-public-',
  ref: 'refs/heads/main',
  workflow_ref:
    'XoticHaze/research-compute-public-/.github/workflows/mmibkr-private-pr733-forward-fine-source-validation-r1.yml@refs/heads/main',
};
const PRIVATE_PR733_EXACT_VALIDATION_SOURCE =
  '71975cd98aae4a5b1230893802142c63e74e78cd';
const PRIVATE_PR733_EXACT_VALIDATION_EXPIRES_AT =
  Date.parse('2026-09-25T12:00:00Z');

const PRIVATE_PROMOTION_REVIEW_EXACT_VALIDATION_IDENTITY = {
  repository: 'XoticHaze/research-compute-public-',
  ref: 'refs/heads/main',
  workflow_ref:
    'XoticHaze/research-compute-public-/.github/workflows/mmibkr-private-promotion-review-validation-r1.yml@refs/heads/main',
};

const PRIVATE_TEST_PROBE_IDENTITY = {
  repository: 'XoticHaze/research-compute-public-',
  ref: 'refs/heads/main',
  workflow_ref:
    'XoticHaze/research-compute-public-/.github/workflows/mmibkr-private-test-probe-r1.yml@refs/heads/main',
};
const PRIVATE_UI_BUILD_PROBE_IDENTITY = {
  repository: 'XoticHaze/research-compute-public-',
  ref: 'refs/heads/main',
  workflow_ref:
    'XoticHaze/research-compute-public-/.github/workflows/mmibkr-private-ui-build-probe-r1.yml@refs/heads/main',
};
const HFDL_E1_CANONICAL_IDENTITY = {
  repository: 'XoticHaze/research-compute-public-',
  ref: 'refs/heads/hfdl-e1-authority-v1',
  workflow_ref:
    'XoticHaze/research-compute-public-/.github/workflows/hfdl-equity-history-e1-r1.yml@refs/heads/hfdl-e1-authority-v1',
};
const REGISTRY_BACKTEST_GENERIC_SELECTED_SURFACE_IDENTITY = {
  repository: 'XoticHaze/research-compute-public-',
  ref: 'refs/heads/main',
  workflow_ref:
    'XoticHaze/research-compute-public-/.github/workflows/mmibkr-canonical-research-session-bau-r1.yml@refs/heads/main',
};
const PRIVATE_PROMOTION_REVIEW_EXACT_VALIDATION_SOURCE =
  'd7b468ea22740df65c4b350dc15b74b0c377280f';
const PRIVATE_PROMOTION_REVIEW_EXACT_VALIDATION_EXPIRES_AT =
  Date.parse('2026-09-23T12:00:00Z');

const OPERATOR_CONSOLE_PROMOTION_BOOTSTRAP_SOURCE =
  '5e56997fe31987fb1ac471ebecb03795b6614887';
const OPERATOR_CONSOLE_PROMOTION_BOOTSTRAP_EXPIRES_AT =
  Date.parse('2026-09-23T12:00:00Z');

const SELECTED_RUNTIME_OWNERSHIP_BOOTSTRAP_SOURCE =
  '35e6b44e5c2618f780a84c1c204fe14c76bdf0e5';
const SELECTED_RUNTIME_OWNERSHIP_BOOTSTRAP_EXPIRES_AT =
  Date.parse('2026-09-23T12:00:00Z');

const UI_BUILD_PRIVATE_ARCHIVE_SOURCE =
  'ca0adfa9f07d85b500594bbd334bb002e20b1eb6';
const UI_BUILD_PRIVATE_ARCHIVE_EXPIRES_AT =
  Date.parse('2026-09-23T12:00:00Z');

const PRIVATE_REPOSITORY = 'XoticHaze/mm-IBKR';
const PRIVATE_ACCEPTANCE_REF = 'refs/heads/assistant/cloud-signal-history-split-20260918';
const PRIVATE_MAIN_REF = 'refs/heads/main';
const PRIVATE_WORKFLOW_PATH =
  'XoticHaze/mm-IBKR/.github/workflows/mmibkr-cloud-source-producer-r1.yml@';

const B1_REF = 'refs/heads/ibkr-b1-authority-v1';
const B1_WORKFLOW_REF =
  'XoticHaze/research-compute-public-/.github/workflows/ibkr-cloudflare-readonly-b1-r1.yml@refs/heads/ibkr-b1-authority-v1';

const REQUEST_SCHEMA = 'mmibkr-cloud-source-request-v1';
const RESPONSE_SCHEMA = 'mmibkr-cloud-source-x25519-v1';
const HARNESS = 'mmibkr_cloud_source_exchange_v1';

const REQUEST_TTL_MS = 12 * 60 * 60 * 1000;
const MAX_CHUNKS = 2048;
const MAX_CHUNK_CHARS = 100000;
const MAX_MANIFEST_BYTES = 131072;
const STORAGE_DELETE_BATCH_LIMIT = 128;
const ALLOWED_PUBLIC_EVENTS = new Set(['push', 'workflow_dispatch']);
const ALLOWED_PRIVATE_EVENTS = new Set(['push', 'workflow_dispatch', 'schedule']);

const SOURCE_VAULT_PUBLIC_KEY_SCHEMA = 'mmibkr-source-vault-public-key-v1';
const SOURCE_VAULT_UNWRAP_SCHEMA = 'mmibkr-source-vault-unwrap-v2';
const PRIVATE_WEB_CAPSULE_SCHEMA = 'commandcenter.private_web_ciphertext_capsule.v1';
const PRIVATE_WEB_KEY_RELEASE_SCHEMA = 'commandcenter.private_web_key_release.v1';
const SOURCE_VAULT_RSA_PRIVATE_KEY = 'vault:rsa-oaep:private-jwk';
const SOURCE_VAULT_RSA_PUBLIC_KEY = 'vault:rsa-oaep:public-jwk';
const SOURCE_VAULT_RSA_KEY_ID = 'vault:rsa-oaep:key-id';
const FLEET_PRIVATE_SOURCE_STREAM_SCHEMA = 'mmibkr-fleet-private-source-stream-v1';
const FLEET_PRIVATE_SOURCE_ATTEST_SCHEMA = 'mmibkr-fleet-private-source-attest-v1';
const SOURCE_VAULT_DYNAMIC_APPROVAL_SCHEMA = 'mmibkr-source-vault-dynamic-approval-v1';
const PRIVATE_SOURCE_STREAM_GRANT_TTL_MS = 60 * 60 * 1000;
const APPROVED_PRIVATE_SOURCE_STREAMS = new Set([
  'ca1d97ebfd95a4e23e7be520a4d8a44d49d44251',
  'ec1831181ae49ef75679e103737ac04a9bc8a445',
  'cb28771e5fd3aa610d8fcf2ef683596a1cfabd51',
  '06ee6b93f1155a242b846b967fc73df05afcebd9',
  '61f0842b2de8709509453cb390310d246ea39ad3',
  '1ecb1de8dda1c8797b6fa1af6dba6f6e1765438e',
  '5aeb0370a18c4c941852c7454706ba9ffa28da68',
  'd81df85788ebb6be6d4d69b9b9a537be96f16507',
  '8a82107be253c3facd3b090cf752bc51b3a8ef8d',
  '5c261f6252dd332806908d9f9a8ba0ac839f1b63',
]);

function matchesIdentity(identity, expected) {
  return Boolean(
    identity
    && identity.repository === expected.repository
    && identity.ref === expected.ref
    && identity.workflow_ref === expected.workflow_ref
  );
}

function isPrivateSourceStreamApproved(sourceSha, identity = null) {
  const exactSha = /^[0-9a-f]{40}$/.test(String(sourceSha || ''));
  const paperAccountHygieneCoordinator = matchesIdentity(
    identity,
    PAPER_ACCOUNT_HYGIENE_COORDINATOR_IDENTITY,
  );
  if (paperAccountHygieneCoordinator) {
    return (
      sourceSha === PAPER_ACCOUNT_HYGIENE_COORDINATOR_PRIVATE_SOURCE
      && Date.now() <= PAPER_ACCOUNT_HYGIENE_COORDINATOR_EXPIRES_AT
    );
  }
  const sourceVaultBootstrapExactShaApproved = (
    exactSha
    && matchesIdentity(identity, SOURCE_VAULT_BOOTSTRAP_IDENTITY)
  );
  if (sourceVaultBootstrapExactShaApproved) return true;
  if (APPROVED_PRIVATE_SOURCE_STREAMS.has(sourceSha)) return true;
  const uiBuildApproved = (
    sourceSha === UI_BUILD_PRIVATE_ARCHIVE_SOURCE
    && Date.now() <= UI_BUILD_PRIVATE_ARCHIVE_EXPIRES_AT
    && matchesIdentity(identity, UI_BUILD_VALIDATION_IDENTITY)
  );
  const privatePrValidationApproved = (
    sourceSha === PRIVATE_PR_EXACT_VALIDATION_SOURCE
    && Date.now() <= PRIVATE_PR_EXACT_VALIDATION_EXPIRES_AT
    && matchesIdentity(identity, PRIVATE_PR_EXACT_VALIDATION_IDENTITY)
  );
  const privatePr666ValidationApproved = (
    sourceSha === PRIVATE_PR666_EXACT_VALIDATION_SOURCE
    && Date.now() <= PRIVATE_PR666_EXACT_VALIDATION_EXPIRES_AT
    && matchesIdentity(identity, PRIVATE_PR666_EXACT_VALIDATION_IDENTITY)
  );
  const privatePr670ValidationApproved = (
    sourceSha === PRIVATE_PR670_EXACT_VALIDATION_SOURCE
    && Date.now() <= PRIVATE_PR670_EXACT_VALIDATION_EXPIRES_AT
    && matchesIdentity(identity, PRIVATE_PR670_EXACT_VALIDATION_IDENTITY)
  );
  const privatePr709BoundaryExpiryValidationApproved = (
    sourceSha === PRIVATE_PR709_BOUNDARY_EXPIRY_VALIDATION_SOURCE
    && Date.now() <= PRIVATE_PR709_BOUNDARY_EXPIRY_VALIDATION_EXPIRES_AT
    && matchesIdentity(identity, PRIVATE_PR709_BOUNDARY_EXPIRY_VALIDATION_IDENTITY)
  );
  const privatePr711AccountHygieneValidationApproved = (
    sourceSha === PRIVATE_PR711_ACCOUNT_HYGIENE_VALIDATION_SOURCE
    && Date.now() <= PRIVATE_PR711_ACCOUNT_HYGIENE_VALIDATION_EXPIRES_AT
    && matchesIdentity(identity, PRIVATE_PR711_ACCOUNT_HYGIENE_VALIDATION_IDENTITY)
  );
  const privatePr671ValidationApproved = (
    sourceSha === PRIVATE_PR671_EXACT_VALIDATION_SOURCE
    && Date.now() <= PRIVATE_PR671_EXACT_VALIDATION_EXPIRES_AT
    && matchesIdentity(identity, PRIVATE_PR671_EXACT_VALIDATION_IDENTITY)
  );
  const privatePr733ValidationApproved = (
    sourceSha === PRIVATE_PR733_EXACT_VALIDATION_SOURCE
    && Date.now() <= PRIVATE_PR733_EXACT_VALIDATION_EXPIRES_AT
    && matchesIdentity(identity, PRIVATE_PR733_EXACT_VALIDATION_IDENTITY)
  );
  const privatePromotionReviewValidationApproved = (
    sourceSha === PRIVATE_PROMOTION_REVIEW_EXACT_VALIDATION_SOURCE
    && Date.now() <= PRIVATE_PROMOTION_REVIEW_EXACT_VALIDATION_EXPIRES_AT
    && matchesIdentity(identity, PRIVATE_PROMOTION_REVIEW_EXACT_VALIDATION_IDENTITY)
  );
  const operatorConsolePromotionBootstrapApproved = (
    sourceSha === OPERATOR_CONSOLE_PROMOTION_BOOTSTRAP_SOURCE
    && Date.now() <= OPERATOR_CONSOLE_PROMOTION_BOOTSTRAP_EXPIRES_AT
    && matchesIdentity(identity, SOURCE_VAULT_BOOTSTRAP_IDENTITY)
  );
  const selectedRuntimeOwnershipBootstrapApproved = (
    sourceSha === SELECTED_RUNTIME_OWNERSHIP_BOOTSTRAP_SOURCE
    && Date.now() <= SELECTED_RUNTIME_OWNERSHIP_BOOTSTRAP_EXPIRES_AT
    && matchesIdentity(identity, SOURCE_VAULT_BOOTSTRAP_IDENTITY)
  );
  return (
    uiBuildApproved
    || privatePrValidationApproved
    || privatePr666ValidationApproved
    || privatePr670ValidationApproved
    || privatePr709BoundaryExpiryValidationApproved
    || privatePr711AccountHygieneValidationApproved
    || privatePr671ValidationApproved
    || privatePr733ValidationApproved
    || privatePromotionReviewValidationApproved
    || operatorConsolePromotionBootstrapApproved
    || selectedRuntimeOwnershipBootstrapApproved
  );
}

/*
 * Exact source snapshots are approved in code only after their encrypted
 * public snapshot + manifest are created and reviewed. Runtime consumers may
 * unwrap a snapshot master key only when BOTH source SHA and manifest digest
 * match an entry here. No public runtime can add approvals dynamically.
 */
const APPROVED_SOURCE_SNAPSHOTS = Object.freeze({
  '1eadfe97304bb78a7e0fabf571e73dfcf0060909': Object.freeze({
    source_ref: '1eadfe97304bb78a7e0fabf571e73dfcf0060909',
    manifest_sha256: 'b908a6bdd827c3111d4bb66e23449037d31bbfa1b36f22d868357b15abd99c9b',
    archive_sha256: '72a6b205fa7d601162d8e9c79bb888fcc8f475c74f0b4b67229189b5fae58597',
    archive_bytes: 66322824,
  }),
  '5e56997fe31987fb1ac471ebecb03795b6614887': Object.freeze({
    source_ref: '5e56997fe31987fb1ac471ebecb03795b6614887',
    manifest_sha256: '90f7003b95d526cdbfd0d706314cf45aaa3e727353093684c66e8749342526a0',
    archive_sha256: '1061e11f3105e51ff193a1119b3260e34a4f6b5a388a27adcf806631ba0a6a2e',
    archive_bytes: 66336837,
  }),
  '35e6b44e5c2618f780a84c1c204fe14c76bdf0e5': Object.freeze({
    source_ref: '35e6b44e5c2618f780a84c1c204fe14c76bdf0e5',
    manifest_sha256: 'e1272fad34ee46b211437251b0d9b218f8da95f181a11116282d29730213fb88',
    archive_sha256: '59f7a59837354db488817d2d0a0981e939e5182ee8c1d6d300befd4775016917',
    archive_bytes: 66337662,
  }),
});

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'content-security-policy': "default-src 'none'",
      'x-content-type-options': 'nosniff',
    },
  });
}

function b64urlToBytes(value) {
  const padded = value.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(value.length / 4) * 4, '=');
  const raw = atob(padded);
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

function b64ToBytes(value) {
  const raw = atob(value);
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

function bytesToB64(bytes) {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let raw = '';
  for (let i = 0; i < view.length; i += 0x8000) {
    raw += String.fromCharCode(...view.subarray(i, i + 0x8000));
  }
  return btoa(raw);
}

async function sha256Hex(bytes) {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return [...digest].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function validRunId(value) {
  const runId = String(value || '');
  if (!/^\d{4,24}$/.test(runId)) throw new Error('run_id_rejected');
  return runId;
}

function validSourceRef(value) {
  const ref = String(value || '').trim();
  if (
    ref === 'main'
    || ref === 'assistant/cloud-signal-history-split-20260918'
    || /^[0-9a-f]{40}$/.test(ref)
  ) return ref;
  throw new Error('source_ref_rejected');
}

async function verifyJwt(jwt, callerRunId) {
  const parts = String(jwt || '').split('.');
  if (parts.length !== 3) throw new Error('oidc_invalid');

  let header;
  let claims;
  try {
    header = JSON.parse(new TextDecoder().decode(b64urlToBytes(parts[0])));
    claims = JSON.parse(new TextDecoder().decode(b64urlToBytes(parts[1])));
  } catch {
    throw new Error('oidc_invalid');
  }
  if (header.alg !== 'RS256' || typeof header.kid !== 'string' || !header.kid) {
    throw new Error('oidc_header_rejected');
  }

  const jwksResponse = await fetch(GITHUB_JWKS, {
    headers: { accept: 'application/json' },
    cf: { cacheTtl: 300, cacheEverything: true },
  });
  if (!jwksResponse.ok) throw new Error('oidc_jwks_unavailable');
  const jwks = await jwksResponse.json();
  const jwk = Array.isArray(jwks.keys)
    ? jwks.keys.find((k) => k.kid === header.kid && k.kty === 'RSA')
    : null;
  if (!jwk) throw new Error('oidc_key_unknown');

  const key = await crypto.subtle.importKey(
    'jwk',
    { ...jwk },
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['verify'],
  );
  const signingInput = new TextEncoder().encode(`${parts[0]}.${parts[1]}`);
  const signature = b64urlToBytes(parts[2]);
  const ok = await crypto.subtle.verify(
    'RSASSA-PKCS1-v1_5',
    key,
    signature,
    signingInput,
  );
  if (!ok) throw new Error('oidc_signature_rejected');

  const now = Math.floor(Date.now() / 1000);
  const skew = 30;
  const exp = Number(claims.exp);
  const iat = Number(claims.iat);
  const nbf = claims.nbf === undefined ? iat : Number(claims.nbf);
  if (!Number.isFinite(exp) || !Number.isFinite(iat) || !Number.isFinite(nbf)) {
    throw new Error('oidc_time_invalid');
  }
  if (exp < now - skew || nbf > now + skew || iat > now + skew || exp - iat > 600) {
    throw new Error('oidc_time_rejected');
  }
  const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (claims.iss !== GITHUB_ISSUER || !aud.includes(EXPECTED_AUDIENCE)) {
    throw new Error('oidc_issuer_audience_rejected');
  }
  if (claims.runner_environment !== 'github-hosted') throw new Error('oidc_runner_rejected');
  if (String(claims.run_id || '') !== String(callerRunId)) throw new Error('oidc_run_rejected');
  return claims;
}

export async function verifySourceExchangeOidc(jwt, callerRunId, role, pathname = '') {
  const claims = await verifyJwt(jwt, callerRunId);
  if (role === 'consumer') {
    const matchedRuntime = ALLOWED_RUNTIME_IDENTITIES.some(
      (identity) => matchesIdentity(claims, identity),
    );
    const matchedUiBuild = matchesIdentity(claims, UI_BUILD_VALIDATION_IDENTITY);
    const matchedLiveBotSourceUnwrap = matchesIdentity(claims, LIVE_BOT_SOURCE_UNWRAP_IDENTITY);
    const matchedBootstrap = matchesIdentity(claims, SOURCE_VAULT_BOOTSTRAP_IDENTITY);
    const matchedPiOpaquePublisher = matchesIdentity(claims, PI_GHCR_OPAQUE_PUBLISH_IDENTITY);
    const matchedOperatorDeploy = matchesIdentity(claims, OPERATOR_CONSOLE_DEPLOY_IDENTITY);
    const matchedPrivateWebSourceCapsule = matchesIdentity(claims, PRIVATE_WEB_SOURCE_CAPSULE_IDENTITY);
    const matchedCloudCanaryDeploy = matchesIdentity(claims, CLOUD_CANARY_DEPLOY_IDENTITY);
    const matchedMissedTradeAudit = matchesIdentity(claims, MISSED_TRADE_AUDIT_IDENTITY);
    const matchedPaperAccountHygieneCoordinator = matchesIdentity(
      claims,
      PAPER_ACCOUNT_HYGIENE_COORDINATOR_IDENTITY,
    );
    const matchedPrivatePrValidation = matchesIdentity(claims, PRIVATE_PR_EXACT_VALIDATION_IDENTITY);
    const matchedPrivatePr666Validation = matchesIdentity(claims, PRIVATE_PR666_EXACT_VALIDATION_IDENTITY);
    const matchedPrivatePr670Validation = matchesIdentity(claims, PRIVATE_PR670_EXACT_VALIDATION_IDENTITY);
    const matchedPrivatePr709BoundaryExpiryValidation = matchesIdentity(claims, PRIVATE_PR709_BOUNDARY_EXPIRY_VALIDATION_IDENTITY);
    const matchedPrivatePr711AccountHygieneValidation = matchesIdentity(claims, PRIVATE_PR711_ACCOUNT_HYGIENE_VALIDATION_IDENTITY);
    const matchedPrivatePr671Validation = matchesIdentity(claims, PRIVATE_PR671_EXACT_VALIDATION_IDENTITY);
    const matchedPrivatePr733Validation = matchesIdentity(claims, PRIVATE_PR733_EXACT_VALIDATION_IDENTITY);
    const matchedPrivatePromotionReviewValidation = matchesIdentity(claims, PRIVATE_PROMOTION_REVIEW_EXACT_VALIDATION_IDENTITY);
    const matchedPrivateTestProbe = matchesIdentity(claims, PRIVATE_TEST_PROBE_IDENTITY);
    const matchedPrivateUiBuildProbe = matchesIdentity(claims, PRIVATE_UI_BUILD_PROBE_IDENTITY);
    const matchedHfdlE1Canonical = matchesIdentity(claims, HFDL_E1_CANONICAL_IDENTITY);
    const matchedRegistryBacktestGenericSelectedSurface = matchesIdentity(
      claims,
      REGISTRY_BACKTEST_GENERIC_SELECTED_SURFACE_IDENTITY,
    );
    const privateTestProbeUnwrapPathAllowed = pathname === '/v1/source-vault/unwrap';
    const privateUiBuildProbeUnwrapPathAllowed = pathname === '/v1/source-vault/unwrap';
    const paperAccountHygieneCoordinatorPathAllowed = (
      pathname === '/v1/source-vault/unwrap'
      || /^\/v1\/source-vault\/private-archive\/[0-9a-f]{40}$/.test(pathname)
      || pathname === '/v1/source-vault/private-archive/attest'
      || pathname === '/v1/source-exchange/relay/request'
      || /^\/v1\/source-exchange\/relay\/response\/\d+\/chunk\/\d+$/.test(pathname)
      || /^\/v1\/source-exchange\/relay\/response\/\d+\/manifest$/.test(pathname)
    );
    const privateArchivePathAllowed = (
      /^\/v1\/source-vault\/private-archive\/[0-9a-f]{40}$/.test(pathname)
      || pathname === '/v1/source-vault/private-archive/attest'
    );
    const piOpaquePublisherPathAllowed = (
      claims.event_name === 'push'
      && (pathname === '/v1/source-vault/pi-image-candidate'
          || privateArchivePathAllowed)
    );
    const operatorDeployPathAllowed = pathname === '/v1/source-vault/unwrap';
    const privateWebKeyReleasePathAllowed = (
      pathname === '/v1/source-vault/private-web/unwrap'
      && claims.event_name === 'push'
    );
    const cloudCanaryUnwrapPathAllowed = (
      pathname === '/v1/source-vault/unwrap'
      && claims.event_name === 'push'
    );
    // The existing live owner only needs exact-source unwrap. Never grant it
    // private-archive publishing, relay, or source exchange write authority.
    // Keep its event restricted to the original operator workflow_dispatch.
    const liveBotSourceUnwrapPathAllowed = (
      pathname === '/v1/source-vault/unwrap'
      && claims.event_name === 'workflow_dispatch'
    );
    if (
      !(
        matchedRuntime
        || (matchedUiBuild && privateArchivePathAllowed)
        || (matchedBootstrap && privateArchivePathAllowed)
        || (matchedPiOpaquePublisher && piOpaquePublisherPathAllowed)
        || (matchedOperatorDeploy && (operatorDeployPathAllowed || privateWebKeyReleasePathAllowed))
        || (matchedPrivateWebSourceCapsule && claims.event_name === 'push'
            && pathname === '/v1/source-vault/private-web/capsule')
        || (matchedCloudCanaryDeploy && cloudCanaryUnwrapPathAllowed)
        || (matchedLiveBotSourceUnwrap && liveBotSourceUnwrapPathAllowed)
        || (matchedMissedTradeAudit && operatorDeployPathAllowed)
        || (
          matchedPaperAccountHygieneCoordinator
          && paperAccountHygieneCoordinatorPathAllowed
          && Date.now() <= PAPER_ACCOUNT_HYGIENE_COORDINATOR_EXPIRES_AT
        )
        || (matchedPrivatePrValidation && privateArchivePathAllowed)
        || (matchedPrivatePr666Validation && privateArchivePathAllowed)
        || (matchedPrivatePr670Validation && privateArchivePathAllowed)
        || (matchedPrivatePr709BoundaryExpiryValidation && privateArchivePathAllowed)
        || (matchedPrivatePr711AccountHygieneValidation && privateArchivePathAllowed)
        || (matchedPrivatePr671Validation && privateArchivePathAllowed)
        || (matchedPrivatePr733Validation && privateArchivePathAllowed)
        || (matchedPrivatePromotionReviewValidation && privateArchivePathAllowed)
        || (matchedPrivateTestProbe && privateTestProbeUnwrapPathAllowed)
        || (matchedPrivateUiBuildProbe && privateUiBuildProbeUnwrapPathAllowed)
        || (matchedHfdlE1Canonical && privateTestProbeUnwrapPathAllowed)
        || (
          matchedRegistryBacktestGenericSelectedSurface
          && privateTestProbeUnwrapPathAllowed
        )
      )
      || claims.repository_visibility !== 'public'
      || !ALLOWED_PUBLIC_EVENTS.has(claims.event_name)
    ) throw new Error('oidc_consumer_identity_rejected');
  } else if (role === 'producer') {
    const ref = String(claims.ref || '');
    const workflowRef = String(claims.workflow_ref || '');
    const refAllowed = ref === PRIVATE_ACCEPTANCE_REF || ref === PRIVATE_MAIN_REF;
    const workflowAllowed =
      workflowRef === PRIVATE_WORKFLOW_PATH + PRIVATE_ACCEPTANCE_REF
      || workflowRef === PRIVATE_WORKFLOW_PATH + PRIVATE_MAIN_REF;
    if (
      claims.repository !== PRIVATE_REPOSITORY
      || claims.repository_visibility !== 'private'
      || !refAllowed
      || !workflowAllowed
      || !ALLOWED_PRIVATE_EVENTS.has(claims.event_name)
    ) throw new Error('oidc_producer_identity_rejected');
  } else if (role === 'b1_consumer') {
    if (
      claims.repository !== 'XoticHaze/research-compute-public-'
      || claims.repository_visibility !== 'public'
      || claims.ref !== B1_REF
      || claims.workflow_ref !== B1_WORKFLOW_REF
      || !ALLOWED_PUBLIC_EVENTS.has(claims.event_name)
    ) throw new Error('oidc_b1_identity_rejected');
  } else {
    throw new Error('source_exchange_role_rejected');
  }
  return {
    repository: claims.repository,
    repository_visibility: claims.repository_visibility,
    ref: claims.ref,
    workflow_ref: claims.workflow_ref,
    workflow_sha: claims.workflow_sha,
    event_name: claims.event_name,
    run_id: String(claims.run_id),
    run_attempt: String(claims.run_attempt || ''),
  };
}

function roleForRequest(method, pathname) {
  if (
    (method === 'POST' && pathname === '/v1/source-vault/pi-image-candidate')
    || (method === 'POST' && pathname === '/v1/source-vault/unwrap')
    || (method === 'POST' && pathname === '/v1/source-vault/private-web/unwrap')
    || (method === 'POST' && pathname === '/v1/source-vault/private-web/capsule')
    || (method === 'GET' && /^\/v1\/source-vault\/private-archive\/[0-9a-f]{40}$/.test(pathname))
    || (method === 'POST' && pathname === '/v1/source-vault/private-archive/attest')
    ||
    (method === 'POST' && pathname === '/v1/source-exchange/request')
    || (method === 'GET' && /^\/v1\/source-exchange\/response\/\d+$/.test(pathname))
    || (method === 'GET' && /^\/v1\/source-exchange\/response\/\d+\/chunk\/\d+$/.test(pathname))
    || (method === 'POST' && /^\/v1\/source-exchange\/cleanup\/\d+$/.test(pathname))
    || (method === 'POST' && pathname === '/v1/source-exchange/relay/request')
    || (method === 'PUT' && /^\/v1\/source-exchange\/relay\/response\/\d+\/chunk\/\d+$/.test(pathname))
    || (method === 'POST' && /^\/v1\/source-exchange\/relay\/response\/\d+\/manifest$/.test(pathname))
  ) return 'consumer';

  if (
    (method === 'GET' && pathname === '/v1/source-exchange/pending')
    || (method === 'GET' && /^\/v1\/source-exchange\/request\/\d+$/.test(pathname))
    || (method === 'PUT' && /^\/v1\/source-exchange\/response\/\d+\/chunk\/\d+$/.test(pathname))
    || (method === 'POST' && /^\/v1\/source-exchange\/response\/\d+\/manifest$/.test(pathname))
  ) return 'producer';

  if (
    (method === 'GET' && /^\/v1\/source-exchange\/b1\/response\/\d+$/.test(pathname))
    || (method === 'GET' && /^\/v1\/source-exchange\/b1\/response\/\d+\/chunk\/\d+$/.test(pathname))
    || (method === 'POST' && /^\/v1\/source-exchange\/b1\/cleanup\/\d+$/.test(pathname))
  ) return 'b1_consumer';
  return null;
}

export async function handleSourceExchange(request, env) {
  if (!env.SOURCE_EXCHANGE) return json({ error: 'source_exchange_not_configured' }, 503);
  const url = new URL(request.url);

  const id = env.SOURCE_EXCHANGE.idFromName('global');
  const stub = env.SOURCE_EXCHANGE.get(id);

  // The vault public key contains no secret and is intentionally readable
  // without GitHub OIDC. The private key never leaves the Durable Object.
  if (request.method === 'GET' && url.pathname === '/v1/source-vault/public-key') {
    const headers = new Headers();
    headers.set('x-mmibkr-source-role', 'vault_public');
    return stub.fetch(new Request(
      'https://source-exchange.internal/v1/source-vault/public-key',
      { method: 'GET', headers },
    ));
  }

  const role = roleForRequest(request.method, url.pathname);
  if (!role) return json({ error: 'not_found' }, 404);

  const auth = request.headers.get('authorization') || '';
  const callerRunId = request.headers.get('x-mmibkr-caller-run-id') || '';
  if (!auth.startsWith('Bearer ') || auth.length > 16384) {
    return json({ error: 'unauthorized' }, 401);
  }
  let identity;
  try {
    identity = await verifySourceExchangeOidc(
      auth.slice(7),
      callerRunId,
      role,
      url.pathname,
    );
  } catch {
    return json({ error: 'unauthorized' }, 401);
  }

  const headers = new Headers(request.headers);
  headers.delete('authorization');
  headers.set('x-mmibkr-source-role', role);
  headers.set('x-mmibkr-oidc-repository', identity.repository);
  headers.set('x-mmibkr-oidc-ref', identity.ref);
  headers.set('x-mmibkr-oidc-workflow-ref', identity.workflow_ref);
  headers.set('x-mmibkr-oidc-event', identity.event_name);
  headers.set('x-mmibkr-oidc-run-id', identity.run_id);
  headers.set('x-mmibkr-oidc-run-attempt', identity.run_attempt);

  if (request.method === 'POST' && url.pathname === '/v1/source-vault/private-web/capsule') {
    if (!matchesIdentity(identity, PRIVATE_WEB_SOURCE_CAPSULE_IDENTITY)
        || identity.event_name !== 'push') {
      return json({ error: 'private_web_source_issuer_denied' }, 403);
    }
    // Source pin and owner release permission are held ONLY inside the
    // Cloudflare environment and private OverEmploy source. Never expose
    // those in a public manifest, public Git source or release response.
    try {
      const keyResp = await stub.fetch(new Request(
        'https://source-exchange.internal/v1/source-vault/public-key',
        { method: 'GET', headers: { 'x-mmibkr-source-role': 'vault_public' } },
      ));
      if (!keyResp.ok) return json({ error: 'private_web_key_unavailable' }, 503);
      const capsule = await sealPrivateOverEmploy(env, await keyResp.json());
      return new Response(JSON.stringify(capsule), {
        status: 200, headers: {
          'content-type': 'application/json',
          'cache-control': 'private, no-store',
          'x-content-type-options': 'nosniff',
        },
      });
    } catch (error) {
      // Only a fixed local code crosses the OIDC boundary. No provider body,
      // source SHA/ref, private URL, token or applicant content is emitted.
      return json({ error: 'private_web_source_seal_not_admitted',
        held_reason: privateWebHeldReason(error) }, 403);
    }
  }

  if (request.method === 'POST' && url.pathname === '/v1/source-vault/pi-image-candidate') {
    try {
      const approved = await resolvePiImageCandidate(env);
      return new Response(JSON.stringify({
        ...(approved.role === 'GATEWAY'
          ? { schema: 'mmibkr.pi_ghcr_opaque_candidate.v2',
              role: approved.role, profile: approved.profile,
              source_sha: approved.source_sha, target_registry: approved.target_registry,
              package_id: approved.package_id, parent_image: approved.parent_image,
              controller_git_blob: approved.controller_git_blob,
              controller_sha256: approved.controller_sha256,
              context_sha256: approved.context_sha256, campaign_id: approved.campaign_id }
          : { schema: 'mmibkr.pi_ghcr_opaque_candidate.v1',
              source_sha: approved.source_sha,
              native_brokerless_suites: approved.native_brokerless_suites }),
        publication_only: true,
        broker_authorized: false,
      }), {
        status: 200,
        headers: {
          'content-type': 'application/json',
          'cache-control': 'private, no-store',
          'x-content-type-options': 'nosniff',
        },
      });
    } catch {
      return json({ error: 'private_pi_candidate_unavailable' }, 503);
    }
  }

  const privateArchiveMatch = url.pathname.match(/^\/v1\/source-vault\/private-archive\/([0-9a-f]{40})$/);
  if (request.method === 'GET' && privateArchiveMatch) {
    const sourceSha = privateArchiveMatch[1];
    if (!isPrivateSourceStreamApproved(sourceSha, identity)) {
      if (!matchesIdentity(identity, PI_GHCR_OPAQUE_PUBLISH_IDENTITY)
          || identity.event_name !== 'push') {
        return json({ error: 'private_source_sha_not_approved' }, 403);
      }
      try {
        const approved = await resolvePiImageCandidate(env);
        if (approved.source_sha !== sourceSha) {
          return json({ error: 'private_source_sha_not_approved' }, 403);
        }
      } catch {
        return json({ error: 'private_pi_candidate_unavailable' }, 503);
      }
    }
    const sourceToken = String(env.MMIBKR_PRIVATE_SOURCE_TOKEN || '');
    if (!sourceToken || sourceToken.length > 512 || /[\r\n\0]/.test(sourceToken)) {
      return json({ error: 'private_source_authority_not_configured' }, 503);
    }

    let upstream;
    try {
      upstream = await fetch(
        `https://api.github.com/repos/${PRIVATE_REPOSITORY}/tarball/${sourceSha}`,
        {
          method: 'GET',
          redirect: 'follow',
          headers: {
            Accept: 'application/vnd.github+json',
            Authorization: `Bearer ${sourceToken}`,
            'X-GitHub-Api-Version': '2026-03-10',
            'User-Agent': 'mmibkr-fleet-private-source-stream-v1',
          },
        },
      );
    } catch {
      return json({ error: 'private_source_fetch_unavailable' }, 502);
    }
    if (!upstream.ok || !upstream.body) {
      return json({ error: 'private_source_fetch_failed', status: upstream.status }, 502);
    }

    const expectedArchiveBytes = Number(upstream.headers.get('content-length') || 0);
    if (
      Number.isFinite(expectedArchiveBytes)
      && (expectedArchiveBytes < 0 || expectedArchiveBytes > 150 * 1024 * 1024)
    ) {
      return json({ error: 'private_source_archive_size_rejected' }, 413);
    }
    const streamId = crypto.randomUUID();
    const grant = await stub.fetch(new Request(
      'https://source-exchange.internal/v1/source-vault/private-archive/grant',
      {
        method: 'POST',
        headers: {
          ...Object.fromEntries(headers.entries()),
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          schema: FLEET_PRIVATE_SOURCE_STREAM_SCHEMA,
          source_sha: sourceSha,
          stream_id: streamId,
          expected_archive_bytes: Number.isFinite(expectedArchiveBytes) ? expectedArchiveBytes : 0,
        }),
      },
    ));
    if (!grant.ok) {
      return json({ error: 'private_source_stream_grant_failed' }, 502);
    }

    const responseHeaders = new Headers();
    responseHeaders.set('content-type', 'application/gzip');
    responseHeaders.set('cache-control', 'no-store');
    responseHeaders.set('content-security-policy', "default-src 'none'");
    responseHeaders.set('x-content-type-options', 'nosniff');
    responseHeaders.set('x-mmibkr-source-sha', sourceSha);
    responseHeaders.set('x-mmibkr-source-stream-id', streamId);
    responseHeaders.set('x-mmibkr-source-transport', 'fleet_authority_oidc_private_archive_stream');
    responseHeaders.set('x-mmibkr-private-source-token-exposed', 'false');
    if (Number.isFinite(expectedArchiveBytes) && expectedArchiveBytes > 0) {
      responseHeaders.set('x-mmibkr-source-archive-bytes', String(expectedArchiveBytes));
    }
    return new Response(upstream.body, { status: 200, headers: responseHeaders });
  }

  const internalUrl = 'https://source-exchange.internal' + url.pathname + url.search;
  const init = { method: request.method, headers };
  if (!['GET', 'HEAD'].includes(request.method)) init.body = request.body;
  return stub.fetch(new Request(internalUrl, init));
}

// The same privately admitted candidate must survive both source-grant and
// attestation. Never use a historical allowlist to accept an opaque publisher.
function opaquePiCandidateBinding(candidate) {
  return JSON.stringify([candidate.source_sha, candidate.role || 'BOT',
    candidate.campaign_id || '', candidate.target_registry, candidate.package_id || null,
    candidate.profile || '', candidate.context_sha256 || '']);
}

export class SourceExchange {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
  }

  async _deleteKeys(keys) {
    for (let start = 0; start < keys.length; start += STORAGE_DELETE_BATCH_LIMIT) {
      await this.ctx.storage.delete(keys.slice(start, start + STORAGE_DELETE_BATCH_LIMIT));
    }
  }

  async _deleteRun(runId) {
    const manifest = await this.ctx.storage.get(`resp:${runId}`);
    const chunkCount = Number(manifest?.chunk_count || 0);
    const keys = [`req:${runId}`, `resp:${runId}`];
    for (let i = 0; i < chunkCount; i += 1) keys.push(`chunk:${runId}:${i}`);
    await this._deleteKeys(keys);
  }

  async _cleanupExpired() {
    const requests = await this.ctx.storage.list({ prefix: 'req:', limit: 100 });
    const now = Date.now();
    for (const [key, value] of requests) {
      if (!value || now - Number(value.created_at_ms || 0) <= REQUEST_TTL_MS) continue;
      const runId = key.slice(4);
      await this._deleteRun(runId);
    }
    const grants = await this.ctx.storage.list({ prefix: 'streamgrant:', limit: 100 });
    for (const [key, value] of grants) {
      if (!value || now - Number(value.created_at_ms || 0) <= PRIVATE_SOURCE_STREAM_GRANT_TTL_MS) continue;
      await this.ctx.storage.delete(key);
    }
    // A one-use release marker may only outlive the original OIDC token.
    // Expiry is for bounded storage; exact run identity cannot be replayed.
    const webMarkers = await this.ctx.storage.list({ prefix: 'private-web-key:', limit: 100 });
    for (const [key, value] of webMarkers) {
      if (!value || now - Number(value.created_at_ms || 0) <= 7 * 24 * 3600 * 1000) continue;
      await this.ctx.storage.delete(key);
    }
  }

  _internalRole(request) {
    const role = request.headers.get('x-mmibkr-source-role') || '';
    if (!['consumer', 'producer', 'b1_consumer', 'vault_public'].includes(role)) throw new Error('internal_role_rejected');
    return role;
  }

  _producerIdentity(request) {
    return {
      repository: request.headers.get('x-mmibkr-oidc-repository') || '',
      ref: request.headers.get('x-mmibkr-oidc-ref') || '',
      workflow_ref: request.headers.get('x-mmibkr-oidc-workflow-ref') || '',
      event_name: request.headers.get('x-mmibkr-oidc-event') || '',
      run_id: request.headers.get('x-mmibkr-oidc-run-id') || '',
      run_attempt: request.headers.get('x-mmibkr-oidc-run-attempt') || '',
    };
  }

  async _vaultKeypair() {
    let privateJwk = await this.ctx.storage.get(SOURCE_VAULT_RSA_PRIVATE_KEY);
    let publicJwk = await this.ctx.storage.get(SOURCE_VAULT_RSA_PUBLIC_KEY);
    let keyId = await this.ctx.storage.get(SOURCE_VAULT_RSA_KEY_ID);
    if (privateJwk && publicJwk && keyId) {
      return { privateJwk, publicJwk, keyId };
    }

    const pair = await crypto.subtle.generateKey(
      {
        name: 'RSA-OAEP',
        modulusLength: 3072,
        publicExponent: new Uint8Array([1, 0, 1]),
        hash: 'SHA-256',
      },
      true,
      ['encrypt', 'decrypt'],
    );
    privateJwk = await crypto.subtle.exportKey('jwk', pair.privateKey);
    publicJwk = await crypto.subtle.exportKey('jwk', pair.publicKey);
    const publicIdentity = new TextEncoder().encode(
      JSON.stringify({
        kty: publicJwk.kty,
        n: publicJwk.n,
        e: publicJwk.e,
        alg: 'RSA-OAEP-256',
      }),
    );
    keyId = 'sha256:' + await sha256Hex(publicIdentity);
    await this.ctx.storage.put({
      [SOURCE_VAULT_RSA_PRIVATE_KEY]: privateJwk,
      [SOURCE_VAULT_RSA_PUBLIC_KEY]: publicJwk,
      [SOURCE_VAULT_RSA_KEY_ID]: keyId,
    });
    return { privateJwk, publicJwk, keyId };
  }

  async _vaultKeypairSelfTest(privateJwk, publicJwk) {
    const publicKey = await crypto.subtle.importKey(
      'jwk',
      publicJwk,
      { name: 'RSA-OAEP', hash: 'SHA-256' },
      false,
      ['encrypt'],
    );
    const privateKey = await crypto.subtle.importKey(
      'jwk',
      privateJwk,
      { name: 'RSA-OAEP', hash: 'SHA-256' },
      false,
      ['decrypt'],
    );
    const probe = crypto.getRandomValues(new Uint8Array(32));
    const wrapped = await crypto.subtle.encrypt({ name: 'RSA-OAEP' }, publicKey, probe);
    const unwrapped = new Uint8Array(
      await crypto.subtle.decrypt({ name: 'RSA-OAEP' }, privateKey, wrapped),
    );
    if (
      unwrapped.length !== probe.length
      || unwrapped.some((value, index) => value !== probe[index])
    ) {
      throw new Error('vault_keypair_self_test_failed');
    }
    return true;
  }

  async _vaultPublicKeyResponse() {
    const { privateJwk, publicJwk, keyId } = await this._vaultKeypair();
    await this._vaultKeypairSelfTest(privateJwk, publicJwk);
    return {
      schema: SOURCE_VAULT_PUBLIC_KEY_SCHEMA,
      ok: true,
      algorithm: 'RSA-OAEP-256',
      key_id: keyId,
      public_jwk: {
        kty: publicJwk.kty,
        n: publicJwk.n,
        e: publicJwk.e,
        alg: 'RSA-OAEP-256',
        use: 'enc',
        key_ops: ['encrypt'],
        ext: true,
      },
      private_key_exported: false,
      keypair_self_test: true,
      source_approval_is_code_pinned: true,
      snapshot_manifest_approval: 'static_code_pin_or_fleet_attested_first_use_pin',
    };
  }

  async _resolveVaultSnapshotApproval({
    sourceSha,
    manifestSha,
    archiveSha,
    archiveBytes,
  }) {
    const staticApproval = APPROVED_SOURCE_SNAPSHOTS[sourceSha];
    if (staticApproval) {
      if (
        staticApproval.source_ref !== sourceSha
        || staticApproval.manifest_sha256 !== manifestSha
        || staticApproval.archive_sha256 !== archiveSha
        || Number(staticApproval.archive_bytes) !== archiveBytes
      ) {
        throw new Error('vault_source_snapshot_not_approved');
      }
      return {
        ...staticApproval,
        source_sha: sourceSha,
        approval_mode: 'static_code_pin',
      };
    }

    const approvalKey = `vaultapproval:${sourceSha}`;
    const existing = await this.ctx.storage.get(approvalKey);
    if (existing) {
      if (
        existing.source_ref !== sourceSha
        || existing.source_sha !== sourceSha
        || existing.manifest_sha256 !== manifestSha
        || existing.archive_sha256 !== archiveSha
        || Number(existing.archive_bytes) !== archiveBytes
      ) {
        throw new Error('vault_source_snapshot_not_approved');
      }
      return existing;
    }

    const streamAttestation = await this.ctx.storage.get(
      `attest:${sourceSha}:${archiveSha}`,
    );
    const validStreamAttestation = Boolean(
      streamAttestation
      && streamAttestation.schema === 'mmibkr-cloud-source-fleet-stream-attestation-v1'
      && streamAttestation.source_ref === sourceSha
      && streamAttestation.source_sha === sourceSha
      && streamAttestation.plaintext_sha256 === archiveSha
      && Number(streamAttestation.archive_bytes) === archiveBytes
      && streamAttestation.source_transport
        === 'fleet_authority_oidc_private_archive_stream'
    );
    const reusableExactShaBootstrapAttestation = Boolean(
      validStreamAttestation
      && matchesIdentity(
        streamAttestation.producer_identity,
        SOURCE_VAULT_BOOTSTRAP_IDENTITY,
      )
    );
    const legacyApprovedStream = APPROVED_PRIVATE_SOURCE_STREAMS.has(sourceSha);
    if (
      !validStreamAttestation
      || (!legacyApprovedStream && !reusableExactShaBootstrapAttestation)
    ) {
      throw new Error('vault_source_snapshot_not_approved');
    }

    const approval = {
      schema: SOURCE_VAULT_DYNAMIC_APPROVAL_SCHEMA,
      source_ref: sourceSha,
      source_sha: sourceSha,
      manifest_sha256: manifestSha,
      archive_sha256: archiveSha,
      archive_bytes: archiveBytes,
      approval_mode: 'fleet_attested_first_use_pin',
      private_source_attestation_schema: streamAttestation.schema,
      approved_at: new Date().toISOString(),
    };
    await this.ctx.storage.put(approvalKey, approval);
    return approval;
  }

  async _vaultUnwrap(body, request) {
    const fields = new Set([
      'schema',
      'source_sha',
      'manifest_sha256',
      'archive_sha256',
      'archive_bytes',
      'key_id',
      'sealed_key_b64',
    ]);
    if (
      !body
      || Object.keys(body).length !== fields.size
      || Object.keys(body).some((key) => !fields.has(key))
      || body.schema !== SOURCE_VAULT_UNWRAP_SCHEMA
    ) throw new Error('vault_unwrap_field_set_rejected');

    const sourceSha = String(body.source_sha || '').toLowerCase();
    const manifestSha = String(body.manifest_sha256 || '').toLowerCase();
    const archiveSha = String(body.archive_sha256 || '').toLowerCase();
    const archiveBytes = Number(body.archive_bytes || 0);
    if (!/^[0-9a-f]{40}$/.test(sourceSha)) throw new Error('vault_source_sha_rejected');
    if (!/^[0-9a-f]{64}$/.test(manifestSha)) throw new Error('vault_manifest_sha_rejected');
    if (!/^[0-9a-f]{64}$/.test(archiveSha)) throw new Error('vault_archive_sha_rejected');
    if (!Number.isInteger(archiveBytes) || archiveBytes <= 0 || archiveBytes > 150 * 1024 * 1024) {
      throw new Error('vault_archive_bytes_rejected');
    }
    const requestIdentity = this._producerIdentity(request);
    if (
      matchesIdentity(requestIdentity, CLOUD_CANARY_DEPLOY_IDENTITY)
      && sourceSha !== CLOUD_CANARY_DEPLOY_APPROVED_SOURCE
    ) throw new Error('cloud_canary_exact_source_sha_rejected');
    // Canonical research sessions may unwrap only snapshots already accepted by
    // _resolveVaultSnapshotApproval.  That approval is exact-SHA + manifest +
    // archive identity and requires the dedicated Source Vault bootstrap
    // attestation for first use.  Do not add a second date/source pin here:
    // temporary pins expire independently of valid reusable vault attestations.
    if (
      matchesIdentity(requestIdentity, PAPER_ACCOUNT_HYGIENE_COORDINATOR_IDENTITY)
      && ![
        PAPER_ACCOUNT_HYGIENE_COORDINATOR_OWNERSHIP_SOURCE,
        PAPER_ACCOUNT_HYGIENE_COORDINATOR_RUNTIME_SOURCE,
      ].includes(sourceSha)
    ) {
      throw new Error('paper_account_hygiene_source_rejected');
    }
    const approval = await this._resolveVaultSnapshotApproval({
      sourceSha,
      manifestSha,
      archiveSha,
      archiveBytes,
    });

    const { privateJwk, keyId } = await this._vaultKeypair();
    if (String(body.key_id || '') !== keyId) throw new Error('vault_key_id_rejected');

    let sealedKey;
    try {
      sealedKey = b64ToBytes(String(body.sealed_key_b64 || ''));
    } catch {
      throw new Error('vault_sealed_key_rejected');
    }
    if (sealedKey.length < 128 || sealedKey.length > 1024) {
      throw new Error('vault_sealed_key_rejected');
    }

    const privateKey = await crypto.subtle.importKey(
      'jwk',
      privateJwk,
      { name: 'RSA-OAEP', hash: 'SHA-256' },
      false,
      ['decrypt'],
    );
    let masterKey;
    try {
      masterKey = new Uint8Array(await crypto.subtle.decrypt(
        { name: 'RSA-OAEP' },
        privateKey,
        sealedKey,
      ));
    } catch {
      throw new Error('vault_sealed_key_decrypt_rejected');
    }
    if (masterKey.length !== 32) throw new Error('vault_master_key_size_rejected');

    const runtimeIdentity = requestIdentity;
    const attestation = {
      schema: 'mmibkr-cloud-source-vault-attestation-v1',
      source_ref: approval.source_ref,
      source_sha: sourceSha,
      plaintext_sha256: archiveSha,
      archive_bytes: archiveBytes,
      manifest_sha256: manifestSha,
      producer_identity: runtimeIdentity,
      attested_at: new Date().toISOString(),
      source_transport: 'fleet_authority_exact_sha_encrypted_snapshot_vault',
      snapshot_approval_mode: approval.approval_mode,
    };
    await this.ctx.storage.put(`attest:${sourceSha}:${archiveSha}`, attestation);

    return {
      schema: 'mmibkr-source-vault-unwrapped-key-v2',
      ok: true,
      source_sha: sourceSha,
      manifest_sha256: manifestSha,
      archive_sha256: archiveSha,
      archive_bytes: archiveBytes,
      key_id: keyId,
      master_key_b64: bytesToB64(masterKey),
      approved: true,
      reusable_attestation_stored: true,
      private_source_included: false,
      live_execution_authority: false,
    };
  }

  async fetch(request) {
    await this._cleanupExpired();
    const url = new URL(request.url);
    const role = this._internalRole(request);

    if (request.method === 'GET' && url.pathname === '/v1/source-vault/public-key') {
      if (role !== 'vault_public') return json({ error: 'forbidden' }, 403);
      try {
        return json(await this._vaultPublicKeyResponse(), 200);
      } catch {
        return json({ error: 'source_vault_key_unavailable' }, 503);
      }
    }

    if (request.method === 'POST' && url.pathname === '/v1/source-vault/private-archive/grant') {
      if (role !== 'consumer') return json({ error: 'forbidden' }, 403);
      let body;
      try {
        const text = await request.text();
        if (text.length > 4096) return json({ error: 'request_too_large' }, 413);
        body = JSON.parse(text);
      } catch {
        return json({ error: 'invalid_json' }, 400);
      }
      const runId = String(request.headers.get('x-mmibkr-oidc-run-id') || '');
      const sourceSha = String(body?.source_sha || '').toLowerCase();
      const streamId = String(body?.stream_id || '');
      const expectedArchiveBytes = Number(body?.expected_archive_bytes || 0);
      const runtimeIdentity = this._producerIdentity(request);
      // This second gate is enforced inside the Durable Object. It must
      // independently pin the new publisher to the same private candidate.
      let opaqueApprovedExactSource = false;
      let opaqueCandidateBinding = null;
      const isOpaquePublisher = matchesIdentity(runtimeIdentity, PI_GHCR_OPAQUE_PUBLISH_IDENTITY);
      if (
        matchesIdentity(runtimeIdentity, PI_GHCR_OPAQUE_PUBLISH_IDENTITY)
        && runtimeIdentity.event_name === 'push'
      ) {
        try {
          const candidate = await resolvePiImageCandidate(this.env);
          opaqueApprovedExactSource = candidate.source_sha === sourceSha;
          if (opaqueApprovedExactSource) opaqueCandidateBinding = opaquePiCandidateBinding(candidate);
        } catch {
          opaqueApprovedExactSource = false;
        }
      }
      if (
        body?.schema !== FLEET_PRIVATE_SOURCE_STREAM_SCHEMA
        || !/^\d{4,24}$/.test(runId)
        || (isOpaquePublisher ? !opaqueApprovedExactSource : !isPrivateSourceStreamApproved(sourceSha, runtimeIdentity))
        || !/^[0-9a-f-]{36}$/.test(streamId)
        || !Number.isInteger(expectedArchiveBytes)
        || expectedArchiveBytes < 0
        || expectedArchiveBytes > 150 * 1024 * 1024
      ) {
        return json({ error: 'private_source_stream_grant_rejected' }, 400);
      }
      await this.ctx.storage.put(`streamgrant:${runId}`, {
        schema: FLEET_PRIVATE_SOURCE_STREAM_SCHEMA,
        source_sha: sourceSha,
        stream_id: streamId,
        expected_archive_bytes: expectedArchiveBytes,
        runtime_identity: runtimeIdentity,
        ...(opaqueCandidateBinding ? {opaque_candidate_binding: opaqueCandidateBinding} : {}),
        created_at_ms: Date.now(),
      });
      return json({
        ok: true,
        source_sha: sourceSha,
        stream_id: streamId,
        expected_archive_bytes: expectedArchiveBytes,
        private_source_token_exposed: false,
      }, 201);
    }

    if (request.method === 'POST' && url.pathname === '/v1/source-vault/private-archive/attest') {
      if (role !== 'consumer') return json({ error: 'forbidden' }, 403);
      let body;
      try {
        const text = await request.text();
        if (text.length > 4096) return json({ error: 'request_too_large' }, 413);
        body = JSON.parse(text);
      } catch {
        return json({ error: 'invalid_json' }, 400);
      }
      const runId = String(request.headers.get('x-mmibkr-oidc-run-id') || '');
      const sourceSha = String(body?.source_sha || '').toLowerCase();
      const streamId = String(body?.stream_id || '');
      const archiveSha = String(body?.archive_sha256 || '').toLowerCase();
      const archiveBytes = Number(body?.archive_bytes || 0);
      const grant = await this.ctx.storage.get(`streamgrant:${runId}`);
      const currentIdentity = this._producerIdentity(request);
      let opaqueAttestationApproved = false;
      const opaqueGrant = matchesIdentity(grant?.runtime_identity, PI_GHCR_OPAQUE_PUBLISH_IDENTITY);
      if (opaqueGrant
          && matchesIdentity(currentIdentity, PI_GHCR_OPAQUE_PUBLISH_IDENTITY)
          && currentIdentity.event_name === 'push'
          && grant.runtime_identity.event_name === 'push'
          && currentIdentity.run_id === grant.runtime_identity.run_id
          && currentIdentity.run_attempt === grant.runtime_identity.run_attempt
          && grant.opaque_candidate_binding) {
        try {
          const candidate = await resolvePiImageCandidate(this.env);
          opaqueAttestationApproved = candidate.source_sha === sourceSha
            && opaquePiCandidateBinding(candidate) === grant.opaque_candidate_binding;
        } catch { opaqueAttestationApproved = false; }
      }
      if (
        body?.schema !== FLEET_PRIVATE_SOURCE_ATTEST_SCHEMA
        || !grant
        || Date.now() - Number(grant.created_at_ms || 0) > PRIVATE_SOURCE_STREAM_GRANT_TTL_MS
        || grant.source_sha !== sourceSha
        || grant.stream_id !== streamId
        || (opaqueGrant ? !opaqueAttestationApproved : !isPrivateSourceStreamApproved(sourceSha, grant.runtime_identity))
        || !/^[0-9a-f]{64}$/.test(archiveSha)
        || !Number.isInteger(archiveBytes)
        || archiveBytes <= 0
        || archiveBytes > 150 * 1024 * 1024
        || (Number(grant.expected_archive_bytes || 0) > 0
          && Number(grant.expected_archive_bytes) !== archiveBytes)
      ) {
        return json({ error: 'private_source_stream_attestation_rejected' }, 409);
      }
      const attestation = {
        schema: 'mmibkr-cloud-source-fleet-stream-attestation-v1',
        source_ref: sourceSha,
        source_sha: sourceSha,
        plaintext_sha256: archiveSha,
        archive_bytes: archiveBytes,
        producer_identity: grant.runtime_identity,
        stream_id: streamId,
        attested_at: new Date().toISOString(),
        source_transport: 'fleet_authority_oidc_private_archive_stream',
      };
      await this.ctx.storage.put(`attest:${sourceSha}:${archiveSha}`, attestation);
      await this.ctx.storage.delete(`streamgrant:${runId}`);
      return json({
        ok: true,
        source_sha: sourceSha,
        archive_sha256: archiveSha,
        archive_bytes: archiveBytes,
        private_attestation_stored: true,
        source_transport: 'fleet_authority_oidc_private_archive_stream',
        private_source_token_exposed: false,
      }, 200);
    }

    if (request.method === 'POST' && url.pathname === '/v1/source-vault/private-web/unwrap') {
      // Isolated static web-release domain, NOT the MM source vault approval.
      // Only the exact approved public console deploy workflow can obtain one
      // key for one Cloudflare-owner-approved ciphertext digest. No source SHA,
      // applicant data or broker permissions are available in this endpoint.
      if (role !== 'consumer') return json({ error: 'forbidden' }, 403);
      const identity = this._producerIdentity(request);
      if (!matchesIdentity(identity, OPERATOR_CONSOLE_DEPLOY_IDENTITY)
          || identity.event_name !== 'push') return json({ error: 'forbidden' }, 403);
      const expected = String(this.env.CC_PRIVATE_WEB_APPROVED_CIPHERTEXT_SHA256 || '').trim();
      if (this.env.CC_PRIVATE_WEB_RELEASE_ENABLED !== '1'
          || !/^[a-f0-9]{64}$/.test(expected)) {
        return json({ error: 'private_web_release_not_approved' }, 403);
      }
      let body;
      try {
        const text = await request.text();
        if (text.length > 8192) return json({ error: 'request_too_large' }, 413);
        body = JSON.parse(text);
      } catch {
        return json({ error: 'invalid_json' }, 400);
      }
      const required = ['schema', 'capsule_id', 'ciphertext_sha256', 'key_id', 'sealed_key_b64'];
      const runId = String(request.headers.get('x-mmibkr-oidc-run-id') || '');
      if (!body || typeof body !== 'object' || Array.isArray(body)
          || Object.keys(body).length !== required.length
          || required.some((key) => !Object.hasOwn(body, key))
          || body.schema !== PRIVATE_WEB_CAPSULE_SCHEMA
          || !/^[a-z0-9][a-z0-9-]{15,63}$/.test(String(body.capsule_id || ''))
          || String(body.ciphertext_sha256 || '') !== expected
          || !/^\d{4,24}$/.test(runId)) {
        return json({ error: 'private_web_release_binding_rejected' }, 403);
      }
      const { privateJwk, keyId } = await this._vaultKeypair();
      if (String(body.key_id || '') !== keyId) {
        return json({ error: 'private_web_vault_key_mismatch' }, 403);
      }
      let sealedKey;
      try {
        sealedKey = b64ToBytes(String(body.sealed_key_b64 || ''));
      } catch {
        return json({ error: 'private_web_sealed_key_rejected' }, 400);
      }
      if (sealedKey.length < 128 || sealedKey.length > 1024) {
        return json({ error: 'private_web_sealed_key_rejected' }, 400);
      }
      let masterKey;
      try {
        const key = await crypto.subtle.importKey(
          'jwk', privateJwk, { name: 'RSA-OAEP', hash: 'SHA-256' }, false, ['decrypt']);
        masterKey = new Uint8Array(await crypto.subtle.decrypt(
          { name: 'RSA-OAEP' }, key, sealedKey));
      } catch {
        return json({ error: 'private_web_sealed_key_decrypt_rejected' }, 403);
      }
      if (masterKey.length !== 32) {
        return json({ error: 'private_web_key_length_rejected' }, 403);
      }
      const marker = 'private-web-key:' + runId;
      const inserted = await this.ctx.storage.transaction(async (txn) => {
        if (await txn.get(marker)) return false;
        await txn.put(marker, {
          created_at_ms: Date.now(), capsule_id: body.capsule_id,
          ciphertext_sha256: expected, workflow_ref: identity.workflow_ref,
        });
        return true;
      });
      if (!inserted) return json({ error: 'private_web_key_replay_rejected' }, 409);
      return json({
        schema: PRIVATE_WEB_KEY_RELEASE_SCHEMA, ok: true, approved: true,
        capsule_id: body.capsule_id, ciphertext_sha256: expected, run_id: runId,
        master_key_b64: bytesToB64(masterKey),
        private_source_token_exposed: false,
        broker_mutation_authority: false,
      }, 200);
    }

    if (request.method === 'POST' && url.pathname === '/v1/source-vault/unwrap') {
      if (role !== 'consumer') return json({ error: 'forbidden' }, 403);
      const length = Number(request.headers.get('content-length') || 0);
      if (Number.isFinite(length) && length > 16384) return json({ error: 'request_too_large' }, 413);
      let body;
      try {
        const text = await request.text();
        if (text.length > 16384) return json({ error: 'request_too_large' }, 413);
        body = JSON.parse(text);
      } catch {
        return json({ error: 'invalid_json' }, 400);
      }
      try {
        return json(await this._vaultUnwrap(body, request), 200);
      } catch (error) {
        const message = String(error?.message || '');
        if (message === 'vault_source_snapshot_not_approved') {
          return json({ error: 'source_snapshot_not_approved' }, 403);
        }
        const reasonCode = message
          ? (await sha256Hex(new TextEncoder().encode(message))).slice(0, 16)
          : 'none';
        return json({ error: 'source_vault_unwrap_rejected', reason_code: reasonCode }, 400);
      }
    }

    if (request.method === 'POST' && url.pathname === '/v1/source-exchange/request') {
      if (role !== 'consumer') return json({ error: 'forbidden' }, 403);
      const length = Number(request.headers.get('content-length') || 0);
      if (Number.isFinite(length) && length > 8192) return json({ error: 'request_too_large' }, 413);
      let body;
      try {
        const text = await request.text();
        if (text.length > 8192) return json({ error: 'request_too_large' }, 413);
        body = JSON.parse(text);
      } catch {
        return json({ error: 'invalid_json' }, 400);
      }
      try {
        if (body?.schema !== REQUEST_SCHEMA) throw new Error('schema');
        const runId = validRunId(body.run_id);
        const sourceRef = validSourceRef(body.source_ref);
        const recipientB64 = String(body.recipient_b64 || '');
        const recipientKeyId = String(body.recipient_key_id || '');
        const recipientRaw = b64ToBytes(recipientB64);
        if (recipientRaw.length !== 32) throw new Error('recipient');
        const calculated = `sha256:${await sha256Hex(recipientRaw)}`;
        if (calculated !== recipientKeyId) throw new Error('recipient_key_id');

        const incoming = {
          schema: REQUEST_SCHEMA,
          run_id: runId,
          source_ref: sourceRef,
          recipient_b64: recipientB64,
          recipient_key_id: recipientKeyId,
          created_at_ms: Date.now(),
          created_at: new Date().toISOString(),
        };
        const key = `req:${runId}`;
        const existing = await this.ctx.storage.get(key);
        if (existing) {
          const same =
            existing.source_ref === incoming.source_ref
            && existing.recipient_b64 === incoming.recipient_b64
            && existing.recipient_key_id === incoming.recipient_key_id;
          if (!same) return json({ error: 'run_request_conflict' }, 409);
          return json({ ok: true, status: 'already_requested', request: existing });
        }
        await this.ctx.storage.put(key, incoming);
        return json({ ok: true, status: 'requested', request: incoming }, 201);
      } catch {
        return json({ error: 'request_rejected' }, 400);
      }
    }

    if (request.method === 'GET' && url.pathname === '/v1/source-exchange/pending') {
      if (role !== 'producer') return json({ error: 'forbidden' }, 403);
      const rows = await this.ctx.storage.list({ prefix: 'req:', limit: 20 });
      const pending = [];
      for (const [, value] of rows) {
        if (!value) continue;
        const response = await this.ctx.storage.get(`resp:${value.run_id}`);
        if (response) continue;
        pending.push({
          run_id: value.run_id,
          source_ref: value.source_ref,
          created_at: value.created_at,
        });
      }
      pending.sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
      return json({ ok: true, pending });
    }

    let match = url.pathname.match(/^\/v1\/source-exchange\/request\/(\d+)$/);
    if (request.method === 'GET' && match) {
      if (role !== 'producer') return json({ error: 'forbidden' }, 403);
      const runId = validRunId(match[1]);
      const node = await this.ctx.storage.get(`req:${runId}`);
      if (!node) return json({ error: 'request_not_found' }, 404);
      return json({ ok: true, request: node });
    }

    match = url.pathname.match(/^\/v1\/source-exchange\/response\/(\d+)\/chunk\/(\d+)$/);
    if (request.method === 'PUT' && match) {
      if (role !== 'producer') return json({ error: 'forbidden' }, 403);
      const runId = validRunId(match[1]);
      const index = Number(match[2]);
      if (!Number.isInteger(index) || index < 0 || index >= MAX_CHUNKS) {
        return json({ error: 'chunk_index_rejected' }, 400);
      }
      const req = await this.ctx.storage.get(`req:${runId}`);
      if (!req) return json({ error: 'request_not_found' }, 404);
      if (await this.ctx.storage.get(`resp:${runId}`)) {
        return json({ error: 'response_already_finalized' }, 409);
      }
      const text = await request.text();
      if (!text || text.length > MAX_CHUNK_CHARS || !/^[A-Za-z0-9+/=]+$/.test(text)) {
        return json({ error: 'chunk_rejected' }, 400);
      }
      const digest = await sha256Hex(new TextEncoder().encode(text));
      const expected = String(request.headers.get('x-mmibkr-chunk-sha256') || '');
      if (!/^[0-9a-f]{64}$/.test(expected) || digest !== expected) {
        return json({ error: 'chunk_digest_rejected' }, 400);
      }
      await this.ctx.storage.put(`chunk:${runId}:${index}`, {
        chars: text.length,
        sha256: digest,
        text,
      });
      return json({ ok: true, run_id: runId, index, chars: text.length, sha256: digest });
    }

    match = url.pathname.match(/^\/v1\/source-exchange\/response\/(\d+)\/manifest$/);
    if (request.method === 'POST' && match) {
      if (role !== 'producer') return json({ error: 'forbidden' }, 403);
      const runId = validRunId(match[1]);
      const req = await this.ctx.storage.get(`req:${runId}`);
      if (!req) return json({ error: 'request_not_found' }, 404);
      const raw = await request.text();
      if (raw.length > MAX_MANIFEST_BYTES) return json({ error: 'manifest_too_large' }, 413);
      let body;
      try { body = JSON.parse(raw); } catch { return json({ error: 'invalid_json' }, 400); }
      try {
        const required = new Set([
          'schema', 'run_id', 'harness', 'source_ref', 'source_sha',
          'recipient_key_id', 'sender_public_b64', 'salt_b64', 'nonce_b64',
          'ciphertext_sha256', 'plaintext_sha256', 'archive_bytes',
          'ciphertext_bytes', 'chunk_count', 'chunks',
        ]);
        if (!body || Object.keys(body).length !== required.size || Object.keys(body).some((k) => !required.has(k))) {
          throw new Error('field_set');
        }
        if (body.schema !== RESPONSE_SCHEMA || body.harness !== HARNESS) throw new Error('schema');
        if (String(body.run_id) !== runId || body.source_ref !== req.source_ref) throw new Error('identity');
        if (!/^[0-9a-f]{40}$/.test(String(body.source_sha || ''))) throw new Error('source_sha');
        if (body.recipient_key_id !== req.recipient_key_id) throw new Error('recipient');
        for (const field of ['ciphertext_sha256', 'plaintext_sha256']) {
          if (!/^[0-9a-f]{64}$/.test(String(body[field] || ''))) throw new Error(field);
        }
        const count = Number(body.chunk_count);
        if (!Number.isInteger(count) || count <= 0 || count > MAX_CHUNKS) throw new Error('chunk_count');
        if (!Array.isArray(body.chunks) || body.chunks.length !== count) throw new Error('chunks');
        for (let i = 0; i < count; i += 1) {
          const desc = body.chunks[i];
          if (!desc || Number(desc.index) !== i || !/^[0-9a-f]{64}$/.test(String(desc.sha256 || ''))) {
            throw new Error('chunk_descriptor');
          }
          const stored = await this.ctx.storage.get(`chunk:${runId}:${i}`);
          if (!stored || stored.sha256 !== desc.sha256 || Number(stored.chars) !== Number(desc.chars)) {
            throw new Error('chunk_missing_or_mismatch');
          }
        }
        const producerIdentity = this._producerIdentity(request);
        const manifest = {
          ...body,
          producer_identity: producerIdentity,
          finalized_at: new Date().toISOString(),
        };
        const attestationKey = `attest:${body.source_sha}:${body.plaintext_sha256}`;
        const attestation = {
          schema: 'mmibkr-cloud-source-private-attestation-v1',
          source_ref: body.source_ref,
          source_sha: body.source_sha,
          plaintext_sha256: body.plaintext_sha256,
          archive_bytes: Number(body.archive_bytes),
          producer_identity: producerIdentity,
          attested_at: new Date().toISOString(),
        };
        await this.ctx.storage.put(attestationKey, attestation);
        await this.ctx.storage.put(`resp:${runId}`, manifest);
        return json({
          ok: true,
          status: 'finalized',
          run_id: runId,
          source_sha: body.source_sha,
          private_attestation_stored: true,
        });
      } catch {
        return json({ error: 'manifest_rejected' }, 400);
      }
    }

    if (request.method === 'POST' && url.pathname === '/v1/source-exchange/relay/request') {
      if (role !== 'consumer') return json({ error: 'forbidden' }, 403);
      let body;
      try {
        const text = await request.text();
        if (text.length > 16384) return json({ error: 'request_too_large' }, 413);
        body = JSON.parse(text);
      } catch {
        return json({ error: 'invalid_json' }, 400);
      }
      try {
        const targetRunId = validRunId(body?.target_run_id);
        const sourceRef = validSourceRef(body?.source_ref);
        const sourceSha = String(body?.source_sha || '').toLowerCase();
        const plaintextSha = String(body?.plaintext_sha256 || '').toLowerCase();
        const archiveBytes = Number(body?.archive_bytes || 0);
        const recipientB64 = String(body?.recipient_b64 || '');
        const recipientKeyId = String(body?.recipient_key_id || '');
        if (!/^[0-9a-f]{40}$/.test(sourceSha) || !/^[0-9a-f]{64}$/.test(plaintextSha)) {
          throw new Error('source_identity');
        }
        const relayIdentity = this._producerIdentity(request);
        if (
          matchesIdentity(relayIdentity, PAPER_ACCOUNT_HYGIENE_COORDINATOR_IDENTITY)
          && sourceSha !== PAPER_ACCOUNT_HYGIENE_COORDINATOR_RUNTIME_SOURCE
        ) {
          return json({ error: 'paper_account_hygiene_runtime_source_rejected' }, 403);
        }
        if (!Number.isInteger(archiveBytes) || archiveBytes <= 0 || archiveBytes > 150 * 1024 * 1024) {
          throw new Error('archive_bytes');
        }
        const recipientRaw = b64ToBytes(recipientB64);
        if (recipientRaw.length !== 32) throw new Error('recipient');
        const calculated = `sha256:${await sha256Hex(recipientRaw)}`;
        if (calculated !== recipientKeyId) throw new Error('recipient_key_id');
        const attestation = await this.ctx.storage.get(`attest:${sourceSha}:${plaintextSha}`);
        if (
          !attestation
          || attestation.source_ref !== sourceRef
          || Number(attestation.archive_bytes) !== archiveBytes
        ) {
          return json({ error: 'private_source_attestation_required' }, 409);
        }
        const relayRequest = {
          schema: 'mmibkr-cloud-source-relay-request-v1',
          target_run_id: targetRunId,
          source_ref: sourceRef,
          source_sha: sourceSha,
          plaintext_sha256: plaintextSha,
          archive_bytes: archiveBytes,
          recipient_b64: recipientB64,
          recipient_key_id: recipientKeyId,
          private_attestation: attestation,
          requested_at: new Date().toISOString(),
        };
        const existing = await this.ctx.storage.get(`relayreq:${targetRunId}`);
        if (existing) {
          const same =
            existing.source_ref === relayRequest.source_ref
            && existing.source_sha === relayRequest.source_sha
            && existing.plaintext_sha256 === relayRequest.plaintext_sha256
            && existing.recipient_key_id === relayRequest.recipient_key_id;
          if (!same) return json({ error: 'relay_request_conflict' }, 409);
        } else {
          await this.ctx.storage.put(`relayreq:${targetRunId}`, relayRequest);
        }
        return json({
          ok: true,
          status: existing ? 'already_requested' : 'requested',
          target_run_id: targetRunId,
          private_attestation_verified: true,
        }, existing ? 200 : 201);
      } catch {
        return json({ error: 'relay_request_rejected' }, 400);
      }
    }

    match = url.pathname.match(/^\/v1\/source-exchange\/relay\/response\/(\d+)\/chunk\/(\d+)$/);
    if (request.method === 'PUT' && match) {
      if (role !== 'consumer') return json({ error: 'forbidden' }, 403);
      const targetRunId = validRunId(match[1]);
      const index = Number(match[2]);
      if (!Number.isInteger(index) || index < 0 || index >= MAX_CHUNKS) {
        return json({ error: 'chunk_index_rejected' }, 400);
      }
      const relayRequest = await this.ctx.storage.get(`relayreq:${targetRunId}`);
      if (!relayRequest) return json({ error: 'relay_request_not_found' }, 404);
      if (await this.ctx.storage.get(`relayresp:${targetRunId}`)) {
        return json({ error: 'relay_response_already_finalized' }, 409);
      }
      const text = await request.text();
      if (!text || text.length > MAX_CHUNK_CHARS || !/^[A-Za-z0-9+/=]+$/.test(text)) {
        return json({ error: 'chunk_rejected' }, 400);
      }
      const digest = await sha256Hex(new TextEncoder().encode(text));
      const expected = String(request.headers.get('x-mmibkr-chunk-sha256') || '');
      if (!/^[0-9a-f]{64}$/.test(expected) || digest !== expected) {
        return json({ error: 'chunk_digest_rejected' }, 400);
      }
      await this.ctx.storage.put(`relaychunk:${targetRunId}:${index}`, {
        chars: text.length,
        sha256: digest,
        text,
      });
      return json({ ok: true, target_run_id: targetRunId, index, chars: text.length, sha256: digest });
    }

    match = url.pathname.match(/^\/v1\/source-exchange\/relay\/response\/(\d+)\/manifest$/);
    if (request.method === 'POST' && match) {
      if (role !== 'consumer') return json({ error: 'forbidden' }, 403);
      const targetRunId = validRunId(match[1]);
      const relayRequest = await this.ctx.storage.get(`relayreq:${targetRunId}`);
      if (!relayRequest) return json({ error: 'relay_request_not_found' }, 404);
      const raw = await request.text();
      if (raw.length > MAX_MANIFEST_BYTES) return json({ error: 'manifest_too_large' }, 413);
      let body;
      try { body = JSON.parse(raw); } catch { return json({ error: 'invalid_json' }, 400); }
      try {
        const required = new Set([
          'schema', 'run_id', 'harness', 'source_ref', 'source_sha',
          'recipient_key_id', 'sender_public_b64', 'salt_b64', 'nonce_b64',
          'ciphertext_sha256', 'plaintext_sha256', 'archive_bytes',
          'ciphertext_bytes', 'chunk_count', 'chunks',
        ]);
        if (!body || Object.keys(body).length !== required.size || Object.keys(body).some((k) => !required.has(k))) {
          throw new Error('field_set');
        }
        if (body.schema !== RESPONSE_SCHEMA || body.harness !== HARNESS) throw new Error('schema');
        if (
          String(body.run_id) !== targetRunId
          || body.source_ref !== relayRequest.source_ref
          || body.source_sha !== relayRequest.source_sha
          || body.plaintext_sha256 !== relayRequest.plaintext_sha256
          || Number(body.archive_bytes) !== Number(relayRequest.archive_bytes)
          || body.recipient_key_id !== relayRequest.recipient_key_id
        ) throw new Error('identity');
        const count = Number(body.chunk_count);
        if (!Number.isInteger(count) || count <= 0 || count > MAX_CHUNKS) throw new Error('chunk_count');
        if (!Array.isArray(body.chunks) || body.chunks.length !== count) throw new Error('chunks');
        for (let i = 0; i < count; i += 1) {
          const desc = body.chunks[i];
          const stored = await this.ctx.storage.get(`relaychunk:${targetRunId}:${i}`);
          if (
            !desc
            || Number(desc.index) !== i
            || !stored
            || stored.sha256 !== desc.sha256
            || Number(stored.chars) !== Number(desc.chars)
          ) throw new Error('chunk_missing_or_mismatch');
        }
        const relayManifest = {
          ...body,
          private_attestation: relayRequest.private_attestation,
          relay_identity: this._producerIdentity(request),
          finalized_at: new Date().toISOString(),
        };
        await this.ctx.storage.put(`relayresp:${targetRunId}`, relayManifest);
        return json({
          ok: true,
          status: 'finalized',
          target_run_id: targetRunId,
          private_attestation_verified: true,
        });
      } catch {
        return json({ error: 'relay_manifest_rejected' }, 400);
      }
    }

    match = url.pathname.match(/^\/v1\/source-exchange\/b1\/response\/(\d+)$/);
    if (request.method === 'GET' && match) {
      if (role !== 'b1_consumer') return json({ error: 'forbidden' }, 403);
      const targetRunId = validRunId(match[1]);
      if (String(request.headers.get('x-mmibkr-oidc-run-id') || '') !== targetRunId) {
        return json({ error: 'b1_run_identity_mismatch' }, 403);
      }
      const manifest = await this.ctx.storage.get(`relayresp:${targetRunId}`);
      if (!manifest) return json({ error: 'response_not_ready' }, 404);
      return json({ ok: true, response: manifest });
    }

    match = url.pathname.match(/^\/v1\/source-exchange\/b1\/response\/(\d+)\/chunk\/(\d+)$/);
    if (request.method === 'GET' && match) {
      if (role !== 'b1_consumer') return json({ error: 'forbidden' }, 403);
      const targetRunId = validRunId(match[1]);
      if (String(request.headers.get('x-mmibkr-oidc-run-id') || '') !== targetRunId) {
        return json({ error: 'b1_run_identity_mismatch' }, 403);
      }
      const index = Number(match[2]);
      const chunk = await this.ctx.storage.get(`relaychunk:${targetRunId}:${index}`);
      if (!chunk) return json({ error: 'chunk_not_found' }, 404);
      return new Response(chunk.text, {
        status: 200,
        headers: {
          'content-type': 'text/plain; charset=us-ascii',
          'cache-control': 'no-store',
          'x-content-type-options': 'nosniff',
          'x-mmibkr-chunk-sha256': chunk.sha256,
        },
      });
    }

    match = url.pathname.match(/^\/v1\/source-exchange\/b1\/cleanup\/(\d+)$/);
    if (request.method === 'POST' && match) {
      if (role !== 'b1_consumer') return json({ error: 'forbidden' }, 403);
      const targetRunId = validRunId(match[1]);
      if (String(request.headers.get('x-mmibkr-oidc-run-id') || '') !== targetRunId) {
        return json({ error: 'b1_run_identity_mismatch' }, 403);
      }
      const manifest = await this.ctx.storage.get(`relayresp:${targetRunId}`);
      const chunkCount = Number(manifest?.chunk_count || 0);
      const keys = [`relayreq:${targetRunId}`, `relayresp:${targetRunId}`];
      for (let i = 0; i < chunkCount; i += 1) keys.push(`relaychunk:${targetRunId}:${i}`);
      await this._deleteKeys(keys);
      return json({ ok: true, status: 'deleted', target_run_id: targetRunId });
    }

    match = url.pathname.match(/^\/v1\/source-exchange\/response\/(\d+)$/);
    if (request.method === 'GET' && match) {
      if (role !== 'consumer') return json({ error: 'forbidden' }, 403);
      const runId = validRunId(match[1]);
      const manifest = await this.ctx.storage.get(`resp:${runId}`);
      if (!manifest) return json({ error: 'response_not_ready' }, 404);
      return json({ ok: true, response: manifest });
    }

    match = url.pathname.match(/^\/v1\/source-exchange\/response\/(\d+)\/chunk\/(\d+)$/);
    if (request.method === 'GET' && match) {
      if (role !== 'consumer') return json({ error: 'forbidden' }, 403);
      const runId = validRunId(match[1]);
      const index = Number(match[2]);
      const chunk = await this.ctx.storage.get(`chunk:${runId}:${index}`);
      if (!chunk) return json({ error: 'chunk_not_found' }, 404);
      return new Response(chunk.text, {
        status: 200,
        headers: {
          'content-type': 'text/plain; charset=us-ascii',
          'cache-control': 'no-store',
          'x-content-type-options': 'nosniff',
          'x-mmibkr-chunk-sha256': chunk.sha256,
        },
      });
    }

    match = url.pathname.match(/^\/v1\/source-exchange\/cleanup\/(\d+)$/);
    if (request.method === 'POST' && match) {
      if (role !== 'consumer') return json({ error: 'forbidden' }, 403);
      const runId = validRunId(match[1]);
      await this._deleteRun(runId);
      return json({ ok: true, status: 'deleted', run_id: runId });
    }

    return json({ error: 'not_found' }, 404);
  }
}
