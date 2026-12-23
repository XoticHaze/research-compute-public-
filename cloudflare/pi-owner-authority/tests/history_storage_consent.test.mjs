import test from 'node:test';
import assert from 'node:assert/strict';
import { webcrypto, createHash } from 'node:crypto';
import ownerWorker, { PiSignerMaintenanceReadback } from '../src/index.js';
import {
  validatePiHistoryStorageConsent, readPiStorageConsentReceipt,
  publishPiStorageConsentGrant,
  canonicalPiJson, PiOwnerApprovalState,
} from '../src/pi_owner_approval.js';

// Offline contract tests. No Cloudflare account, token, Git fetch or private key.
globalThis.crypto ??= webcrypto;
const HELPER='d83c712b657a2e1b40c1a829ced48ab49de4da8f';
function sample(now=Date.now()){
  const req={
    schema:'commandcenter.pi.history_storage_request.v1', node_id:'cc-pi4',
    request_id:'history-consent-test-20261126',
    action:'pi.storage.maintenance_consent.apply',
    expected_release:'rf20bfd283e35', helper_git_blob:HELPER,
    scope:'LOSSLESS_IDENTICAL_27A_27B_ONLY',
    created_at:new Date(now-10000).toISOString(),
    expires_at:new Date(now+10*60000).toISOString(),
  };
  const grant={
    schema:'commandcenter.pi.history_storage_grant.v1', node_id:'cc-pi4',
    request_id:req.request_id,action:req.action,created_at:req.created_at,
    expected_release:req.expected_release,
    helper_git_blob:req.helper_git_blob, scope:req.scope,expires_at:req.expires_at,
  };
  return [req,grant];
}
test('fixed history grant and exact request match',async()=>{
  const [req,grant]=sample();
  const ok=await validatePiHistoryStorageConsent(grant,req);
  assert.equal(ok.request_id,req.request_id);
  assert.match(ok.approval_hash,/^[0-9a-f]{64}$/);
  assert.ok(canonicalPiJson(grant).endsWith('\n'));
});
test('all cross-scope and arbitrary execution fields fail closed',async()=>{
  for(const [side,key,value] of [
    ['req','node_id','pve7'],['req','action','pi.exec'],
    ['req','scope','ALL_FILES'],['req','helper_git_blob','a'.repeat(40)],
    ['req','path','/etc/passwd'],['req','command','docker prune'],
    ['grant','scope','ARBITRARY'],['grant','request_id','other-id'],
    ['grant','source_sha','a'.repeat(40)],
  ]){
    const [req,grant]=sample();
    (side==='req'?req:grant)[key]=value;
    await assert.rejects(validatePiHistoryStorageConsent(grant,req),Error);
  }
});
test('expiry, future and overlong windows fail closed',async()=>{
  const now=Date.now();
  for(const overrides of [
    {created_at:new Date(now+3*60000).toISOString()},
    {expires_at:new Date(now-5000).toISOString()},
    {expires_at:new Date(now+2*3600000).toISOString()},
    {expires_at:'not-a-time'},
  ]){
    const [req,grant]=sample(now);
    Object.assign(req,overrides);
    grant.expires_at=req.expires_at;
    await assert.rejects(validatePiHistoryStorageConsent(grant,req,now),Error);
  }
});
test('history signer defaults disabled, cannot be activated by Git body',async()=>{
  const state=new PiOwnerApprovalState({
    storage:{get:async()=>null,transaction:async()=>{throw Error('unexpected')}}
  },{PI_OWNER_SIGNER_ENABLED:'1',PI_OWNER_QUEUE_GITHUB_TOKEN:'not-a-real-secret',
    PI_OWNER_SIGNER_ALLOWED_EMAILS:'owner@example.invalid'});
  const [req,approval]=sample();
  const answer=await state.fetch(new Request('https://pi-owner.internal/sign',{
    method:'POST',headers:{'content-type':'application/json'},
    body:JSON.stringify({
      kind:'history_storage',request:req,approval,
      approve_exact_storage_consent:true,
      operator:{email:'owner@example.invalid',sub:'cf-access-authenticated:owner@example.invalid'},
    }),
  }));
  assert.equal(answer.status,403);
  const result=await answer.json();
  assert.equal(result.error,'pi_owner_protected_activation_incomplete');
  // Even an enabled scheduled path may authorize only exact root-release
  // permits, not history or bot rejoin. No Git or owner impersonation.
  const crossScope = await state.fetch(new Request('https://pi-owner.internal/sign-scheduled-root',{
    method:'POST',headers:{'content-type':'application/json'},
    body:JSON.stringify({kind:'history_storage',request:req,approval,permit_envelope:null}),
  }));
  assert.equal(crossScope.status,403);
  assert.equal((await crossScope.json()).error,'scheduled_root_kind_invalid');

});
test('pre-enrolled existing signer issues and recovers exact storage grant using ephemeral key only',async()=>{
  const [req,approval]=sample();
  const keys=await crypto.subtle.generateKey('Ed25519',true,['sign','verify']);
  const pkcs8=await crypto.subtle.exportKey('pkcs8',keys.privateKey);
  const spki=await crypto.subtle.exportKey('spki',keys.publicKey);
  const digest=createHash('sha256').update(Buffer.from(spki)).digest('hex');
  const state=new Map([
    ['pi_owner_key_v1',{
      private_pkcs8_b64:Buffer.from(pkcs8).toString('base64'),
      public_key_sha256:digest,
      public_key_pem:'EPHEMERAL_TEST_KEY_NOT_DEPLOYED',
    }],
    ['pi_owner_enrollment_v1',{key_sha256:digest}],
  ]);
  const storage={
    get:async key=>state.get(key),
    transaction:async fn=>fn({
      get:async key=>state.get(key),
      put:async (key,value)=>{state.set(key,value);},
    }),
  };
  const env={
    PI_OWNER_SIGNER_ENABLED:'1',PI_OWNER_HISTORY_STORAGE_ENABLED:'1',
    PI_OWNER_QUEUE_GITHUB_TOKEN:'offline-credential-not-a-live-token',
    PI_OWNER_SIGNER_ALLOWED_EMAILS:'owner@example.invalid',
    PI_OWNER_ENROLLED_PUB_SHA256:digest,
  };
  const worker=new PiOwnerApprovalState({storage},env);
  const operator={email:'owner@example.invalid',
    sub:'cf-access-authenticated:owner@example.invalid'};
  const call=async(r,g)=>{
    const response=await worker.fetch(new Request('https://pi-owner.internal/sign',{
      method:'POST',headers:{'content-type':'application/json'},
      body:JSON.stringify({kind:'history_storage',request:r,approval:g,
        approve_exact_storage_consent:true,operator}),
    }));
    return {status:response.status,doc:await response.json()};
  };
  const first=await call(req,approval);
  assert.equal(first.status,201);
  assert.equal(first.doc.recovered,false);
  assert.equal(first.doc.key_sha256,digest);
  assert.equal(first.doc.signed_grant.request_id,req.request_id);
  assert.equal(first.doc.signed_grant.key_id,'ccpi-owner-bootstrap-ed25519-v1');
  const encoded=new TextEncoder().encode(
    'commandcenter.pi.history_storage_approval.v1\u0000'+canonicalPiJson(approval));
  assert.equal(await crypto.subtle.verify('Ed25519',keys.publicKey,
    Buffer.from(first.doc.signed_grant.signature_b64,'base64'),encoded),true);
  const retry=await call(req,approval);
  assert.equal(retry.status,200);
  assert.equal(retry.doc.recovered,true);
  assert.equal(retry.doc.signed_grant.signature_b64,first.doc.signed_grant.signature_b64);
  const changed={...req,expires_at:new Date(Date.parse(req.expires_at)+60000).toISOString()};
  const changedGrant={...approval,expires_at:changed.expires_at};
  const blocked=await call(changed,changedGrant);
  assert.equal(blocked.status,409);
  assert.equal(blocked.doc.error,'pi_owner_request_id_replay_conflict');
});

