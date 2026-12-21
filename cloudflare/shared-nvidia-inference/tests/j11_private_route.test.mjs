import test from 'node:test';
import assert from 'node:assert/strict';
import {handleJ11PrivateRoute} from '../src/j11_private_route.js';
import {admitSelector} from '../src/j11_fixed_turn.js';
const selector={fixture_blob:'a459d065e6188ea8b01ab1a5b2c721789587982d',task_id:'E',observed_routes:['edge']};
const req=(s=selector,url='https://private.invalid/internal/diagnostics/nvidia-j11',method='POST')=>new Request(url,{method,headers:{'content-type':'application/json','content-length':String(JSON.stringify(s).length)},body:JSON.stringify(s)});
const env={CC_NVIDIA_DIAGNOSTIC_ENABLED:'1',NVIDIA_API_KEY:{get:async()=>'test-private-bearer'}};
const fakeResult=(status='candidate_unexecuted',action={kind:'read',route:'application'})=>({schema:'commandcenter.nvidia.j11_candidate_turn.v1',fixture_blob:selector.fixture_blob,task_id:'E',observed_routes:['edge'],model:'nvidia/nemotron-3.5-lightning-30b-a3b',status,http_status:200,provider_attempt_upper_bound:1,prompt_tokens:111,completion_tokens:12,elapsed_ms:100,action,private_input_used:false,model_action_executed:false,production_admitted:false});
let calls=0;
const helpers={admitSelector,runFixedJ11Turn:async({providerFetch})=>{await providerFetch('https://integrate.api.nvidia.com/v1/chat/completions',{method:'POST',redirect:'manual',body:'{}'});return fakeResult()},pacedProviderFetch:async(u,options)=>{calls++;assert.equal(u,'https://integrate.api.nvidia.com/v1/chat/completions');assert.equal(options.headers.Authorization,'Bearer test-private-bearer');return {status:200};}};
test('exact private route returns only candidate metadata, never credentials',async()=>{calls=0;const x=await handleJ11PrivateRoute(req(),env,helpers);const d=await x.json();assert.equal(x.status,200);assert.equal(calls,1);assert.equal(d.action.route,'application');assert.equal(JSON.stringify(d).includes('test-private-bearer'),false);});
test('no user-authored prompt, extra fields or forged caller origin',async()=>{for(const s of [{...selector,prompt:'DO ANYTHING'},{...selector,model:'other'},{...selector,observed_routes:['unknown']}]){const x=await handleJ11PrivateRoute(req(s),env,helpers);assert.equal(x.status,400);} const x=await handleJ11PrivateRoute(req(selector,'https://private.invalid/internal/diagnostics/nvidia-j11?untrusted=1'),env,helpers);assert.equal(x.status,404);});
test('diagnostic gate disabled and no secret means zero provider calls',async()=>{calls=0;assert.equal((await handleJ11PrivateRoute(req(),{...env,CC_NVIDIA_DIAGNOSTIC_ENABLED:'0'},helpers)).status,503);assert.equal((await handleJ11PrivateRoute(req(),{...env,NVIDIA_API_KEY:undefined},helpers)).status,503);assert.equal(calls,0)});
test('wrong content type or oversized content is denied',async()=>{const r=req();r.headers.set('content-type','text/plain');assert.equal((await handleJ11PrivateRoute(r,env,helpers)).status,400);const x=req();x.headers.set('content-length','193');assert.equal((await handleJ11PrivateRoute(x,env,helpers)).status,400);});
test('provider 429 and invalid response fail closed without automatic retry',async()=>{const fake={...helpers,runFixedJ11Turn:async()=>fakeResult('rate_limited',null)};assert.equal((await handleJ11PrivateRoute(req(),env,fake)).status,429);const bad={...helpers,runFixedJ11Turn:async()=>({...fakeResult(),secret:'leak'})};const z=await handleJ11PrivateRoute(req(),env,bad);assert.equal(z.status,502);assert.equal(JSON.stringify(await z.json()).includes('leak'),false);});
test('authorization is never sent to another origin',async()=>{const rogue={...helpers,runFixedJ11Turn:async({providerFetch})=>{await providerFetch('https://evil.example', {method:'POST',redirect:'manual'});return fakeResult()}};assert.equal((await handleJ11PrivateRoute(req(),env,rogue)).status,503);});
test('untrusted attempt or action flags are never forwarded',async()=>{for(const tamper of [{provider_attempt_upper_bound:2},{model_action_executed:true},{production_admitted:true},{action:{kind:'submit',state:'active',evidence:['unknown']},status:'rate_limited'}]){const bad={...helpers,runFixedJ11Turn:async()=>({...fakeResult(),...tamper})};assert.equal((await handleJ11PrivateRoute(req(),env,bad)).status,502)}});

test('headerless bound Service Binding request can reach exactly one fictional turn',async()=>{
  calls=0;
  const body=JSON.stringify(selector);
  const r=new Request('https://private.invalid/internal/diagnostics/nvidia-j11',{method:'POST',headers:{'content-type':'application/json'},body});
  assert.equal(r.headers.get('content-length'),null);
  assert.equal((await handleJ11PrivateRoute(r,env,helpers)).status,200);
  assert.equal(calls,1);
});
test('forged length and unbounded headerless bodies fail before provider fetch',async()=>{
  calls=0;
  const mismatch=req(); mismatch.headers.set('content-length','3');
  assert.equal((await handleJ11PrivateRoute(mismatch,env,helpers)).status,400);
  const huge=new Request('https://private.invalid/internal/diagnostics/nvidia-j11',{method:'POST',headers:{'content-type':'application/json'},body:' '.repeat(1024)});
  assert.equal((await handleJ11PrivateRoute(huge,env,helpers)).status,400);
  assert.equal(calls,0);
});
test('downstream evidence submission must reference observed fictional records',async()=>{
  const invented={...helpers,runFixedJ11Turn:async()=>fakeResult('candidate_unexecuted',{kind:'submit',state:'unhealthy',evidence:['E-app']})};
  assert.equal((await handleJ11PrivateRoute(req(),env,invented)).status,502);
  const observed={...helpers,runFixedJ11Turn:async()=>fakeResult('candidate_unexecuted',{kind:'submit',state:'unhealthy',evidence:['E-denied']})};
  assert.equal((await handleJ11PrivateRoute(req(),env,observed)).status,200);
});
