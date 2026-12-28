// Real source-level integration of the existing Cloudflare maintainer with
// synthetic external API responses. No Cloudflare credentials, deployment,
// Worker mutation, independent maintenance signatures, or private input.
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { createHash, webcrypto } from 'node:crypto';
if (!globalThis.crypto) globalThis.crypto=webcrypto;
const sha=x=>createHash('sha256').update(x).digest('hex');
const sourcePath='cloudflare/reference-release-maintainer/src/index.js';
const source=fs.readFileSync(sourcePath,'utf8');
assert.ok(source.includes('import { WorkerEntrypoint } from "cloudflare:workers";'));
const code=source.replace('import { WorkerEntrypoint } from "cloudflare:workers";',
  'class WorkerEntrypoint {}')+'\nexport { maintainManifest };';
const module=await import('data:text/javascript;base64,'+Buffer.from(code).toString('base64'));
const {maintainManifest}=module;
const brokerSource='cloudflare/reference-release-broker/src/';
const sourceFiles=['index.js','intent.js','ticket.js','placement.js','signer_vault.js'];
const bodies=Object.fromEntries(sourceFiles.map(x=>[x,
  fs.readFileSync(brokerSource+x,'utf8')]));
const hashes=Object.fromEntries(sourceFiles.map(x=>[x,sha(bodies[x])]));
const canonical=x=>JSON.stringify(Object.fromEntries(Object.entries(x).sort(([a],[b])=>a<b?-1:a>b?1:0)));
const candidate='9cc2ab27dac66147e432703eec0281254379b62b';
const old='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const newer='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const other='cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const liveKeyPair=await webcrypto.subtle.generateKey(
  {name:'ECDSA',namedCurve:'P-256'},true,['sign','verify']);
const livePoint=Buffer.from(await webcrypto.subtle.exportKey('raw',liveKeyPair.publicKey));
const keyId='sha256:'+sha(livePoint);
const keyPublicB64=livePoint.toString('base64');
const swappedKeyPair=await webcrypto.subtle.generateKey(
  {name:'ECDSA',namedCurve:'P-256'},true,['sign','verify']);
const swappedPoint=Buffer.from(await webcrypto.subtle.exportKey('raw',swappedKeyPair.publicKey));
const swappedPublicB64=swappedPoint.toString('base64');
const baseManifest={
  schema:'reference-release-maintenance-v1',
  issuer:'private-maintenance-authority-v1',
  maintenance_id:'synthetic-maint-0123456789abcdef',
  target_worker:'reference-release-broker-v1',
  candidate_source_sha:candidate,
  files:hashes,candidate_package_sha256:sha(canonical(hashes)),
  expected_current_version:old,rollback_version:old,
  expected_broker_key_id:keyId,
  not_before:100,expires_at:200
};
const account='b33595eb85f346b0d1bf201810b4499a';
const cf='https://api.cloudflare.com/client/v4/accounts/'+account;
const target='/workers/scripts/reference-release-broker-v1';
const workerId='0123456789abcdef0123456789abcdef';
const betaWorker='/workers/workers/reference-release-broker-v1';
const betaVersions='/workers/workers/'+workerId+'/versions?deploy=false';
const deployedVersion='/workers/workers/'+workerId+'/versions/'+old;
const origin='https://reference-release-broker-v1.shared-compute-neutral-authorization.workers.dev';
const oldHarness='1'.repeat(40), newHarness='2'.repeat(40);
const harnessPrefix='XoticHaze/research-compute-public-/.github/workflows/secure-compute-harness-v1.yml@';
const harnessConfig=JSON.stringify({name:'reference-release-broker-v1',vars:{
  ALLOWED_JOB_WORKFLOW_SHA:newHarness,ALLOWED_JOB_WORKFLOW_REF:harnessPrefix+newHarness,
  MAX_ADMISSION_SECONDS:'300',MAX_INTENT_SECONDS:'259200'}});
const harnessAlignment={from_sha:oldHarness,to_sha:newHarness,config_sha256:sha(harnessConfig)};