test('root_release and rejoin signatures cannot masquerade as history storage',async()=>{
  const [req,grant]=sample();
  for(const mutation of [
    {schema:'commandcenter.pi.release_request_approval.v1'},
    {schema:'commandcenter.pi.bot_rejoin_approval.v1'},
    {request_id:'unrelated'},
  ]){
    await assert.rejects(validatePiHistoryStorageConsent({...grant,...mutation},req),Error);
  }
});

test('owner-signed revocation is distinct and cannot authorize application',async()=>{
  const [req,grant]=sample();
  req.action='pi.storage.maintenance_consent.revoke';
  grant.action=req.action;
  const authorized=await validatePiHistoryStorageConsent(grant,req);
  assert.equal(authorized.request_id,req.request_id);
  const changed={...req,action:'pi.storage.maintenance_consent.apply'};
  await assert.rejects(validatePiHistoryStorageConsent(grant,changed),Error);
  const changedGrant={...grant,action:'pi.storage.maintenance_consent.apply'};
  await assert.rejects(validatePiHistoryStorageConsent(changedGrant,req),Error);
});

test('real Ed25519 domain-separated signature rejects sibling domains and action drift',async()=>{
  const [req,grant]=sample();
  await validatePiHistoryStorageConsent(grant,req);
  const keys=await crypto.subtle.generateKey('Ed25519',false,['sign','verify']);
  const encoder=new TextEncoder();
  const storageDomain='commandcenter.pi.history_storage_approval.v1\u0000';
  const rootReleaseDomain='commandcenter.pi.release_request_approval.v1\u0000';
  const storageMessage=encoder.encode(storageDomain+canonicalPiJson(grant));
  const signature=await crypto.subtle.sign('Ed25519',keys.privateKey,storageMessage);
  assert.equal(new Uint8Array(signature).length,64);
  assert.equal(await crypto.subtle.verify('Ed25519',keys.publicKey,signature,storageMessage),true);
  assert.equal(await crypto.subtle.verify('Ed25519',keys.publicKey,signature,
    encoder.encode(rootReleaseDomain+canonicalPiJson(grant))),false);
  const revoked={...grant,action:'pi.storage.maintenance_consent.revoke'};
  assert.equal(await crypto.subtle.verify('Ed25519',keys.publicKey,signature,
    encoder.encode(storageDomain+canonicalPiJson(revoked))),false);
});

