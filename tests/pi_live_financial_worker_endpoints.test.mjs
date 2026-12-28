/** Contract exercise of the REAL incumbent Worker routes, not just helper functions.
 * Only synthetic portfolio values and ephemeral RSA keys are used.
 * No network, Cloudflare token, Pi node, broker, public Git money or deployment.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { webcrypto, generateKeyPairSync, sign, createHash } from 'node:crypto';
import worker, { OperatorState } from '../cloudflare/operator-console/src/index.js';
import { canonicalPrivateJson, FINANCE_DOMAIN } from '../cloudflare/operator-console/src/pi_live_financial_private.js';

globalThis.crypto ||= webcrypto;
const machineAudience = 'f'.repeat(64);
const humanAudience = 'e'.repeat(64);
const machineId = 'a'.repeat(32) + '.access';
const issuer = 'https://fixture.cloudflareaccess.com';
const synthetic = JSON.parse(readFileSync(new URL('./fixtures/pi_live_financial_synthetic_python_v1.json', import.meta.url),'utf8'));
const { publicKey, privateKey } = generateKeyPairSync('rsa',{modulusLength:2048});
const publicJwk = { ...publicKey.export({ format:'jwk' }), kid:'fixture-kid', alg:'RS256', use:'sig' };
const b64url = obj => Buffer.from(JSON.stringify(obj)).toString('base64url');
function signedJwt(fields) {
  const now = Math.floor(Date.now()/1000);
  const unsigned = b64url({alg:'RS256',kid:'fixture-kid',typ:'JWT'})+'.'+
    b64url({iss:issuer,iat:now-10,nbf:now-10,exp:now+1800,...fields});
  return unsigned+'.'+sign('RSA-SHA256',Buffer.from(unsigned),privateKey).toString('base64url');
}
async function signEnvelope(doc) {
  const key=await crypto.subtle.importKey('raw',Buffer.from('ab'.repeat(32),'hex'),
    {name:'HMAC',hash:'SHA-256'},false,['sign']);
  const canonical=canonicalPrivateJson({source:doc.source,snapshot:doc.snapshot});
  const mac=await crypto.subtle.sign('HMAC',key,new TextEncoder().encode(FINANCE_DOMAIN+canonical));
  return {...doc,mac_hex:Buffer.from(mac).toString('hex')};
}
class LocalDurableStorage {
  constructor(){this.state=new Map();}
  async transaction(fn){return fn(this);}
  async get(k){return this.state.get(k);}
  async put(k,v){this.state.set(k,v);}
}
function fixtureEnv() {
  const env={ACCESS_TEAM_DOMAIN:issuer,ACCESS_AUD:humanAudience,
    ACCESS_ALLOWED_EMAILS:'operator@example.org',
    PI_LIVE_FINANCE_INGEST_ENABLED:'1',PI_LIVE_FINANCE_ORIGIN_ADMITTED:'1',
    PI_LIVE_FINANCE_ACCESS_AUD:machineAudience,
    PI_LIVE_FINANCE_SERVICE_CLIENT_ID:machineId,
    PI_LIVE_FINANCE_HMAC_KEY:'ab'.repeat(32),
    PI_LIVE_EXPECTED_ACCOUNT_SHA256:synthetic.source.account_sha256};
  const internal=new OperatorState({storage:new LocalDurableStorage()},env);
  env.OPERATOR_STATE={idFromName:()=> 'global',get:()=> ({fetch: req=>internal.fetch(req)})};
  return env;
}
function request(path,method='GET', body, jwt) {
  const headers={};
  if(body!==undefined)headers['Content-Type']='application/json';
  if(jwt)headers['Cf-Access-Jwt-Assertion']=jwt;
  return new Request('https://mmibkr-operator-console.slenderiq.workers.dev'+path,{method,headers,
    ...(body!==undefined?{body:JSON.stringify(body)}:{})});
}

test('real Worker machine POST and signed-human GET enforce origin, HMAC and freshness',async()=>{
  const originalFetch=globalThis.fetch;
  globalThis.fetch=async url=> {
    if (String(url)!==issuer+'/cdn-cgi/access/certs') throw Error('unexpected network request');
    return new Response(JSON.stringify({keys:[publicJwk]}),{status:200,headers:{'content-type':'application/json'}});
  };
  try {
    const env=fixtureEnv();
    const doc=structuredClone(synthetic);
    doc.source.observed_at_utc=new Date().toISOString();
    doc.source.cycle_id='piobs-'+Date.now();
    const envelope=await signEnvelope(doc);
    const machine=signedJwt({aud:[machineAudience],type:'app',common_name:machineId,sub:''});
    const human=signedJwt({aud:[humanAudience],type:'app',email:'operator@example.org',sub:'operator-test-sub'});
    const hostile=signedJwt({aud:[humanAudience],type:'app',email:'intruder@example.org',sub:'intruder-sub'});

    assert.equal((await worker.fetch(request('/v1/pi-live-financial','POST',envelope),env)).status,403,
      'missing Access service JWT is not authorized even with real HMAC');
    const wrongMachine=signedJwt({aud:[machineAudience],type:'app',common_name:'wrong.access',sub:''});
    assert.equal((await worker.fetch(request('/v1/pi-live-financial','POST',envelope,wrongMachine),env)).status,403);

    const accepted=await worker.fetch(request('/v1/pi-live-financial','POST',envelope,machine),env);
    assert.equal(accepted.status,202,'service-authenticated direct Worker ingest should be 202');
    const acceptedBody=await accepted.json();
    assert.equal(acceptedBody.durable_readback_verified,true);
    assert.equal(acceptedBody.broker_mutation_authority,false);

    const forbidden=await worker.fetch(request('/api/operator/live-account','GET',undefined,hostile),env);
    assert.equal(forbidden.status,403);
    const read=await worker.fetch(request('/api/operator/live-account','GET',undefined,human),env);
    assert.equal(read.status,200);
    const actual=await read.json();
    assert.equal(actual.account.net_liquidation.value,'12000.25');
    assert.equal(actual.account.available_funds.value,'5000.00');
    assert.equal(actual.broker_mutation_authority,false);
    assert.equal(actual.risk.pending_order_reservations_verified,false);
    assert.equal(Object.hasOwn(actual,'mac_hex'),false);
    assert.equal(Object.hasOwn(actual.source,'account_sha256'),false);
    // The dedicated Access-locked Worker must not claim a full V4 app simply
    // because the same financial API is present. Explicit serving approval
    // and actual static assets are separate release gates.
    assert.equal((await worker.fetch(request('/api/operator/live-account','GET',undefined,machine),env)).status,403);
    assert.equal((await worker.fetch(request('/markets','GET',undefined,human),env)).status,404);
    assert.equal((await worker.fetch(request('/portfolio','GET',undefined,human),env)).status,404);
    assert.equal((await worker.fetch(request('/portfolio/positions','GET',undefined,human),env)).status,404);
    env.MMIBKR_FULL_V4_ROUTES_ADMITTED='1';
    assert.equal((await worker.fetch(request('/markets','GET',undefined,human),env)).status,503,
      'a route flag without selected V4 assets must remain unavailable');
    delete env.MMIBKR_FULL_V4_ROUTES_ADMITTED;

    const tampered=structuredClone(envelope);
    tampered.snapshot.account.net_liquidation.value='9999.99';
    assert.equal((await worker.fetch(request('/v1/pi-live-financial','POST',tampered,machine),env)).status,400);
    const again=await worker.fetch(request('/v1/pi-live-financial','POST',envelope,machine),env);
    assert.equal(again.status,202);
    assert.equal((await again.json()).accepted,false);
    // The actual DO sees the same updated binding after a protected release.
    env.PI_LIVE_FINANCE_ORIGIN_ADMITTED='0';
    assert.equal((await worker.fetch(request('/api/operator/live-account','GET',undefined,human),env)).status,503);
  } finally {
    globalThis.fetch=originalFetch;
  }
});
test('live presentation scope uses exact pinned reusable reader and existing private projections',async()=>{
  const originalFetch=globalThis.fetch;
  globalThis.fetch=async url=>{
    if (![issuer+'/cdn-cgi/access/certs','https://token.actions.githubusercontent.com/.well-known/jwks'].includes(String(url)))throw Error('unexpected network');
    return new Response(JSON.stringify({keys:[publicJwk]}),{status:200,headers:{'content-type':'application/json'}});
  };
  try{
    const env=fixtureEnv(), repo='XoticHaze/research-compute-public-', run='123456';
    const caller=repo+'/.github/workflows/mmibkr-operator-snapshot-read-bridge-r1.yml@refs/heads/main';
    const job=repo+'/.github/workflows/mmibkr-operator-live-presentation-read-r1.yml';
    const pin='c'.repeat(40), pub='d'.repeat(40);
    Object.assign(env,{MMIBKR_AGENT_LIVE_READ_ENABLED:'1',MMIBKR_AGENT_LIVE_READ_REUSABLE_SHA:pin,
      MMIBKR_AGENT_LIVE_READ_ACTOR_ID:'152584286',PI_OBSERVATION_PUBLISHER_APPROVED_SHA:pub,
      PI_BOT_OPAQUE_SOURCE_BINDING_ID:'fixture-opaque-root-source-0123456789abcdef'});
    const base={iss:'https://token.actions.githubusercontent.com',aud:['mmibkr-operator-console'],
      repository:repo,repository_id:'1358005162',repository_owner_id:'152584286',
      repository_visibility:'public',ref:'refs/heads/main',runner_environment:'github-hosted',
      event_name:'push',run_id:run,actor_id:'152584286',workflow_ref:caller,workflow_sha:'a'.repeat(40),
      job_workflow_ref:job+'@'+pin,job_workflow_sha:pin};
    function oidc(path,claims=base,scope='live_presentation',method='GET',body){
      const headers={'Authorization':'Bearer '+signedJwt(claims),'X-MMIBKR-Caller-Run-Id':run};
      if(scope!==null)headers['X-MMIBKR-Read-Scope']=scope;
      if(body!==undefined)headers['Content-Type']='application/json';
      return new Request('https://mmibkr-operator-console.slenderiq.workers.dev'+path,
        {method,headers,...(body===undefined?{}:{body:JSON.stringify(body)})});
    }
    const path='/v1/operator-snapshot-read';
    for(const override of [{job_workflow_sha:'e'.repeat(40)},{job_workflow_ref:job+'@refs/heads/main'},
      {actor_id:'999'},{repository_id:'999'},{repository_owner_id:'999'},
      {event_name:'workflow_dispatch'},{workflow_ref:repo+'/.github/workflows/mmibkr-paper-account-hygiene-coordinator-r1.yml@refs/heads/main'},
      {job_workflow_sha:undefined,job_workflow_ref:undefined}]){
      assert.equal((await worker.fetch(oidc(path,{...base,...override}),env)).status,403);
    }
    env.MMIBKR_AGENT_LIVE_READ_ENABLED='0';
    assert.equal((await worker.fetch(oidc(path),env)).status,403);
    env.MMIBKR_AGENT_LIVE_READ_ENABLED='1';
    assert.equal((await worker.fetch(oidc(path,base,'unknown'),env)).status,403);
    // Existing generic route remains separate, independent of the new scope.
    assert.equal((await worker.fetch(oidc(path,base,null),env)).status,404);

    const stamp=new Date().toISOString();
    const machine=signedJwt({aud:[machineAudience],type:'app',common_name:machineId,sub:''});
    const doc=structuredClone(synthetic);doc.source.observed_at_utc=stamp;doc.source.cycle_id='piobs-'+Date.now();
    assert.equal((await worker.fetch(request('/v1/pi-live-financial','POST',await signEnvelope(doc),machine),env)).status,202);
    let out=await (await worker.fetch(oidc(path),env)).json();
    assert.equal(out.schema,'mmibkr.operator_console_live_presentation_read.v1');
    assert.equal(out.panels.finance.status,'AVAILABLE');
    assert.equal(out.panels.finance.data.account.net_liquidation.value,'12000.25');
    assert.equal(out.panels.bot.data,null);
    assert.equal(out.panels.account.data,null);
    assert.equal(Object.hasOwn(out.panels.finance.data.source,'cycle_id'),false);
    assert.equal(JSON.stringify(out).includes('contract_id'),false);
    assert.equal(JSON.stringify(out).includes('account_sha256'),false);
    assert.equal(JSON.stringify(out).includes('mac_hex'),false);
    assert.equal(out.broker_mutation_authority,false);

    const publisher={...base,workflow_ref:repo+'/.github/workflows/mmibkr-pi-operator-bridge-r1.yml@refs/heads/main',workflow_sha:pub,sha:pub};
    const observation={schema:'commandcenter.pi.ibkr_account_readonly_snapshot.v1',node_id:'cc-pi4',
      observed_at:stamp,read_only:true,broker_mutation_attempted:false,historical_fills_complete:false,
      canonical_execution_writer_verified:false,account_numbers_emitted:false,status:'readback_complete',
      reason:null,expected_account_matched:true,managed_account_count:1,position_count_all_managed:4,
      open_order_count_all_managed:2,recent_execution_count_all_managed:0,expected_account_position_count:4,
      expected_account_open_order_count:2,expected_account_recent_execution_count:0,unattributed_record_count:0,
      foreign_account_record_count:0,expected_account_symbol_position_counts:{AMAT:1,APH:2,MNQ:1,OTHER:0},
      expected_account_symbol_open_order_counts:{AMAT:1,APH:0,MNQ:1,OTHER:0},
      selected_scope_authority:'symbol_only_diagnostic_not_strategy_ownership'};
    const ae={schema:'mmibkr.pi_account_observation_envelope.v1',node_id:'cc-pi4',
      command:'pi.ibkr_account_readonly',request_id:'test-typed-123456',result_commit_sha:'a'.repeat(40),observation};
    assert.equal((await worker.fetch(oidc('/v1/pi-account-observation',publisher,null,'POST',ae),env)).status,201);
    const bo={schema:'commandcenter.pi.bot_live_status.v1',node_id:'cc-pi4',
      status:'LIVE_NOT_CONFIRMED',live_switches_enabled:false,bot_running:true,gateway_running:true,
      gateway_network_namespace_matched:true,single_canonical_main:true,global_live_flags:{ENABLE_LIVE_TRADING:true,MM_ENABLE_LIVE_TRADING:true},
      selected_live_policies:{MNQ:true,AMAT:true,APH:true},stock_canary_enabled:true,
      private_network_attested_by_launcher:true,legacy_backtest_disabled:true,restart_persistent:true,
      gateway_readonly_api_configuration:'unknown',broker_submission_verified:false,broker_mutation_attempted:false,
      gateway_mutation_attempted:false,read_only:true};
    function canon(v){return Array.isArray(v)?'['+v.map(canon).join(',')+']':
      v!==null&&typeof v==='object'?'{' + Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+canon(v[k])).join(',')+'}':JSON.stringify(v);}
    const digest=createHash('sha256').update(canon(bo)).digest('hex');
    const bid='pibotobs-'+stamp.slice(0,19).replace(/[-T:]/g,'')+'-'+digest.slice(0,16);
    const be={schema:'mmibkr.pi_bot_live_observation_envelope.v2',node_id:'cc-pi4',
      source_binding_id:env.PI_BOT_OPAQUE_SOURCE_BINDING_ID,source_receipt_id:'f'.repeat(64),
      record:{schema:'commandcenter.pi.bot_live_observation_outbox.v1',node_id:'cc-pi4',observation_id:bid,
        observed_at:stamp,snapshot_sha256:digest,snapshot:bo,producer:'root_approved_fixed_pi_bot_inspection',
        read_only:true,broker_mutation_attempted:false,gateway_mutation_attempted:false}};
    assert.equal((await worker.fetch(oidc('/v1/pi-bot-live-status',publisher,null,'POST',be),env)).status,201);
    out=await (await worker.fetch(oidc(path),env)).json();
    assert.equal(out.panels.bot.data.status,'LIVE_NOT_CONFIRMED');
    assert.equal(out.panels.account.data.position_count,4);
    assert.equal(out.panels.account.data.public_publisher_oidc_verified,true);
    assert.equal(Object.hasOwn(out.panels.bot.data,'root_observation_id'),false);
    assert.equal(Object.hasOwn(out.panels.account.data,'git_receipt_sha'),false);
    assert.equal(out.independent_panel_cycles,true);
    env.PI_OBSERVATION_PUBLISHER_APPROVED_SHA='e'.repeat(40);
    out=await (await worker.fetch(oidc(path),env)).json();
    assert.equal(out.panels.bot.data,null);
    assert.equal(out.panels.account.data,null);
    env.PI_LIVE_FINANCE_ORIGIN_ADMITTED='0';
    out=await (await worker.fetch(oidc(path),env)).json();
    assert.equal(out.panels.finance.data,null);
    // Neither exact live reader nor publisher is the human Access identity.
    assert.equal((await worker.fetch(oidc('/api/operator/live-account'),env)).status,403);
  }finally{globalThis.fetch=originalFetch;}
});
