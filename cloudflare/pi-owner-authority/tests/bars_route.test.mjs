import test from 'node:test';
import assert from 'node:assert/strict';
import {webcrypto,createHash} from 'node:crypto';
import ownerWorker from '../src/index.js';
import {canonicalPiJson,canonicalPiBarsJson,PiOwnerApprovalState,validatePiBarsApproval,unsignedPiBarsGrant} from '../src/pi_owner_approval.js';
globalThis.crypto??=webcrypto;
const prefix='/repos/XoticHaze/CommandCenter-gate-control/contents/';
const proposal='pi-node/ibkr-bars-proposal.json',request='pi-node/ibkr-bars-request.json',grant='pi-node/ibkr-bars-signed-approval.json';
const action='pi.ibkr_bars_readonly',resultSchema='commandcenter.pi.ibkr_bars_readonly_result.v1';
const sha=x=>createHash('sha256').update(x).digest('hex');
function makeRequest(overrides={}){
 const now=Date.now(),recipient=Buffer.alloc(32,33);
 return {schema:'commandcenter.pi.ibkr_bars_readonly_request.v1',node_id:'cc-pi4',action,
  request_id:'offline-bars-fixture-20261224',run_id:'20261224120000000',source_repo:'XoticHaze/CommandCenter',
  source_sha:'a'.repeat(40),expected_release:'r123456789abc',created_at:new Date(now-1000).toISOString(),
  expires_at:new Date(now+60000).toISOString(),contracts:[
   {symbol:'FIXTURE',secType:'STK',conId:1,exchange:'SMART',currency:'USD'},
   {symbol:'FIXTUREF',secType:'FUT',conId:2,exchange:'TEST',currency:'USD',lastTradeDateOrContractMonth:'209912',multiplier:'5'},
   {symbol:'FIXTUREO',secType:'OPT',conId:3,exchange:'SMART',currency:'USD',lastTradeDateOrContractMonth:'20991231',right:'C',strike:123.45,multiplier:'100'}],
  bar_size_setting:'5 mins',duration_str:'1800 S',recipient_b64:recipient.toString('base64'),
  recipient_key_id:'sha256:'+sha(recipient),...overrides};
}
function file(doc,serialize=canonicalPiJson){
 let raw;try{raw=serialize(doc);}catch{raw=JSON.stringify(doc)+'\n';}
 return {raw,sha:createHash('sha1').update('blob '+Buffer.byteLength(raw)+'\0').update(raw).digest('hex')};
}
async function fixture(p,exercise){
 const keys=await crypto.subtle.generateKey('Ed25519',true,['sign','verify']);
 const pkcs8=await crypto.subtle.exportKey('pkcs8',keys.privateKey);
 const spki=await crypto.subtle.exportKey('spki',keys.publicKey);
 const digest=sha(Buffer.from(spki));
 const state=new Map([['pi_owner_key_v1',{private_pkcs8_b64:Buffer.from(pkcs8).toString('base64'),public_key_sha256:digest,public_key_pem:'OFFLINE_FIXTURE_KEY'}],
  ['pi_owner_enrollment_v1',{key_sha256:digest}]]);
 const storage={get:async k=>state.get(k),transaction:async fn=>fn({get:async k=>state.get(k),put:async(k,v)=>state.set(k,v)})};
 const env={PI_OWNER_ACCESS_AUD:'offline-owner',PI_OWNER_SIGNER_ALLOWED_EMAILS:'owner@example.invalid',PI_OWNER_SIGNER_ENABLED:'1',
  PI_OWNER_IBKR_BARS_ENABLED:'1',PI_OWNER_QUEUE_GITHUB_TOKEN:'offline-credential-not-live',PI_OWNER_ENROLLED_PUB_SHA256:digest};
 const doState=new PiOwnerApprovalState({storage},env);
 let signs=0;env.PI_OWNER_APPROVER={idFromName:x=>x,get:()=>({fetch:async req=>{signs++;return doState.fetch(req);}})};
 const ctx={access:{aud:'offline-owner',getIdentity:async()=>({email:'owner@example.invalid'})}};
 const files=new Map([[proposal,file(p,canonicalPiBarsJson)]]),outbox=new Map(),commits=new Map(),writes=[];
 const saved=globalThis.fetch;
 globalThis.fetch=async(url,opts={})=>{
  const u=new URL(url);assert.equal(u.origin,'https://api.github.com');assert.ok(u.pathname.startsWith(prefix));
  const path=u.pathname.slice(prefix.length),ref=u.searchParams.get('ref');
  if(opts.method==='PUT'){
   assert.ok([request,grant].includes(path));const v=JSON.parse(opts.body);assert.equal(v.branch,'pi-node-inbox');
   assert.equal(v.sha,files.get(path)?.sha);
   const raw=Buffer.from(v.content,'base64').toString('utf8');
   const next=file(JSON.parse(raw),path===request?canonicalPiBarsJson:canonicalPiJson);
   assert.equal(raw,next.raw);
   const commit=(writes.length+1).toString(16).padStart(40,'0');
   files.set(path,next);commits.set(commit,new Map(files));writes.push(path);
   return Response.json({content:{sha:next.sha},commit:{sha:commit}});
  }
  assert.ok([proposal,request,grant].includes(path)||path.startsWith('pi-node/ibkr-bars-results/'));
  const v=(ref==='pi-node-inbox'?files:ref==='pi-node-outbox'?outbox:commits.get(ref))?.get(path);
  return v?Response.json({sha:v.sha,encoding:'base64',size:Buffer.byteLength(v.raw),content:Buffer.from(v.raw).toString('base64')}):new Response('',{status:404});
 };
 const load=(context=ctx)=>ownerWorker.fetch(new Request('https://owner.test/api/bars-proposal'),env,context);
 const approve=(q,checked=true,context=ctx,origin='https://owner.test')=>ownerWorker.fetch(new Request('https://owner.test/api/approve-bars',{
  method:'POST',headers:{origin,'content-type':'application/json','sec-fetch-site':'same-origin'},
  body:JSON.stringify({request:q,approve_exact_bars_readonly:checked})}),env,context);
 const receipt=id=>ownerWorker.fetch(new Request('https://owner.test/api/bars-receipt?request_id='+encodeURIComponent(id)),env,ctx);
 const putProposal=q=>files.set(proposal,file(q,canonicalPiBarsJson));
 const putReceipt=(q,r)=>outbox.set('pi-node/ibkr-bars-results/'+q.request_id+'/receipt.json',file(r,canonicalPiBarsJson));
 try{await exercise({load,approve,receipt,files,writes,signs:()=>signs,keys,env,putProposal,putReceipt,doState,ctx});}finally{globalThis.fetch=saved;}
}
function terminal(q){
 const at=new Date().toISOString();
 return {schema:resultSchema,node_id:'cc-pi4',action,request_id:q.request_id,run_id:q.run_id,
  request_sha256:sha(canonicalPiBarsJson(q)),source_sha:q.source_sha,expected_release:q.expected_release,status:'passed',
  message:'ENCRYPTED_OHLCV_ONLY',started_at:at,finished_at:at,replay_allowed:false,broker_mutation_attempted:false,
  gateway_restart_attempted:false,market_bars_result:{schema:resultSchema,request_id:q.request_id,run_id:q.run_id,
   row_count:12,contracts_count:3,last_completed_bar_timestamp_utc:at,ciphertext_sha256:'c'.repeat(64),
   recipient_key_id:q.recipient_key_id,chunk_count:1,no_broker_mutation:true,raw_bars_published:false}};
}
test('real browser route, ephemeral DO, exact request digest, signature domain, private queue and replay',async()=>{
 const p=makeRequest();await fixture(p,async x=>{
  const loaded=await x.load();assert.equal(loaded.status,200,await loaded.clone().text());
  assert.deepEqual((await loaded.json()).request,p);assert.equal(x.signs(),0);assert.deepEqual(x.writes,[]);
  for(const q of [{...p,source_sha:'b'.repeat(40)},{...p,recipient_key_id:'sha256:'+'a'.repeat(64)},{...p,duration_str:'2 D'}])
   assert.equal((await x.approve(q)).status,403);
  assert.equal((await x.approve(p,false)).status,403);
  assert.equal((await x.approve(p,true,{},'https://owner.test')).status,403);
  assert.equal((await x.approve(p,true,x.ctx,'https://other.test')).status,403);
  x.env.PI_OWNER_IBKR_BARS_ENABLED='0';assert.equal((await x.approve(p)).status,403);x.env.PI_OWNER_IBKR_BARS_ENABLED='1';
  assert.equal(x.signs(),0);assert.deepEqual(x.writes,[]);
  const dispatched=await x.approve(p);assert.equal(dispatched.status,202,await dispatched.clone().text());
  const body=await dispatched.json();assert.equal(body.root_receipt_verified,false);assert.equal(body.recipient_decryption_verified,false);
  assert.deepEqual(x.writes,[grant,request]);assert.equal(x.signs(),1);
  const signed=JSON.parse(x.files.get(grant).raw),{key_id,signature_b64,...unsigned}=signed;
  assert.equal(key_id,'ccpi-owner-bootstrap-ed25519-v1');assert.equal(unsigned.request_sha256,sha(x.files.get(request).raw));
  assert.deepEqual(JSON.parse(x.files.get(request).raw),p);
  assert.equal(await crypto.subtle.verify('Ed25519',x.keys.publicKey,Buffer.from(signature_b64,'base64'),
   new TextEncoder().encode('commandcenter.pi.ibkr_bars_readonly_approval.v1\u0000'+canonicalPiJson(unsigned))),true);
  assert.equal(await crypto.subtle.verify('Ed25519',x.keys.publicKey,Buffer.from(signature_b64,'base64'),
   new TextEncoder().encode('commandcenter.pi.release_request_approval.v1\u0000'+canonicalPiJson(unsigned))),false);
  const replay=await x.approve(p);assert.equal(replay.status,202,await replay.clone().text());
  assert.equal((await replay.json()).recovered_exact_same_id,true);assert.deepEqual(x.writes,[grant,request]);
  const pending=await x.receipt(p.request_id);assert.equal((await pending.json()).status,'PENDING');
  const t=terminal(p);x.putReceipt(p,t);
  const good=await x.receipt(p.request_id);assert.equal(good.status,200,await good.clone().text());
  const result=await good.json();assert.equal(result.root_receipt_verified,true);assert.equal(result.recipient_decryption_verified,false);assert.equal(result.market_bars_result.row_count,12);
  for(const bad of [{...t,broker_mutation_attempted:true},{...t,market_bars_result:{...t.market_bars_result,raw_bars_published:true}},
   {...t,market_bars_result:{...t.market_bars_result,bars:[]}}]){
   x.putReceipt(p,bad);assert.equal((await x.receipt(p.request_id)).status,403);
  }
  x.putReceipt(p,t);const q=makeRequest({request_id:'offline-bars-fixture-next',run_id:'20261224120001000'});x.putProposal(q);
  assert.equal((await x.approve(q)).status,202);assert.deepEqual(x.writes,[grant,request,grant,request]);
 });
});
test('occupied exact live request is not overwritten and 404 never claims decryption',async()=>{
 const p=makeRequest();await fixture(p,async x=>{
  assert.equal((await x.approve(p)).status,202);
  const q=makeRequest({request_id:'offline-bars-no-terminal',run_id:'20261224120002000'});x.putProposal(q);
  assert.equal((await x.approve(q)).status,403);assert.deepEqual(x.writes,[grant,request]);
 });
});
test('stale or widened source proposal is rejected before DO or queue',async()=>{
 const base=makeRequest();for(const p of [
  {...base,expires_at:new Date(Date.now()-1).toISOString()},
  {...base,duration_str:'3 D'},{...base,account:'not-permitted'},
  {...base,contracts:[{...base.contracts[0],conId:0}]},
  {...base,contracts:[{...base.contracts[2],strike:0.00001}]},
  {...base,contracts:[{...base.contracts[2],right:'X'}]},
  {...base,recipient_key_id:'sha256:'+'d'.repeat(64)},
  {...base,contracts:[base.contracts[0],base.contracts[0]]},
  {...base,action:'pi.bot.replace_existing'}]){
  await fixture(p,async x=>{
   assert.equal((await x.load()).status,403);
   assert.equal((await x.approve(p)).status,403);assert.equal(x.signs(),0);assert.deepEqual(x.writes,[]);
  });
 }
});
test('DO independently denies altered approval digest, disabled purpose, and no exact confirmation',async()=>{
 const p=makeRequest();await fixture(p,async x=>{
  const unsigned=await unsignedPiBarsGrant(p);
  const post=(approval,checked=true)=>x.doState.fetch(new Request('https://pi-owner.internal/sign',{
   method:'POST',body:JSON.stringify({kind:'ibkr_bars',request:p,approval,approve_exact_bars_readonly:checked,
    operator:{email:'owner@example.invalid',sub:'cf-access-authenticated:owner@example.invalid'}})}));
  assert.equal((await post({...unsigned,no_broker_mutation:false})).status,403);
  assert.equal((await post({...unsigned,request_sha256:'0'.repeat(64)})).status,403);
  assert.equal((await post(unsigned,false)).status,403);
  x.env.PI_OWNER_IBKR_BARS_ENABLED='0';assert.equal((await post(unsigned)).status,403);
  assert.deepEqual(x.writes,[]);
 });
});