test('root consent receipt projection rejects scope, hash and mutation drift',async()=>{
  const id='ccpi-history-receipt-fixture';
  const pristine={
    schema:'commandcenter.pi.history_storage_consent_result.v1',
    node_id:'cc-pi4',request_id:id,
    action:'pi.storage.maintenance_consent.apply',
    release_id:'rf20bfd283e35',helper_git_blob:HELPER,
    scope:'LOSSLESS_IDENTICAL_27A_27B_ONLY',
    expires_at:'2026-11-26T15:00:00+00:00',
    status:'passed',code:'CONSENT_ROOT_READBACK_VERIFIED',
    request_sha256:'a'.repeat(64),signed_grant_sha256:'b'.repeat(64),
    read_only:false,broker_mutation_attempted:false,
    gateway_mutation_attempted:false,unique_content_deleted:false,
    replay_allowed:false,started_at:'2026-11-26T14:10:00+00:00',
    finished_at:'2026-11-26T14:10:01+00:00',
  };
  const original=globalThis.fetch;
  let receipt=pristine;
  globalThis.fetch=async()=>new Response(JSON.stringify({
    sha:'c'.repeat(40),encoding:'base64',
    content:Buffer.from(JSON.stringify(receipt)).toString('base64'),
    size:Buffer.byteLength(JSON.stringify(receipt)),
  }),{status:200,headers:{'content-type':'application/json'}});
  try {
    const env={PI_OWNER_QUEUE_GITHUB_TOKEN:'x'.repeat(32)};
    const projected=await readPiStorageConsentReceipt(env,id);
    assert.equal(projected.status,'passed');
    assert.equal(projected.root_receipt_verified,true);
    assert.equal(projected.maintenance_batch_verified,false);
    const safeFailure={
      ...pristine,status:'failed',code:'STORAGE_SCOPE_OR_RELEASE_INVALID',
      release_id:null,expires_at:null,signed_grant_sha256:null,
    };
    receipt=safeFailure;
    const denied=await readPiStorageConsentReceipt(env,id);
    assert.equal(denied.status,'failed');
    assert.equal(denied.release_id,null);
    assert.equal(denied.expires_at,null);
    for(const mutation of [{release_id:'../secret'},{expires_at:'password=private'}]){
      receipt={...safeFailure,...mutation};
      await assert.rejects(readPiStorageConsentReceipt(env,id),
        /pi_owner_history_storage_receipt_identity_invalid/);
    }
    receipt=pristine;
    for(const modification of [
      {scope:'ALL_FILES'},{helper_git_blob:'0'.repeat(40)},
      {request_sha256:null},{signed_grant_sha256:null},
      {status:'passed',code:'UNAUTHORIZED_ACTION'},
      {broker_mutation_attempted:true},{gateway_mutation_attempted:true},
      {unique_content_deleted:true},{replay_allowed:true},
      {read_only:true},{release_id:'other'},
    ]){
      receipt={...pristine,...modification};
      await assert.rejects(readPiStorageConsentReceipt(env,id),
        /pi_owner_history_storage_receipt_identity_invalid/);
    }
  } finally {
    globalThis.fetch=original;
  }
});

