import test from 'node:test';
import assert from 'node:assert/strict';
import {webcrypto,createHash} from 'node:crypto';
import ownerWorker from '../src/index.js';
import {canonicalPiJson,PiOwnerApprovalState,unsignedNodeRebootGrant,validatePiNodeRebootApproval,readPiNodeRebootReceipt} from '../src/pi_owner_approval.js';
globalThis.crypto ??= webcrypto;
const prefix='/repos/XoticHaze/CommandCenter-gate-control/contents/';
const proposal='pi-node/node-reboot-proposal.json';
const grant='pi-node/node-reboot-signed-approval.json';
const request='pi-node/node-reboot-request.json';
function proposed(overrides={}){
 const now=Date.now();
 return {schema:'commandcenter.pi.node_reboot_request.v1',node_id:'cc-pi4',request_id:'reboot-route-fixture-01',
  action:'pi.node.reboot',expected_release:'r123456789abc',expected_boot_identity:'a'.repeat(16),reason:'OWNER_APPROVED_RECOVERY_REBOOT',
  created_at:new Date(now-1000).toISOString(),expires_at:new Date(now+60000).toISOString(),...overrides};
}
function file(doc){const raw=canonicalPiJson(doc);return {raw,sha:createHash('sha1').update('blob '+Buffer.byteLength(raw)+'\0').update(raw).digest('hex')};}
async function runRoute(p,exercise,enabled='1'){
 const keys=await crypto.subtle.generateKey('Ed25519',true,['sign','verify']);
 const pkcs8=await crypto.subtle.exportKey('pkcs8',keys.privateKey);
 const spki=await crypto.subtle.exportKey('spki',keys.publicKey);
 const digest=createHash('sha256').update(Buffer.from(spki)).digest('hex');
 const state=new Map([['pi_owner_key_v1',{private_pkcs8_b64:Buffer.from(pkcs8).toString('base64'),public_key_sha256:digest,public_key_pem:'EPHEMERAL_TEST_KEY_NOT_DEPLOYED'}],
 ['pi_owner_enrollment_v1',{key_sha256:digest}]]);
 const storage={get:async k=>state.get(k),transaction:async fn=>fn({get:async k=>state.get(k),put:async(k,v)=>state.set(k,v)})};
 const env={PI_OWNER_ACCESS_AUD:'owner-aud-test',PI_OWNER_SIGNER_ALLOWED_EMAILS:'owner@example.invalid',PI_OWNER_SIGNER_ENABLED:'1',
  PI_OWNER_NODE_REBOOT_ENABLED:enabled,PI_OWNER_QUEUE_GITHUB_TOKEN:'offline-credential-not-a-live-token',PI_OWNER_ENROLLED_PUB_SHA256:digest};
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
   const load=()=>ownerWorker.fetch(new Request('https://owner.test/api/reboot-proposal'),env,ctx);
   const approve=(q)=>ownerWorker.fetch(new Request('https://owner.test/api/approve-reboot',{method:'POST',headers:{origin:'https://owner.test','content-type':'application/json','sec-fetch-site':'same-origin'},body:JSON.stringify({request:q,approve_exact_node_reboot:true})}),env,ctx);
   await exercise({load,approve,files,writes,signCalls:()=>signCalls,keys});
 }finally{globalThis.fetch=saved}
}

test('exact owner reboot proposal, real signature, immutable approval-first queue',async()=>{
 const p=proposed();await runRoute(p,async x=>{
  const loaded=await x.load();assert.equal(loaded.status,200,await loaded.clone().text());assert.deepEqual((await loaded.json()).request,p);
  assert.equal(x.signCalls(),0);assert.deepEqual(x.writes,[]);
  const changed=await x.approve({...p,expected_boot_identity:'b'.repeat(16)});assert.equal(changed.status,403);assert.equal(x.signCalls(),0);
  const result=await x.approve(p);assert.equal(result.status,202,await result.clone().text());const d=await result.json();
  assert.equal(d.action,'pi.node.reboot');assert.equal(d.root_receipt_verified,false);assert.equal(d.boot_verified,false);
  assert.deepEqual(x.writes,[grant,request]);assert.equal(x.signCalls(),1);
  const signed=JSON.parse(x.files.get(grant).raw),{key_id,signature_b64,...unsigned}=signed;
  assert.deepEqual(unsigned,await unsignedNodeRebootGrant(p));assert.equal(unsigned.new_live_authority_granted,false);
  assert.deepEqual(JSON.parse(x.files.get(request).raw),p);
  assert.equal(await crypto.subtle.verify('Ed25519',x.keys.publicKey,Buffer.from(signature_b64,'base64'),new TextEncoder().encode('commandcenter.pi.node_reboot_approval.v1\u0000'+canonicalPiJson(unsigned))),true);
  assert.equal((await x.approve(p)).status,202);assert.deepEqual(x.writes,[grant,request]);
 });
});
test('default off denies reboot issuance and writes',async()=>{
 const p=proposed();await runRoute(p,async x=>{assert.equal((await x.approve(p)).status,403);assert.equal(x.signCalls(),0);assert.deepEqual(x.writes,[])},'0');
});
test('strict fixed reboot request and exact signed binding',async()=>{
 const p=proposed(),a=await unsignedNodeRebootGrant(p);await validatePiNodeRebootApproval(a,p);
 for(const altered of [{...p,action:'pi.shell'},{...p,expected_boot_identity:'raw-boot-id'},{...p,reason:'arbitrary'},{...p,cmd:'reboot'},{...p,expires_at:p.created_at}]){
  await assert.rejects(async()=>validatePiNodeRebootApproval(await unsignedNodeRebootGrant(altered),altered));
 }
 await assert.rejects(()=>validatePiNodeRebootApproval({...a,new_live_authority_granted:true},p));
});

test('receipt distinguishes prepared from proven boot change',async()=>{
 const p=proposed(),a=await unsignedNodeRebootGrant(p),env={PI_OWNER_QUEUE_GITHUB_TOKEN:'fixture-only-token-not-live'};
 const base={schema:'commandcenter.pi.node_reboot_result.v1',node_id:'cc-pi4',request_id:p.request_id,
  request_sha256:a.request_sha256,expected_release:p.expected_release,boot_before:p.expected_boot_identity,
  broker_mutation_attempted:false,new_live_authority_granted:false,replay_allowed:false};
 let terminal=null;const prepared={...base,action:'pi.node.reboot.prepare',status:'prepared',boot_after:null};
 const saved=globalThis.fetch;globalThis.fetch=async url=>{
  const u=new URL(url);assert.equal(u.searchParams.get('ref'),'pi-node-outbox');
  const doc=u.pathname.includes('/node-reboot-results/')?terminal:prepared;
  if(!doc)return new Response('',{status:404});const v=file(doc);return Response.json({sha:v.sha,encoding:'base64',size:Buffer.byteLength(v.raw),content:Buffer.from(v.raw).toString('base64')});
 };
 try{
  const ready=await readPiNodeRebootReceipt(env,p.request_id);assert.equal(ready.status,'PREPARED');assert.equal(ready.boot_verified,false);assert.equal(ready.root_receipt_verified,false);
  terminal={...base,action:'pi.node.reboot',status:'passed',boot_after:p.expected_boot_identity};await assert.rejects(()=>readPiNodeRebootReceipt(env,p.request_id));
  terminal.boot_after='b'.repeat(16);const done=await readPiNodeRebootReceipt(env,p.request_id);assert.equal(done.boot_verified,true);assert.equal(done.root_receipt_verified,true);
 }finally{globalThis.fetch=saved}
});
