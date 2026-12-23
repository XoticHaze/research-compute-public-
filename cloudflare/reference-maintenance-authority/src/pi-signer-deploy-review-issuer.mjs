// Existing independent issuer custody adapter, a distinct deploy-review role.
// Never sign Git authorship or create/admit a reviewer identity from a proposal.
import {createPublicKey,sign} from "node:crypto";
import {ACCOUNT,TARGET,canonical,sha256,exactFields,validateReview,reviewPayload} from "./pi-signer-deploy-review.mjs";
const ROOT="968ed0bea3d3d3b8d55081e1b7050a2ba5b1bb2c91fa7bc86c9abd5ed0ba1c4e";
function need(ok,code){if(!ok)throw Error(code);}
export async function reviewerIdentity(key,admission){
  exactFields(admission,["schema","enabled","account_id","target_worker","purpose","reviewer_spki_sha256"]);
  need(admission.schema==="commandcenter.neutral.pi_signer_deploy_reviewer_admission.v1"
    &&admission.enabled===true&&admission.account_id===ACCOUNT&&admission.target_worker===TARGET
    &&admission.purpose==="INDEPENDENT_PI_SIGNER_DEPLOY_REVIEW_ONLY","pi_signer_deploy_reviewer_not_admitted");
  need(key?.type==="private"&&key.asymmetricKeyType==="ed25519","pi_signer_deploy_reviewer_key_invalid");
  const spki=createPublicKey(key).export({type:"spki",format:"der"}),fingerprint=await sha256(spki);
  need(fingerprint!==ROOT&&fingerprint===admission.reviewer_spki_sha256,"pi_signer_deploy_reviewer_identity_mismatch");
  return {reviewer_spki_sha256:fingerprint,reviewer_spki_b64:spki.toString("base64")};
}
export async function issueReviewedDeployment({claims,review,admission,key},now=Math.floor(Date.now()/1000)){
  const identity=await reviewerIdentity(key,admission);
  await validateReview(claims,now);
  exactFields(review,["schema","review_id","request_id","claims_sha256","reviewer_spki_sha256","not_before","expires_at"]);
  need(review.schema==="commandcenter.neutral.pi_signer_independent_deployment_review.v1"
    &&/^[a-f0-9]{32}$/.test(review.review_id||"")&&review.request_id===claims.request_id
    &&review.reviewer_spki_sha256===identity.reviewer_spki_sha256
    &&review.claims_sha256===await sha256(canonical(claims)),"pi_signer_independent_review_mismatch");
  need(Number.isSafeInteger(review.not_before)&&Number.isSafeInteger(review.expires_at)
    &&review.not_before<=now&&review.expires_at>now&&review.expires_at-review.not_before<=86400
    &&claims.not_before>=review.not_before&&claims.expires_at<=review.expires_at,"pi_signer_independent_review_expired");
  return {claims,reviewer_spki_sha256:identity.reviewer_spki_sha256,
    signature_b64:sign(null,reviewPayload(claims),key).toString("base64")};
}