test('owner cannot sign a hand-edited storage request not matching staged CC proposal',async()=>{
  const [staged]=sample();
  const changed={...staged,request_id:'history-consent-other-20261126'};
  const raw=canonicalPiJson(staged);
  const prior=globalThis.fetch;
  let signerCalled=false;
  globalThis.fetch=async url=>{
    assert.match(String(url),/storage-consent-proposal\.json/);
    return new Response(JSON.stringify({
      sha:'a'.repeat(40), encoding:'base64',
      content:Buffer.from(raw).toString('base64'), size:Buffer.byteLength(raw),
    }),{status:200});
  };
  const env={
    PI_OWNER_ACCESS_AUD:'owner-aud-test',
    PI_OWNER_SIGNER_ALLOWED_EMAILS:'owner@example.invalid',
    PI_OWNER_SIGNER_ENABLED:'1',PI_OWNER_HISTORY_STORAGE_ENABLED:'1',
    PI_OWNER_QUEUE_GITHUB_TOKEN:'x'.repeat(32),
    PI_OWNER_APPROVER:{get:()=>{signerCalled=true;throw Error('signer must not run');}},
  };
  const ctx={access:{aud:'owner-aud-test',getIdentity:async()=>({email:'owner@example.invalid'})}};
  try{
    const request=new Request('https://owner.test/api/approve-storage',{
      method:'POST',headers:{
        origin:'https://owner.test','content-type':'application/json',
        'sec-fetch-site':'same-origin',
      },body:JSON.stringify({
        request:changed,approve_exact_storage_consent:true,
      }),
    });
    const answer=await ownerWorker.fetch(request,env,ctx);
    assert.equal(answer.status,403);
    assert.deepEqual(await answer.json(),{error:'pi_owner_history_storage_proposal_mismatch'});
    assert.equal(signerCalled,false);
  }finally{
    globalThis.fetch=prior;
  }
});

 
// Synthetic Git transport only. Never call the real GitHub or Cloudflare APIs.
async function withStorageMailbox(exercise) {
  const requestPath = 'pi-node/storage-consent-request.json';
  const grantPath = 'pi-node/storage-consent-signed-approval.json';
  const files = new Map();
  const writes = [];
  let failPath = null;
  const original = globalThis.fetch;
  const blob = raw => createHash('sha1').update(
    Buffer.concat([Buffer.from('blob '+Buffer.byteLength(raw)),Buffer.from([0]),Buffer.from(raw)])
  ).digest('hex');
  function seed(path,doc) {
    const raw=canonicalPiJson(doc);
    files.set(path,{sha:blob(raw),raw});
  }
  globalThis.fetch=async (url,opts={})=>{
    const u=new URL(url);
    const prefix='/repos/XoticHaze/CommandCenter-gate-control/contents/';
    assert.equal(u.origin,'https://api.github.com');
    assert.ok(u.pathname.startsWith(prefix));
    const path=u.pathname.slice(prefix.length);
    assert.ok([requestPath,grantPath].includes(path));
    const old=files.get(path);
    if(opts.method==='PUT'){
      const body=JSON.parse(opts.body);
      assert.equal(body.branch,'pi-node-inbox');
      writes.push(path);
      if(failPath===path){failPath=null;return new Response('',{status:409});}
      if((old && body.sha!==old.sha)||(!old && body.sha!==undefined))
        return new Response('',{status:409});
      const raw=Buffer.from(body.content,'base64').toString('utf8');
      const next={sha:blob(raw),raw};
      files.set(path,next);
      return new Response(JSON.stringify({content:{sha:next.sha},commit:{sha:'f'.repeat(40)}}),{status:200});
    }
    assert.ok(['pi-node-inbox','f'.repeat(40)].includes(u.searchParams.get('ref')));
    return old ? new Response(JSON.stringify({
      sha:old.sha,encoding:'base64',content:Buffer.from(old.raw).toString('base64'),
    }),{status:200}) : new Response('',{status:404});
  };
  try {
    await exercise({files,writes,seed,requestPath,grantPath,
      failOnce:path=>{failPath=path;}});
  } finally { globalThis.fetch=original; }
}
function syntheticStorageGrant(approval) {
  return {...approval,key_id:'ccpi-owner-bootstrap-ed25519-v1',
    signature_b64:Buffer.alloc(64,7).toString('base64')};
}
const mailboxEnv={PI_OWNER_QUEUE_GITHUB_TOKEN:'offline-fixture-not-a-live-token'};

