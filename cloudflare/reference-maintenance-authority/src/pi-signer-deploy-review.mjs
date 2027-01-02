// Separate, independently admitted review purpose. Never accept Git authorship,
// Pi root signatures, broker manifests or caller-selected targets as approval.
export const ACCOUNT = "b33595eb85f346b0d1bf201810b4499a";
export const TARGET = "research-compute-public";
export const FILES = Object.freeze(["index.js","pi_owner_approval.js","scheduled_root_permit.js"]);
export const SCHEMA = "commandcenter.neutral.pi_signer_deployment_review.v1";
const ROOT_FINGERPRINT = "968ed0bea3d3d3b8d55081e1b7050a2ba5b1bb2c91fa7bc86c9abd5ed0ba1c4e";
const hex = /^[a-f0-9]{64}$/;
const commit = /^[a-f0-9]{40}$/;
const version = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const enc = new TextEncoder();
export function canonical(value) {
  if (Array.isArray(value)) return "["+value.map(canonical).join(",")+"]";
  if (value && typeof value==="object")
    return "{"+Object.keys(value).sort().map(k=>JSON.stringify(k)+":"+canonical(value[k])).join(",")+"}";
  return JSON.stringify(value);
}
export async function sha256(value) {
  const bytes = typeof value==="string"?enc.encode(value):value;
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",bytes)),b=>b.toString(16).padStart(2,"0")).join("");
}
export function exactFields(obj,fields) {
  if (!obj || typeof obj!=="object" || Array.isArray(obj)
    || Object.keys(obj).length!==fields.length || !fields.every(k=>Object.hasOwn(obj,k)))
    throw Error("pi_signer_bridge_fields_rejected");
}
function decode(value,max) {
  if (typeof value!=="string" || value.length>max) throw Error("pi_signer_review_encoding");
  const raw=Uint8Array.from(atob(value),c=>c.charCodeAt(0));
  if(btoa(String.fromCharCode(...raw))!==value) throw Error("pi_signer_review_encoding");
  return raw;
}
export function validateRelease(input) {
  exactFields(input,["source_sha","files","package_sha256"]);
  if (!commit.test(input.source_sha)||!hex.test(input.package_sha256))
    throw Error("pi_signer_source_rejected");
  exactFields(input.files,FILES);
  if(!FILES.every(name=>hex.test(input.files[name]))) throw Error("pi_signer_file_hash_rejected");
  return input;
}
export async function validateReview(claims,now=Math.floor(Date.now()/1000)) {
  const base=["schema","request_id","action","account_id","target_worker",
    "release","expected_active_version","expected_snapshot_sha256","not_before","expires_at"];
  if(!["stage","promote"].includes(claims?.action))throw Error("pi_signer_review_scope_rejected");
  exactFields(claims,claims.action==="promote"?[...base,"stage_request_id","staged_version","stage_receipt_sha256"]:base);
  if(claims.schema!==SCHEMA || claims.account_id!==ACCOUNT || claims.target_worker!==TARGET
    || !new RegExp("^pisig-"+claims.action+"-[a-f0-9]{32}$").test(claims.request_id)
    || !version.test(claims.expected_active_version)||!hex.test(claims.expected_snapshot_sha256))
    throw Error("pi_signer_review_scope_rejected");
  if(claims.action==="promote"&&(!/^pisig-stage-[a-f0-9]{32}$/.test(claims.stage_request_id)
    || !version.test(claims.staged_version)||claims.staged_version===claims.expected_active_version
    || !hex.test(claims.stage_receipt_sha256)))throw Error("pi_signer_promotion_binding_rejected");
  if(!Number.isSafeInteger(claims.not_before)||!Number.isSafeInteger(claims.expires_at)
    || claims.not_before>now || claims.expires_at<=now
    || claims.expires_at-claims.not_before>1800)
    throw Error("pi_signer_review_expired_or_unbounded");
  validateRelease(claims.release);
  if(await sha256(canonical(claims.release.files))!==claims.release.package_sha256)
    throw Error("pi_signer_package_hash_rejected");
  return claims;
}
export function reviewPayload(claims) {
  return enc.encode(SCHEMA+"\0"+canonical(claims)+"\n");
}
export async function verifyReview(env,wrapper,now=Math.floor(Date.now()/1000)) {
  if(env?.PI_SIGNER_DEPLOY_REVIEW_ENABLED!=="1") throw Error("pi_signer_review_disabled");
  exactFields(wrapper,["claims","reviewer_spki_sha256","signature_b64"]);
  const claims=await validateReview(wrapper.claims,now);
  const expected=env.PI_SIGNER_DEPLOY_REVIEWER_SPKI_SHA256;
  if(!hex.test(expected||"")||expected===ROOT_FINGERPRINT||wrapper.reviewer_spki_sha256!==expected)
    throw Error("pi_signer_reviewer_not_admitted");
  const spki=decode(env.PI_SIGNER_DEPLOY_REVIEWER_SPKI_B64,128);
  if(await sha256(spki)!==expected) throw Error("pi_signer_reviewer_fingerprint_mismatch");
  const sig=decode(wrapper.signature_b64,128);
  if(sig.length!==64) throw Error("pi_signer_review_signature_shape");
  const key=await crypto.subtle.importKey("spki",spki,{name:"Ed25519"},false,["verify"]);
  if(!await crypto.subtle.verify("Ed25519",key,sig,reviewPayload(claims)))
    throw Error("pi_signer_review_signature_rejected");
  return claims;
}