function fake(overrides={}){
  const state={
    active:old,consumed:false,consumes:0,events:[],uploads:0,promotions:[],rawReads:0,
    privateKeyRead:false, wrongBinding:false,...overrides,
  };
  const env={
    CLOUDFLARE_ACCOUNT_ID:state.overrideAccount||account,
    BROKER_PUBLIC_ORIGIN:origin,
    MAINTENANCE_AUTHORITY:{
      verifyManifest:async wrapper=>{
        state.events.push('authority_verify');
        return structuredClone(wrapper);
      }
    },
    BROKER_EDITOR_TOKEN:{
      get:async()=>{
        state.events.push('token_get');
        return state.noToken?null:'synthetic-scoped-editor-not-a-credential';
      }
    },
    MAINTENANCE_LEDGER:{
      idFromName:id=>id,
      get:()=>({fetch:async (_url,init)=>{
        assert.equal(init.method,'POST');
        state.events.push('consume');
        state.consumes++;
        if(state.consumed) return new Response('{}',{status:409});
        state.consumed=true;
        return new Response('{"ok":true}',{status:200});
      }})
    }
  };
  globalThis.fetch=async (url,init={})=>{
    const u=String(url),method=init.method||'GET';
    if(u.startsWith('https://raw.githubusercontent.com/')){
      state.events.push('candidate_read');
      state.rawReads++;
      if(u.endsWith('/cloudflare/reference-release-broker/wrangler.jsonc')) {
        assert.ok(u.includes('/'+candidate+'/'));
        return new Response(state.badHarnessConfig ? harnessConfig.replace(newHarness,'3'.repeat(40)) : harnessConfig);
      }
      const name=sourceFiles.find(n=>u.endsWith('/'+n));
      assert.ok(name,'unexpected candidate file');
      assert.ok(u.includes('/'+candidate+'/'),'candidate must be SHA pinned');
      return new Response(state.badSource&&name==='ticket.js'?'wrong source':bodies[name],{status:200});
    }
    if(u===cf+betaWorker&&method==='GET'){
      state.events.push('worker_identity_read');
      return Response.json({success:true,result:{
        id:state.mismatchedWorkerId?'not-a-worker-id':workerId,
        name:state.mismatchedWorkerName?'unrelated-worker':"reference-release-broker-v1",
      }});
    }
    if(u===cf+target+'/deployments'&&method==='GET'){
      state.events.push('active_read');
      state.activeReads=(state.activeReads||0)+1;
      if((state.raceBeforeUpload&&state.activeReads===2)
          || (state.raceBeforePromotion&&state.activeReads===3)){
        state.active=other;
      }
      return Response.json({success:true,result:{deployments:[
        {versions:[{version_id:state.active,percentage:100}]}
      ]}});
    }
    if(u===cf+deployedVersion&&method==='GET'){
      state.events.push('active_binding_read');
      const base=[
        {name:'AUTHORITY_PUBLIC_B64',type:'secret_text'},
        {name:'GRANT_LEDGER',type:'durable_object_namespace',class_name:state.badLedger?'WrongLedger':'GrantLedger',namespace_id:'synthetic-ledger'},
        {name:'ALLOWED_JOB_WORKFLOW_REF',type:'plain_text',text:harnessPrefix+(state.wrongHarness?'3'.repeat(40):oldHarness)},
        {name:'ALLOWED_JOB_WORKFLOW_SHA',type:'plain_text',text:state.wrongHarness?'3'.repeat(40):oldHarness},
        {name:'MAX_ADMISSION_SECONDS',type:'plain_text',text:'300'},
        {name:'MAX_INTENT_SECONDS',type:'plain_text',text:'259200'},
      ];
      if(state.missingLedger) {
        base.splice(base.findIndex(x=>x.name==='GRANT_LEDGER'),1);
      }
      if(state.vaultMode) {
        base.push({name:'BROKER_SIGNER_VAULT',type:'durable_object_namespace',
          class_name:state.badVault?'OtherVault':'BrokerSignerVault',namespace_id:'synthetic-vault'});
        base.push({name:'BROKER_SIGNER_MODE',type:'plain_text',text:'vault-v1'});
        if(state.bothSigners)base.push({name:'BROKER_SIGNING_PRIVATE_JWK',type:'secret_text'});
        if(state.initialApprovalPresent) {
          base.push({name:'BROKER_FIRST_SEAL_APPROVAL_ID',type:'secret_text'});
          base.push({name:'BROKER_FIRST_SEAL_APPROVAL_NOT_AFTER',type:'secret_text'});
        }
      } else {
        base.push({name:'BROKER_SIGNING_PRIVATE_JWK',type:'secret_text'});
      }
      return Response.json({success:true,result:{id:old,bindings:base}});
    }
    if(u===cf+'/workers/workers/'+workerId+'/versions/'+newer&&method==='GET'){
      const observed=state.wrongUploadedHarness?oldHarness:newHarness;
      return Response.json({success:true,result:{id:newer,bindings:[
        {name:'ALLOWED_JOB_WORKFLOW_REF',type:'plain_text',text:harnessPrefix+observed},
        {name:'ALLOWED_JOB_WORKFLOW_SHA',type:'plain_text',text:observed},
        {name:'GRANT_LEDGER',type:'durable_object_namespace',class_name:'GrantLedger',namespace_id:state.wrongUploadedNamespace?'other-ledger':'synthetic-ledger'},
        {name:'BROKER_SIGNER_VAULT',type:'durable_object_namespace',class_name:'BrokerSignerVault',namespace_id:'synthetic-vault'},
        {name:'AUTHORITY_PUBLIC_B64',type:'secret_text'},
        {name:'MAX_ADMISSION_SECONDS',type:'plain_text',text:'300'},
        {name:'MAX_INTENT_SECONDS',type:'plain_text',text:'259200'},
        {name:'BROKER_SIGNER_MODE',type:'plain_text',text:'vault-v1'}
      ]}});
    }
    if(u===cf+betaVersions&&method==='POST'){
      state.events.push('upload');
      state.uploads++;
      assert.equal(typeof init.body,'string','beta Worker API requires JSON modules');
      const metadata=JSON.parse(init.body);
      assert.equal(metadata.main_module,'index.js');
      const expected=state.vaultMode?[
        'BROKER_SIGNER_VAULT','BROKER_SIGNER_MODE','AUTHORITY_PUBLIC_B64','GRANT_LEDGER',
        'ALLOWED_JOB_WORKFLOW_REF','ALLOWED_JOB_WORKFLOW_SHA',
        'MAX_ADMISSION_SECONDS','MAX_INTENT_SECONDS'
      ]:[
        'BROKER_SIGNING_PRIVATE_JWK','AUTHORITY_PUBLIC_B64','GRANT_LEDGER',
        'ALLOWED_JOB_WORKFLOW_REF','ALLOWED_JOB_WORKFLOW_SHA',
        'MAX_ADMISSION_SECONDS','MAX_INTENT_SECONDS'
      ];
      assert.equal(metadata.bindings.length,expected.length);
      assert.deepEqual(metadata.bindings.map(x=>x.name).sort(),expected.sort());
      assert.equal(!!metadata.exports.BrokerSignerVault,!!state.vaultMode);
      assert.ok(!metadata.bindings.some(x=>x.name.startsWith('BROKER_FIRST_SEAL_APPROVAL')));
      if(state.expectAlignment) {
        assert.deepEqual(metadata.bindings.filter(x=>x.type==='plain_text').sort((a,b)=>a.name.localeCompare(b.name)),[
          {name:'ALLOWED_JOB_WORKFLOW_REF',type:'plain_text',text:harnessPrefix+newHarness},
          {name:'ALLOWED_JOB_WORKFLOW_SHA',type:'plain_text',text:newHarness}
        ]);
        assert.ok(metadata.bindings.filter(x=>!x.name.startsWith('ALLOWED_JOB_WORKFLOW_'))
          .every(x=>x.type==='inherit'&&x.version_id===old));
      } else assert.ok(metadata.bindings.every(x=>x.type==='inherit'&&x.version_id===old));
      assert.equal(metadata.annotations['workers/tag'],candidate);
      assert.equal(metadata.annotations['workers/commit_sha'],undefined);
      assert.deepEqual(metadata.modules.map(x=>x.name),sourceFiles);
      for(const mod of metadata.modules){
        assert.equal(mod.content_type,'application/javascript+module');
        assert.equal(Buffer.from(mod.content_base64,'base64').toString('utf8'),bodies[mod.name]);
      }
      return state.uploadFailure?
        Response.json({success:false},{status:403}):
        Response.json({success:true,result:{id:newer}});
    }
    if(u===cf+target+'/deployments'&&method==='POST'){
      const request=JSON.parse(init.body);
      const version=request.versions[0].version_id;
      state.events.push('deploy_'+version);
      state.promotions.push(version);
      if(version===newer){
        if(state.promoteUnexpected)state.active=other;
        else if(!state.promotionNoMutation)state.active=newer;
        return state.promotionHttpFailure?
          Response.json({success:false},{status:500}):
          Response.json({success:true});
      }
      assert.equal(version,old,'rollback must target exact prior version');
      if(state.rollbackFails)return Response.json({success:false},{status:503});
      state.active=old;
      return Response.json({success:true});
    }
    if(u===origin+'/healthz'){
      state.events.push('health_read');
      return state.postdeployUnhealthy?
        Response.json({ok:false},{status:503}):
        Response.json({ok:true});
    }
    if(u===origin+'/v1/public-key'){
      state.events.push('key_read');
      return Response.json({
        key_id:state.forgedKeyId?'sha256:'+'f'.repeat(64):keyId,
        public_b64:state.swappedKeyMaterial?swappedPublicB64:keyPublicB64,
      });
    }
    throw Error('unexpected_network_target');
  };
  return {env,state};
}
// Owner-authorized vault maintenance keeps the DO and automatically retires
// first-issue approval instead of requiring an extra manual release.
{
  const {env,state}=fake({vaultMode:true,initialApprovalPresent:true});
  const result=await maintainManifest(structuredClone(baseManifest),env);
  assert.equal(result.status,200);
  assert.equal(state.uploads,1);
  assert.equal(state.active,newer);
}
async function reject(label,opts,expected){
  const {env,state}=fake(opts);
  let code='';
  try{await maintainManifest(structuredClone(baseManifest),env);}
  catch(e){code=String(e.message);}
  assert.equal(code,expected,label);
  return state;
}
// Missing/changed signer or GrantLedger bindings must stop BEFORE spending
// the independent signed maintenance manifest.
for(const [label,opts,expected] of [
  ['vault_class_swapped',{vaultMode:true,badVault:true},'vault_binding_identity_unverified'],
  ['both_signers',{vaultMode:true,bothSigners:true},'active_broker_signer_ambiguous'],
  ['grant_ledger_missing',{missingLedger:true},'active_broker_required_binding_missing'],
  ['grant_ledger_class_swapped',{badLedger:true},'grant_ledger_identity_unverified'],
]){
  const {env,state}=fake(opts);
  let failure;
  try {await maintainManifest(structuredClone(baseManifest),env);}
  catch(e){failure=e.message;}
  assert.equal(failure,expected,label);
  assert.equal(state.consumes,0);
  assert.equal(state.uploads,0);
}
let checks=0;
{
  const {env,state}=fake();
  const response=await maintainManifest(structuredClone(baseManifest),env);
  assert.equal(response.status,200);
  const result=await response.json();
  assert.equal(result.ok,true);
  assert.equal(result.deployed_version,newer);
  assert.equal(result.previous_version,old);
  assert.equal(result.rollback_performed,false);
  assert.equal(result.secret_material_included,false);
  assert.equal(state.consumes,1);
  assert.equal(state.uploads,1);
  assert.equal(state.active,newer);
  assert.deepEqual(state.promotions,[newer]);
  assert.ok(state.events.indexOf('worker_identity_read')<state.events.indexOf('consume'));
  assert.ok(state.events.indexOf('candidate_read')<state.events.indexOf('consume'));
  assert.ok(state.events.indexOf('token_get')<state.events.indexOf('consume'));
  assert.ok(state.events.indexOf('active_read')<state.events.indexOf('consume'));
  checks++;
}
{
  const s=await reject('no_editor_token',{noToken:true},'broker_editor_token_unavailable');
  assert.equal(s.consumes,0);assert.equal(s.uploads,0);checks++;
}
{
  const s=await reject('stale_version',{active:other},'current_version_mismatch');
  assert.equal(s.consumes,0);assert.equal(s.uploads,0);checks++;
}
for(const scenario of [
  {label:'wrong_broker_name',opts:{mismatchedWorkerName:true}},
  {label:'invalid_worker_id',opts:{mismatchedWorkerId:true}},
]){
  const s=await reject(scenario.label,scenario.opts,'broker_worker_identity_unverified');
  assert.equal(s.consumes,0);
  assert.equal(s.uploads,0);
  checks++;
}
{
  const s=await reject('incorrect_candidate_hash',{badSource:true},'candidate_file_hash_rejected_ticket.js');
  assert.equal(s.consumes,0);assert.equal(s.uploads,0);checks++;
}
{
  const s=await reject('already_consumed',{consumed:true},'maintenance_replay_rejected');
  assert.equal(s.consumes,1);assert.equal(s.uploads,0);checks++;
}
{
  const s=await reject('upload_does_not_promote',{uploadFailure:true},'version_upload_rejected_403');
  assert.equal(s.consumes,1);assert.equal(s.active,old);assert.equal(s.promotions.length,0);checks++;
}
{
  const s=await reject('promotion_remote_commits_but_http_fails',{promotionHttpFailure:true},'deployment_create_rejected_500');
  assert.deepEqual(s.promotions,[newer,old]);
  assert.equal(s.active,old);assert.equal(s.consumes,1);checks++;
}
{
  const s=await reject('postdeploy_unhealthy_rollback_preseal',{postdeployUnhealthy:true},'postdeploy_health_rejected');
  assert.deepEqual(s.promotions,[newer,old]);
  assert.equal(s.active,old);assert.equal(s.consumes,1);checks++;
}
{
  const s=await reject('postdeploy_substituted_public_point_rollback',
                       {swappedKeyMaterial:true},'postdeploy_key_mismatch');
  assert.deepEqual(s.promotions,[newer,old]);
  assert.equal(s.active,old);
  assert.equal(s.consumes,1);checks++;
}
{
  const s=await reject('failed_promote_without_remote_mutation',{promotionHttpFailure:true,promotionNoMutation:true},'deployment_create_rejected_500');
  assert.deepEqual(s.promotions,[newer]);assert.equal(s.active,old);checks++;
}
{
  const s=await reject('unexpected_concurrent_version_never_clobbered',{promotionHttpFailure:true,promoteUnexpected:true},'maintenance_unexpected_active_version');
  assert.deepEqual(s.promotions,[newer]);assert.equal(s.active,other);checks++;
}
{
  const s=await reject('rollback_fails_closed',{promotionHttpFailure:true,rollbackFails:true},'maintenance_failed_and_rollback_failed');
  assert.deepEqual(s.promotions,[newer,old]);assert.equal(s.active,newer);checks++;
}
{
  const s=await reject('raced_after_preflight_before_upload',
                       {raceBeforeUpload:true},'preupload_version_mismatch');
  assert.equal(s.consumes,1);assert.equal(s.uploads,0);
  assert.equal(s.active,other);assert.equal(s.promotions.length,0);checks++;
}
{
  const s=await reject('raced_after_upload_before_promotion',
                       {raceBeforePromotion:true},'prepromotion_version_mismatch');
  assert.equal(s.consumes,1);assert.equal(s.uploads,1);
  assert.equal(s.active,other);assert.equal(s.promotions.length,0);checks++;
}
{
  const s=await reject('original_account_must_not_receive_maintenance',{
    overrideAccount:'ce43cd7b917d98a4bb4866d30eed99c0',
  },'neutral_cloudflare_account_mismatch');
  assert.equal(s.consumes,0);assert.equal(s.rawReads,0);
  assert.equal(s.events.includes('token_get'),false);checks++;
}
{
  const s=await reject('other_account_even_with_editor_must_not_receive_maintenance',{
    overrideAccount:'ffffffffffffffffffffffffffffffff',
  },'neutral_cloudflare_account_mismatch');
  assert.equal(s.consumes,0);assert.equal(s.rawReads,0);
  assert.equal(s.events.includes('token_get'),false);checks++;
}
{
  const {env,state}=fake({
    overrideAccount:'ce43cd7b917d98a4bb4866d30eed99c0',
  });
  const maintainer=new module.default();
  maintainer.env=env;
  let rejected=false;
  try{await maintainer.brokerState();}
  catch(e){rejected=e.message==='neutral_cloudflare_account_mismatch';}
  assert.equal(rejected,true,'read-only broker state must reject stale account');
  assert.equal(state.events.includes('token_get'),false);checks++;
}
// Full independent authority-side MAINTENANCE signature integration. Unlike
// the transport mocks above, this path uses the ACTUAL Cloudflare authority
// Durable Object crypto source and independently verifies its signed manifest.
const authSource=fs.readFileSync('cloudflare/reference-maintenance-authority/src/index.js','utf8');
assert.ok(authSource.includes('import { WorkerEntrypoint } from "cloudflare:workers";'));
// The source-only Cloudflare Worker now imports a sibling PVE grant module.
// The CI harness loads the Worker via data:, where relative imports cannot
// resolve. Replace ONLY the relative import with the exact checked-out
// sibling's absolute data URL. Production Worker imports are unchanged.
const pveGrantSource=fs.readFileSync(
  'cloudflare/reference-maintenance-authority/src/pve7-grant.mjs','utf8');