test('history grant publication verifies approval-first order and same-ID readback',async()=>{
  const [req,approval]=sample();
  const signed=syntheticStorageGrant(approval);
  await withStorageMailbox(async ({files,writes,requestPath,grantPath})=>{
    const out=await publishPiStorageConsentGrant(mailboxEnv,req,signed);
    assert.deepEqual(writes,[grantPath,requestPath]);
    assert.equal(out.signed_grant_blob_sha,files.get(grantPath).sha);
    assert.equal(out.request_blob_sha,files.get(requestPath).sha);
    assert.equal(out.root_receipt_verified,false);
    assert.equal(out.maintenance_batch_verified,false);
    const recovered=await publishPiStorageConsentGrant(mailboxEnv,req,signed);
    assert.equal(recovered.recovered_exact_same_id,true);
    assert.deepEqual(writes,[grantPath,requestPath]);
  });
});
test('history mailbox recovers interrupted approval-first write without resigning',async()=>{
  const [req,approval]=sample();
  const signed=syntheticStorageGrant(approval);
  await withStorageMailbox(async ({files,writes,requestPath,grantPath,failOnce})=>{
    failOnce(requestPath);
    await assert.rejects(publishPiStorageConsentGrant(mailboxEnv,req,signed),
      /pi_owner_private_queue_write_failed/);
    assert.ok(files.has(grantPath));
    assert.equal(files.has(requestPath),false);
    const recovered=await publishPiStorageConsentGrant(mailboxEnv,req,signed);
    assert.equal(recovered.recovered_exact_same_id,true);
    assert.deepEqual(writes,[grantPath,requestPath,requestPath]);
  });
});
test('history mailbox refuses live foreign request and orphan same-ID request',async()=>{
  const [req,approval]=sample();
  const signed=syntheticStorageGrant(approval);
  for(const orphan of [false,true]){
    await withStorageMailbox(async ({seed,writes,requestPath})=>{
      seed(requestPath,orphan?req:{...req,request_id:'history-other-active-fixture'});
      await assert.rejects(publishPiStorageConsentGrant(mailboxEnv,req,signed),
        /pi_owner_history_storage_queue_occupied_or_replay/);
      assert.deepEqual(writes,[]);
    });
  }
});
test('history mailbox grant CAS failure never publishes executable request',async()=>{
  const [req,approval]=sample();
  await withStorageMailbox(async ({writes,files,requestPath,grantPath,failOnce})=>{
    failOnce(grantPath);
    await assert.rejects(publishPiStorageConsentGrant(mailboxEnv,req,syntheticStorageGrant(approval)),
      /pi_owner_private_queue_write_failed/);
    assert.deepEqual(writes,[grantPath]);
    assert.equal(files.has(requestPath),false);
  });
});

 
test("private signer maintenance readback reports exact trust without key, token or mutation",async()=>{
  const fingerprint="a".repeat(64);
  const calls=[];
  const env={PI_OWNER_ENROLLED_PUB_SHA256:fingerprint,PI_OWNER_QUEUE_GITHUB_TOKEN:"fixture-secret-not-exported",
    PI_OWNER_SIGNER_ENABLED:"1",PI_OWNER_NORMAL_RELEASE_ENABLED:"1",
    PI_OWNER_APPROVER:{idFromName:x=>x,get:()=>({fetch:async req=>{
      calls.push([req.method,new URL(req.url).pathname]);
      return new Response(JSON.stringify({initialized:true,enrolled:true,public_key_sha256:fingerprint,
        public_key_pem:"fixture-public-pem-not-exported",independent_release_issuer_configured:false}));
    }})}};
  const readback=new PiSignerMaintenanceReadback({},env);
  const out=await readback.inspect();
  assert.equal(out.schema,"commandcenter.neutral.pi_signer_runtime_identity.v1");
  assert.equal(out.root_public_key_matches_enrolled_pin,true);
  assert.equal(out.queue_configured,true);
  assert.equal(out.root_authority_granted,false);
  assert.equal(out.public_ingress_authorized,false);
  assert.equal(out.secret_material_included,false);
  assert.equal(out.first_issue_enabled,false);
  assert.equal(out.root_enroll_enabled,false);
  assert.equal(JSON.stringify(out).includes("fixture"),false);
  assert.deepEqual(calls,[["GET","/status"]]);
  assert.equal((await readback.fetch()).status,404);
  assert.equal((await new PiSignerMaintenanceReadback({}, {...env,PI_OWNER_ENROLLED_PUB_SHA256:"b".repeat(64)}).inspect()).root_public_key_matches_enrolled_pin,false);
});

