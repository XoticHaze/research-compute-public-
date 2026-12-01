import test from "node:test";
import assert from "node:assert/strict";
import {webcrypto} from "node:crypto";
import {ACCOUNT,TARGET,FILES,SCHEMA,canonical,sha256,reviewPayload,verifyReview,validateReview} from "../src/pi-signer-deploy-review.mjs";
import {preparePiSigner,stagePiSigner} from "../../reference-release-maintainer/src/pi-signer-deploy-bridge.mjs";
globalThis.crypto ??= webcrypto;
const now=1796112000;
async function sample(){
  const files=Object.fromEntries(FILES.map(n=>[n,"a".repeat(64)]));
  return {schema:SCHEMA,request_id:"pisig-stage-"+"1".repeat(32),action:"stage",account_id:ACCOUNT,target_worker:TARGET,
    release:{source_sha:"b".repeat(40),files,package_sha256:await sha256(canonical(files))},
    expected_active_version:"11111111-1111-1111-1111-111111111111",expected_snapshot_sha256:"c".repeat(64),not_before:now-1,expires_at:now+300};
}
async function signed(c){
  const key=await crypto.subtle.generateKey("Ed25519",true,["sign","verify"]);
  const spki=new Uint8Array(await crypto.subtle.exportKey("spki",key.publicKey));
  const fp=await sha256(spki);
  const sig=new Uint8Array(await crypto.subtle.sign("Ed25519",key.privateKey,reviewPayload(c)));
  return [{PI_SIGNER_DEPLOY_REVIEW_ENABLED:"1",PI_SIGNER_DEPLOY_REVIEWER_SPKI_B64:Buffer.from(spki).toString("base64"),PI_SIGNER_DEPLOY_REVIEWER_SPKI_SHA256:fp},
    {claims:c,reviewer_spki_sha256:fp,signature_b64:Buffer.from(sig).toString("base64")}];
}
test("real ephemeral independent Ed25519 review binds exact fixed target and release",async()=>{
  const c=await sample(),[env,wrapper]=await signed(c);
  assert.deepEqual(await verifyReview(env,wrapper,now),c);
  await assert.rejects(verifyReview({...env,PI_SIGNER_DEPLOY_REVIEW_ENABLED:"0"},wrapper,now),/disabled/);
  await assert.rejects(verifyReview(env,{...wrapper,claims:{...c,expected_snapshot_sha256:"d".repeat(64)}},now),/signature_rejected/);
});
test("other accounts, workers, actions, expired review and unknown modules denied",async()=>{
  const c=await sample();
  for(const patch of [{account_id:"x"},{target_worker:"reference-release-broker-v1"},{action:"promote"},{expires_at:now},{expires_at:now+901},{arbitrary_url:"https://example.invalid"},{release:{...c.release,files:{...c.release.files,"extra.js":"a".repeat(64)}}}]){
    await assert.rejects(validateReview({...c,...patch},now));
  }
});
test("root signing fingerprint is not a deployment reviewer",async()=>{
  const c=await sample(),[env,wrapper]=await signed(c);
  const root="968ed0bea3d3d3b8d55081e1b7050a2ba5b1bb2c91fa7bc86c9abd5ed0ba1c4e";
  await assert.rejects(verifyReview({...env,PI_SIGNER_DEPLOY_REVIEWER_SPKI_SHA256:root},{...wrapper,reviewer_spki_sha256:root},now),/not_admitted/);
});
test("disabled bridge and absent dedicated Editor cannot read broker token or call provider",async()=>{
  let reads=0;
  const env={CLOUDFLARE_ACCOUNT_ID:ACCOUNT,BROKER_EDITOR_TOKEN:{get:()=>{reads++;throw Error("wrong token");}}};
  await assert.rejects(preparePiSigner(env,(await sample()).release),/disabled/);
  await assert.rejects(preparePiSigner({...env,PI_SIGNER_DEPLOY_BRIDGE_ENABLED:"1"},(await sample()).release),/binding_missing/);
  await assert.rejects(stagePiSigner(env,{}),/stage_disabled/);
  await assert.rejects(stagePiSigner({...env,PI_SIGNER_STAGE_ENABLED:"1"},{}),/review_rpc_missing/);
  assert.equal(reads,0);
});