const pveGrantUrl='data:text/javascript;base64,'+
  Buffer.from(pveGrantSource).toString('base64');
const authCode=authSource.replace(
  'import { WorkerEntrypoint } from "cloudflare:workers";','class WorkerEntrypoint {}'
).replace('from "./pve7-grant.mjs"',
  'from "'+pveGrantUrl+'"');
assert.ok(!authCode.includes('from "./pve7-grant.mjs"'),
  'sibling PVE module must be resolved for in-memory CI loading');
const authModule=await import('data:text/javascript;base64,'+
  Buffer.from(authCode).toString('base64'));
const authStorage=new Map();
const authState=new authModule.AuthorityState({
  blockConcurrencyWhile:fn=>Promise.resolve().then(fn),
  storage:{
    get:async key=>authStorage.get(key),
    put:async (key,value)=>authStorage.set(key,value),
  },
});
const authEnv={
  AUTHORITY_STATE:{
    idFromName:name=>name,
    get:()=>({fetch:(url,init)=>authState.fetch(new Request(url,init))}),
  },
  BROKER_PUBLIC_ORIGIN:origin,
};
const actualAuthority=new authModule.default();
actualAuthority.env=authEnv;
const authInput={
  candidate_source_sha:candidate,
  expected_current_version:old,
  expected_broker_key_id:keyId,
};
{
  const {env,state}=fake();
  env.MAINTENANCE_AUTHORITY={
    verifyManifest:wrapper=>actualAuthority.verifyManifest(wrapper),
  };
  const signed=await actualAuthority.authorize(authInput);
  assert.deepEqual(Object.keys(signed).sort(),
    ['payload_b64','signature_b64','signer_key_id','signature_format'].sort());
  assert.equal(signed.signature_format,'ecdsa-p256-sha256-p1363');
  const verified=await actualAuthority.verifyManifest(signed);
  assert.equal(verified.expected_current_version,old);
  assert.equal(verified.expected_broker_key_id,keyId);
  assert.equal(verified.candidate_source_sha,candidate);
  assert.equal(verified.rollback_version,old);
  const response=await maintainManifest(signed,env);
  assert.equal(response.status,200);
  const result=await response.json();
  assert.equal(result.ok,true);
  assert.equal(result.secret_material_included,false);
  assert.equal(state.active,newer);
  assert.equal(state.consumes,1);
  checks++;
  console.log('REFERENCE_INDEPENDENT_MAINTENANCE_AUTHORITY_SIGNED_MANIFEST_CONSUMED_PASS=1');
}
{
  const {env,state}=fake();
  env.MAINTENANCE_AUTHORITY={
    verifyManifest:wrapper=>actualAuthority.verifyManifest(wrapper),
  };
  const signed=await actualAuthority.authorize(authInput);
  signed.signature_b64=Buffer.alloc(64).toString('base64');
  let rejected=false;
  try{await maintainManifest(signed,env);}
  catch(e){rejected=/maintenance_signature_rejected|maintenance_manifest_rejected/.test(String(e.message));}
  assert.equal(rejected,true,'tampered independently signed approval not denied');
  assert.equal(state.consumes,0);
  assert.equal(state.events.includes('token_get'),false);
  checks++;
  console.log('REFERENCE_INDEPENDENT_MAINTENANCE_SIGNATURE_TAMPER_REJECT_PASS=1');
}
{
  let denied=false;
  try{await actualAuthority.authorize({...authInput,expected_broker_key_id:'sha256:'+'9'.repeat(64)});}
  catch(e){denied=e.message==='broker_public_key_mismatch';}
  assert.equal(denied,true,'independent authority must check live broker key before signing');
  checks++;
}
{
  const {env,state}=fake({swappedKeyMaterial:true});
  let denied=false;
  try{await actualAuthority.authorize(authInput);}
  catch(e){denied=e.message==='broker_public_key_mismatch';}
  assert.equal(denied,true,'authority must deny substituted public point even when key ID label matches');
  assert.equal(state.events.includes('token_get'),false);
  assert.equal(state.consumes,0);checks++;
}
assert.equal(checks,23);
// Exact source-bound owner policy, real authority signature, and maintainer
// pre/post-upload predecessor checks; all provider responses are synthetic.
{
  const {env,state}=fake({vaultMode:true,expectAlignment:true});
  env.MAINTENANCE_AUTHORITY={verifyManifest:wrapper=>actualAuthority.verifyManifest(wrapper)};
  Object.assign(authEnv,{APPROVED_BROKER_SOURCE_SHA:candidate,
    APPROVED_HARNESS_FROM_SHA:oldHarness,APPROVED_HARNESS_TO_SHA:newHarness});
  const signed=await actualAuthority.authorize(authInput);
  const verified=await actualAuthority.verifyManifest(signed);
  assert.deepEqual(verified.harness_alignment,harnessAlignment);
  const result=await (await maintainManifest(signed,env)).json();
  assert.equal(result.harness_sha,newHarness);
  assert.equal(state.active,newer);
  assert.equal(state.consumes,1);
  authEnv.APPROVED_BROKER_SOURCE_SHA='4'.repeat(40);
  await assert.rejects(()=>actualAuthority.authorize(authInput),/harness_alignment_owner_pin_rejected/);
  delete authEnv.APPROVED_BROKER_SOURCE_SHA;
  delete authEnv.APPROVED_HARNESS_FROM_SHA;
  delete authEnv.APPROVED_HARNESS_TO_SHA;
}
for(const [options,alignment,reason,consumes] of [
  [{vaultMode:true,wrongHarness:true},harnessAlignment,/harness_alignment_live_predecessor_rejected/,0],
  [{vaultMode:false},harnessAlignment,/harness_alignment_live_predecessor_rejected/,0],
  [{vaultMode:true,badHarnessConfig:true},harnessAlignment,/harness_config_rejected/,0],
  [{vaultMode:true},{...harnessAlignment,config_sha256:'a'.repeat(64)},/harness_alignment_config_digest_rejected/,0],
  [{vaultMode:true,expectAlignment:true,wrongUploadedHarness:true},harnessAlignment,/harness_alignment_uploaded_version_rejected/,1],
  [{vaultMode:true,expectAlignment:true,wrongUploadedNamespace:true},harnessAlignment,/harness_alignment_uploaded_binding_identity_rejected/,1],
]) {
  const {env,state}=fake(options);
  await assert.rejects(()=>maintainManifest({...baseManifest,harness_alignment:alignment},env),reason);
  assert.equal(state.consumes,consumes);
  assert.deepEqual(state.promotions,[]);
}
console.log('REFERENCE_HARNESS_ALIGNMENT_SYNTHETIC_CHECKS_PASS=8');
console.log('REFERENCE_MAINTAINER_ACTUAL_SOURCE_PREFLIGHT_AND_ROLLBACK_PASS='+checks);
console.log('REFERENCE_MAINTAINER_PUBLIC_CI_SYNTHETIC_ONLY=1');