test('standing is an explicit signed action; dispatch expiry still enforced',async()=>{
  const now=Date.now();
  const [req,grant]=sample(now);
  const standing='pi.storage.maintenance_consent.apply_standing';
  req.action=standing;
  await assert.rejects(validatePiHistoryStorageConsent(grant,req,now),/scope_mismatch/);
  grant.action=standing;
  assert.equal((await validatePiHistoryStorageConsent(grant,req,now)).request_id,req.request_id);
  await assert.rejects(validatePiHistoryStorageConsent(grant,req,now+3600001),/expired_or_overlong/);
  await assert.rejects(validatePiHistoryStorageConsent({...grant,mode:'UNTIL_REVOKED'},req,now),Error);
});

test('standing projection distinguishes dispatch expiry and verified grant from batch',async()=>{
  const id='ccpi-history-standing-fixture',receipt={
    schema:'commandcenter.pi.history_storage_consent_result.v1',
    node_id:'cc-pi4',request_id:id,
    action:'pi.storage.maintenance_consent.apply_standing',
    release_id:'rf20bfd283e35',helper_git_blob:HELPER,
    scope:'LOSSLESS_IDENTICAL_27A_27B_ONLY',
    expires_at:'2026-11-26T15:00:00+00:00',
    status:'passed',code:'STANDING_CONSENT_ROOT_READBACK_VERIFIED',
    request_sha256:'a'.repeat(64),signed_grant_sha256:'b'.repeat(64),
    read_only:false,broker_mutation_attempted:false,gateway_mutation_attempted:false,
    unique_content_deleted:false,replay_allowed:false,
    started_at:'2026-11-26T14:10:00+00:00',finished_at:'2026-11-26T14:10:01+00:00',
  };
  const original=globalThis.fetch;
  globalThis.fetch=async()=>new Response(JSON.stringify({
    sha:'c'.repeat(40),encoding:'base64',
    content:Buffer.from(JSON.stringify(receipt)).toString('base64'),
    size:Buffer.byteLength(JSON.stringify(receipt)),
  }),{status:200,headers:{'content-type':'application/json'}});
  try {
    const env={PI_OWNER_QUEUE_GITHUB_TOKEN:'x'.repeat(32)};
    const projected=await readPiStorageConsentReceipt(env,id);
    assert.equal(projected.authorization_mode,'UNTIL_REVOKED_OR_POLICY_DRIFT');
    assert.equal(projected.dispatch_expires_at,receipt.expires_at);
    assert.equal(projected.maintenance_batch_verified,false);
    receipt.code='CONSENT_ROOT_READBACK_VERIFIED';
    await assert.rejects(readPiStorageConsentReceipt(env,id),/identity_invalid/);
  } finally {globalThis.fetch=original}
});