// Native alternative: an independently administered Cloudflare configuration
// pins the exact canonical claims for each operation. Git intent is NOT approval.
// Reuse the existing private AuthorityState key only after explicit purpose
// activation and exact key enrollment. No reviewer host or new signing key.
export const NATIVE_INTENT_SCHEMA="commandcenter.neutral.pi_signer_native_review_intent.v1";
export const NATIVE_REVIEW_SCHEMA="commandcenter.neutral.pi_signer_native_deployment_review.v1";
function nativePayload(claims) {
  return enc.encode(NATIVE_REVIEW_SCHEMA+"\0"+canonical(claims)+"\n");
}
function nativeSlot(claims) {return "pi_signer_native_review:"+claims.request_id;}
export async function validateNativeIntent(env,intent,now=Math.floor(Date.now()/1000)) {
  if(env?.PI_SIGNER_DEPLOY_REVIEW_ENABLED!=="1"||env?.PI_SIGNER_NATIVE_REVIEW_ENABLED!=="1")
    throw Error("pi_signer_native_review_disabled");
  exactFields(intent,["schema","claims"]);
  if(intent.schema!==NATIVE_INTENT_SCHEMA)throw Error("pi_signer_native_intent_rejected");
  const claims=await validateReview(intent.claims,now);
  const pin=claims.action==="stage"?env.PI_SIGNER_NATIVE_STAGE_CLAIMS_SHA256:env.PI_SIGNER_NATIVE_PROMOTE_CLAIMS_SHA256;
  if(!hex.test(pin||"")||await sha256(canonical(claims))!==pin)
    throw Error("pi_signer_native_exact_owner_pin_required");
  if(!/^sha256:[a-f0-9]{64}$/.test(env.PI_SIGNER_NATIVE_REVIEW_KEY_ID||""))
    throw Error("pi_signer_native_key_not_enrolled");
  return claims;
}
export async function issueNativeReview(env,intent,keyId,privateKey,storage,now=Math.floor(Date.now()/1000)) {
  const claims=await validateNativeIntent(env,intent,now);
  if(keyId!==env.PI_SIGNER_NATIVE_REVIEW_KEY_ID)
    throw Error("pi_signer_native_key_not_enrolled");
  const digest=await sha256(canonical(claims));
  const sig=new Uint8Array(await crypto.subtle.sign({name:"ECDSA",hash:"SHA-256"},privateKey,nativePayload(claims)));
  if(sig.length!==64)throw Error("pi_signer_native_signature_shape");
  const envelope={schema:NATIVE_REVIEW_SCHEMA,claims,signer_key_id:keyId,signature_b64:btoa(String.fromCharCode(...sig))};
  return storage.transaction(async txn=>{
    const prior=await txn.get(nativeSlot(claims));
    if(prior){
      if(prior.claims_sha256!==digest||prior.envelope?.signer_key_id!==keyId)
        throw Error("pi_signer_native_review_replay_drift");
      return prior.envelope;
    }
    await txn.put(nativeSlot(claims),{claims_sha256:digest,envelope});
    return envelope;
  });
}
export async function verifyNativeReview(env,envelope,keyId,publicKey,storage,now=Math.floor(Date.now()/1000)) {
  exactFields(envelope,["schema","claims","signer_key_id","signature_b64"]);
  if(envelope.schema!==NATIVE_REVIEW_SCHEMA||envelope.signer_key_id!==keyId||keyId!==env.PI_SIGNER_NATIVE_REVIEW_KEY_ID)
    throw Error("pi_signer_native_key_not_enrolled");
  const claims=await validateNativeIntent(env,{schema:NATIVE_INTENT_SCHEMA,claims:envelope.claims},now);
  const prior=await storage.get(nativeSlot(claims));
  if(prior?.claims_sha256!==await sha256(canonical(claims))||canonical(prior?.envelope)!==canonical(envelope))
    throw Error("pi_signer_native_review_not_committed");
  const sig=decode(envelope.signature_b64,128);
  if(sig.length!==64||!await crypto.subtle.verify({name:"ECDSA",hash:"SHA-256"},publicKey,sig,nativePayload(claims)))
    throw Error("pi_signer_native_signature_rejected");
  return claims;
}