// Exercise the ACTUAL authority Worker -> Durable Object PVE signing branch,
// not just the pure grant module. Earlier source-only tests could pass despite
// a missing import for the envelope schema/algorithm in this branch. Ephemeral
// local P-256 key only, no Cloudflare API/production grant/deployment.
{
  const pve = await import(pveGrantUrl);
  const publicInfo = await actualAuthority.publicKey();
  const now = Date.now();
  const owner = {
    PVE7_RELEASE_SIGNING_ENABLED:'1',
    PVE7_APPROVED_SOURCE_SHA:pve.PVE7_SOURCE,
    PVE7_OWNER_APPROVAL_SHA256:'a'.repeat(64),
    PVE7_EXPECTED_AUTHORITY_KEY_ID:publicInfo.key_id,
    PVE7_RELEASE_ID:'pve7-ci-single-release',
    PVE7_REQUEST_ID:'pve7-ci-single-request',
    PVE7_NOT_BEFORE:new Date(now-5000).toISOString(),
    PVE7_EXPIRES_AT:new Date(now+600000).toISOString()
  };
  Object.assign(authEnv,owner);
  authState.env=authEnv;
  let transactions=0;
  authState.state.storage.transaction=async fn=>{
    transactions++;
    return fn({
      get:key=>authStorage.get(key),
      put:(key,value)=>authStorage.set(key,value)
    });
  };
  const issued=await actualAuthority.issuePve7ApprovedGrant();
  assert.equal(issued.schema,pve.PVE7_ENVELOPE);
  assert.equal(issued.signature_format,pve.PVE7_SIG_FORMAT);
  assert.equal(issued.signer_key_id,publicInfo.key_id);
  assert.equal(issued.grant.source_sha,pve.PVE7_SOURCE);
  assert.equal(issued.grant.operation,pve.PVE7_SCOPE);
  assert.deepEqual(issued.grant.files,pve.PVE7_FILES);
  const point=Buffer.from(publicInfo.public_b64,'base64');
  const key=await webcrypto.subtle.importKey('raw',point,
    {name:'ECDSA',namedCurve:'P-256'},false,['verify']);
  assert.equal(await webcrypto.subtle.verify(
    {name:'ECDSA',hash:'SHA-256'},key,
    Buffer.from(issued.signature_b64,'base64'),
    pve.pve7Payload(issued.grant)),true,'actual DO PVE signature must verify');
  const replay=await actualAuthority.issuePve7ApprovedGrant();
  assert.deepEqual(replay,issued,'same-request signature must be create-once stable');
  assert.equal(transactions,2);
  authEnv.PVE7_OWNER_APPROVAL_SHA256='b'.repeat(64);
  await assert.rejects(()=>actualAuthority.issuePve7ApprovedGrant(),
    /pve7_request_replay_drift/);
  authEnv.PVE7_RELEASE_SIGNING_ENABLED='0';
  await assert.rejects(()=>actualAuthority.issuePve7ApprovedGrant(),
    /pve7_signing_disabled/);
  const publicResponse=await actualAuthority.fetch(
    new Request('https://authority.example/pve7-sign',{method:'POST'}));
  assert.equal(publicResponse.status,404);
  console.log('PVE7_ISSUER_RUNTIME_CROSS_FUNCTION_PASS=1');
  console.log('PVE7_ISSUER_RUNTIME_REPLAY_DENY_AND_DEFAULT_OFF_PASS=1');
  console.log('PVE7_ISSUER_PROVIDER_PRODUCTION_NOT_TESTED=1');
}


