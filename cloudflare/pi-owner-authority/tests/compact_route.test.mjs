import test from 'node:test';
import assert from 'node:assert/strict';
import {webcrypto,createHash} from 'node:crypto';
import ownerWorker from '../src/index.js';
import {canonicalPiJson,PiOwnerApprovalState} from '../src/pi_owner_approval.js';
globalThis.crypto ??= webcrypto;
const prefix='/repos/XoticHaze/CommandCenter-gate-control/contents/';
const proposal='pi-node/storage-consent-proposal.json';
const grant='pi-node/storage-consent-signed-approval.json';
const request='pi-node/storage-consent-request.json';
const scope='VERIFIED_CLOSED_MARKET_EQUITY_IDLE_ONLY';
const helper='f114e4409079bd35e67fdfa043e102b03345f367';
const legacy='LOSSLESS_IDENTICAL_27A_27B_ONLY';
const legacyHelper='d83c712b657a2e1b40c1a829ced48ab49de4da8f';
function proposed(action,mode='compact'){
 const now=Date.now();
 return {schema:'commandcenter.pi.history_storage_request.v1',node_id:'cc-pi4',request_id:'compact-route-fixture-01',
  action,expected_release:'r123456789abc',scope:mode==='compact'?scope:legacy,helper_git_blob:mode==='compact'?helper:legacyHelper,
  created_at:new Date(now-1000).toISOString(),expires_at:new Date(now+60000).toISOString()};
}
function file(doc){const raw=canonicalPiJson(doc);return {raw,sha:createHash('sha1').update('blob '+Buffer.byteLength(raw)+'\0').update(raw).digest('hex')};}
async function runRoute(p,exercise){
 const keys=await crypto.subtle.generateKey('Ed25519',true,['sign','verify']);
 const pkcs8=await crypto.subtle.exportKey('pkcs8',keys.privateKey);
 const spki=await crypto.subtle.exportKey('spki',keys.publicKey);
 const digest=createHash('sha256').update(Buffer.from(spki)).digest('hex');
 const state=new Map([['pi_owner_key_v1',{private_pkcs8_b64:Buffer.from(pkcs8).toString('base64'),public_key_sha256:digest,public_key_pem:'EPHEMERAL_TEST_KEY_NOT_DEPLOYED'}],
 ['pi_owner_enrollment_v1',{key_sha256:digest}]]);
 const storage={get:async k=>state.get(k),transaction:async fn=>fn({get:async k=>state.get(k),put:async(k,v)=>state.set(k,v)})};
 const env={PI_OWNER_ACCESS_AUD:'owner-aud-test',PI_OWNER_SIGNER_ALLOWED_EMAILS:'owner@example.invalid',PI_OWNER_SIGNER_ENABLED:'1',
  PI_OWNER_HISTORY_STORAGE_ENABLED:'1',PI_OWNER_QUEUE_GITHUB_TOKEN:'offline-credential-not-a-live-token',PI_OWNER_ENROLLED_PUB_SHA256:digest};
 const doState=new PiOwnerApprovalState({storage},env);
 let signCalls=0; env.PI_OWNER_APPROVER={idFromName:x=>x,get:()=>({fetch:async req=>{signCalls++;return doState.fetch(req);}})};
 const ctx={access:{aud:'owner-aud-test',getIdentity:async()=>({email:'owner@example.invalid'})}};
 const files=new Map([[proposal,file(p)]]),commits=new Map(),writes=[];const saved=globalThis.fetch;
 globalThis.fetch=async(url,opts={})=>{
   const u=new URL(url);assert.equal(u.origin,'https://api.github.com');assert.ok(u.pathname.startsWith(prefix));
   const path=u.pathname.slice(prefix.length);assert.ok([proposal,request,grant].includes(path));
   if(opts.method==='PUT'){
     assert.notEqual(path,proposal);const v=JSON.parse(opts.body);assert.equal(v.branch,'pi-node-inbox');
     const existing=files.get(path);assert.equal(v.sha,existing?.sha);
     const next=file(JSON.parse(Buffer.from(v.content,'base64').toString('utf8')));
     const commit=(path===grant?'1':'2').repeat(40);files.set(path,next);commits.set(commit,new Map(files));writes.push(path);
     return Response.json({content:{sha:next.sha},commit:{sha:commit}});
   }
   const ref=u.searchParams.get('ref');const v=(ref==='pi-node-inbox'?files:commits.get(ref))?.get(path);
   return v?Response.json({sha:v.sha,encoding:'base64',size:Buffer.byteLength(v.raw),content:Buffer.from(v.raw).toString('base64')}):new Response('',{status:404});
 };
 try{
   const load=()=>ownerWorker.fetch(new Request('https://owner.test/api/storage-proposal'),env,ctx);
   const approve=(q)=>ownerWorker.fetch(new Request('https://owner.test/api/approve-storage',{method:'POST',headers:{origin:'https://owner.test','content-type':'application/json','sec-fetch-site':'same-origin'},body:JSON.stringify({request:q,approve_exact_storage_consent:true})}),env,ctx);
   await exercise({load,approve,files,writes,signCalls:()=>signCalls,keys});
 }finally{globalThis.fetch=saved}
}
for(const [action,mode] of [['pi.storage.maintenance_consent.apply_standing','compact'],['pi.storage.maintenance_consent.revoke','compact'],['pi.storage.maintenance_consent.apply','legacy']]){
 test('actual owner GET + POST + DO signature + queue: '+action,async()=>{
  const p=proposed(action,mode);await runRoute(p,async x=>{
   const loaded=await x.load();assert.equal(loaded.status,200,await loaded.clone().text());assert.deepEqual((await loaded.json()).request,p);assert.equal(x.signCalls(),0);assert.deepEqual(x.writes,[]);
   const altered={...p,scope:mode==='compact'?legacy:scope};const rejected=await x.approve(altered);assert.equal(rejected.status,403);assert.equal(x.signCalls(),0);assert.deepEqual(x.writes,[]);
   const dispatched=await x.approve(p);assert.equal(dispatched.status,202,await dispatched.clone().text());const d=await dispatched.json();assert.equal(d.action,action);assert.equal(d.request_id,p.request_id);assert.equal(d.root_receipt_verified,false);assert.deepEqual(x.writes,[grant,request]);assert.equal(x.signCalls(),1);
   const signed=JSON.parse(x.files.get(grant).raw),{key_id,signature_b64,...unsigned}=signed;
   assert.equal(unsigned.scope,p.scope);assert.equal(unsigned.helper_git_blob,p.helper_git_blob);assert.equal(unsigned.action,p.action);
   assert.deepEqual(JSON.parse(x.files.get(request).raw),p);
   assert.equal(await crypto.subtle.verify('Ed25519',x.keys.publicKey,Buffer.from(signature_b64,'base64'),new TextEncoder().encode('commandcenter.pi.history_storage_approval.v1\u0000'+canonicalPiJson(unsigned))),true);
  });
 });
}
test('timed compact request fails at load and approve without signing',async()=>{
 const p=proposed('pi.storage.maintenance_consent.apply');await runRoute(p,async x=>{
  assert.equal((await x.load()).status,403);assert.equal((await x.approve(p)).status,403);assert.equal(x.signCalls(),0);assert.deepEqual(x.writes,[]);
 });
});