// Existing neutral maintainer service-binding bridge, intentionally OFF at
// source defaults and separate from BROKER_EDITOR_TOKEN. This is NOT PVE root
// enrollment; test only the genuine in-memory Worker -> Worker -> DO path.
{
  const config=JSON.parse(fs.readFileSync(
    'cloudflare/reference-release-maintainer/wrangler.jsonc','utf8'));
  assert.equal(config.vars.PVE7_MAINTAINER_CALLER_ENABLED,'0');
  assert.equal(config.workers_dev,false);
  assert.equal(config.services.find(x=>x.binding==='MAINTENANCE_AUTHORITY')?.service,
    'reference-maintenance-authority-v1');
  const maintainer=new module.default();
  maintainer.env={
    CLOUDFLARE_ACCOUNT_ID:account,
    PVE7_MAINTAINER_CALLER_ENABLED:'0',
    MAINTENANCE_AUTHORITY:actualAuthority,
    BROKER_EDITOR_TOKEN:{get:()=>{throw Error('broker_editor_must_not_be_accessed');}}
  };
  await assert.rejects(()=>maintainer.issuePve7OwnerPinnedGrant(),
    /pve7_maintainer_caller_disabled/);
  maintainer.env.PVE7_MAINTAINER_CALLER_ENABLED='1';
  maintainer.env.CLOUDFLARE_ACCOUNT_ID='ffffffffffffffffffffffffffffffff';
  await assert.rejects(()=>maintainer.issuePve7OwnerPinnedGrant(),
    /neutral_cloudflare_account_mismatch/);
  maintainer.env.CLOUDFLARE_ACCOUNT_ID=account;
  maintainer.env.MAINTENANCE_AUTHORITY=null;
  await assert.rejects(()=>maintainer.issuePve7OwnerPinnedGrant(),
    /pve7_authority_binding_unconfigured/);
  maintainer.env.MAINTENANCE_AUTHORITY=actualAuthority;
  await assert.rejects(()=>maintainer.issuePve7OwnerPinnedGrant(),
    /pve7_signing_disabled/);
  authEnv.PVE7_OWNER_APPROVAL_SHA256='a'.repeat(64);
  authEnv.PVE7_RELEASE_SIGNING_ENABLED='1';
  const bridged=await maintainer.issuePve7OwnerPinnedGrant();
  assert.deepEqual(bridged,
    authStorage.get('pve7_release_grant:pve7-ci-single-request').envelope,
    'bridge must return only the unchanged DO-committed approved grant');
  assert.equal(maintainer.issuePve7OwnerPinnedGrant.length,0);
  assert.equal((await maintainer.fetch()).status,404);
  console.log('PVE7_EXISTING_MAINTAINER_BRIDGE_PASS=1');
  console.log('PVE7_BRIDGE_DEFAULT_DENY_CROSS_ACCOUNT_DENY_PASS=1');
  console.log('PVE7_BRIDGE_NO_PROTECTED_ROOT_MUTATION=1');
}


// Independently reusable, read-only key-identity readback for the PVE root
// trust enrollment review. This does NOT admit, sign or dispatch a release.
{
  const publicInfo=await actualAuthority.publicKey();
  const maintainer=new module.default();
  maintainer.env={
    CLOUDFLARE_ACCOUNT_ID:account,
    MAINTENANCE_AUTHORITY:actualAuthority,
    BROKER_EDITOR_TOKEN:{get:()=>{throw Error('editor_token_must_not_be_used_for_public_key');}}
  };
  authEnv.PVE7_RELEASE_SIGNING_ENABLED='0';
  const identity=await maintainer.pve7AuthorityPublicIdentity();
  assert.deepEqual(identity,{
    schema:'commandcenter.pve7.authority_public_identity.v1',
    signer_worker:'reference-maintenance-authority-v1',
    key_id:publicInfo.key_id,
    public_b64:publicInfo.public_b64,
    private_key_exported:false,
  });
  assert.equal(identity.key_id,'sha256:'+sha(Buffer.from(identity.public_b64,'base64')));
  assert.equal((await maintainer.fetch()).status,404);
  maintainer.env.CLOUDFLARE_ACCOUNT_ID='ffffffffffffffffffffffffffffffff';
  await assert.rejects(()=>maintainer.pve7AuthorityPublicIdentity(),
    /neutral_cloudflare_account_mismatch/);
  maintainer.env.CLOUDFLARE_ACCOUNT_ID=account;
  maintainer.env.MAINTENANCE_AUTHORITY=null;
  await assert.rejects(()=>maintainer.pve7AuthorityPublicIdentity(),
    /pve7_public_identity_binding_unconfigured/);
  maintainer.env.MAINTENANCE_AUTHORITY={
    publicKey:async()=>({...publicInfo,key_id:'sha256:'+'f'.repeat(64)})
  };
  await assert.rejects(()=>maintainer.pve7AuthorityPublicIdentity(),
    /pve7_public_identity_rejected/);
  maintainer.env.MAINTENANCE_AUTHORITY={
    publicKey:async()=>({...publicInfo,public_b64:Buffer.alloc(65).toString('base64')})
  };
  await assert.rejects(()=>maintainer.pve7AuthorityPublicIdentity(),
    /pve7_public_identity_rejected/);
  assert.equal(maintainer.pve7AuthorityPublicIdentity.length,0);
  console.log('PVE7_AUTHORITY_PUBLIC_IDENTITY_READBACK_PASS=1');
  console.log('PVE7_AUTHORITY_PUBLIC_IDENTITY_NO_EDITOR_NO_SIGNING_PASS=1');
}
