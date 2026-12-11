import test from "node:test";
import assert from "node:assert/strict";
import {webcrypto,generateKeyPairSync} from "node:crypto";
import {reviewerIdentity,issueReviewedDeployment} from "../src/pi-signer-deploy-review-issuer.mjs";
import {readFile} from "node:fs/promises";
import {ACCOUNT,TARGET,FILES,SCHEMA,canonical,sha256,reviewPayload,verifyReview,validateReview} from "../src/pi-signer-deploy-review.mjs";
import {pollPiSignerDeploymentQueue} from "../src/pi-signer-deploy-queue.mjs";
import {preparePiSigner,stagePiSigner,promotePiSigner} from "../../reference-release-maintainer/src/pi-signer-deploy-bridge.mjs";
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
  for(const patch of [{account_id:"x"},{target_worker:"reference-release-broker-v1"},{action:"promote"},{expires_at:now},{expires_at:now+1801},{arbitrary_url:"https://example.invalid"},{release:{...c.release,files:{...c.release.files,"extra.js":"a".repeat(64)}}}]){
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

const priorVersion="11111111-1111-1111-1111-111111111111";
const stagedVersion="22222222-2222-2222-2222-222222222222";
const deployment="33333333-3333-3333-3333-333333333333";
async function fakeStage(exercise,{failPost=false,drift=false,mutateExports=()=>{},mutateBindings=()=>{}}={}){
  const raw=Object.fromEntries(FILES.map(n=>[n,new TextEncoder().encode("synthetic module "+n)]));
  const files=Object.fromEntries(await Promise.all(FILES.map(async n=>[n,await sha256(raw[n])])));
  const release={source_sha:"b".repeat(40),files,package_sha256:await sha256(canonical(files))};
  const bindings=[{name:"PI_OWNER_APPROVER",type:"durable_object_namespace",class_name:"PiOwnerApprovalState",namespace_id:"fixture-do"},
    {name:"PI_OWNER_ACCESS_AUD",type:"plain_text",text:"fixture-aud"},
    {name:"PI_OWNER_SIGNER_ALLOWED_EMAILS",type:"plain_text",text:"fixture@example.invalid"},
    {name:"PI_OWNER_QUEUE_GITHUB_TOKEN",type:"secret_text"},
    {name:"PI_OWNER_ENROLLED_PUB_SHA256",type:"plain_text",text:"a".repeat(64)}];
  const runtime={compatibility_date:"2026-11-13",compatibility_flags:[],exports:{
    PiOwnerApprovalState:{type:"durable-object",storage:"sqlite",state:"created"},
    PiSignerMaintenanceReadback:{type:"worker"}}};
  mutateBindings(bindings);
  mutateExports(runtime.exports);
  let latest=priorVersion, reserved=false, posts=0, terminal=null, tokenReads=0;
  const response=result=>new Response(JSON.stringify({success:true,result}));
  const original=globalThis.fetch;
  globalThis.fetch=async (url,init={})=>{
    const u=new URL(url);
    if(u.origin==="https://raw.githubusercontent.com"){
      const name=u.pathname.split("/").at(-1);
      assert.ok(FILES.includes(name));
      return new Response(raw[name]);
    }
    assert.equal(u.origin,"https://api.cloudflare.com");
    const prefix="/client/v4/accounts/"+ACCOUNT+"/workers/scripts/"+TARGET;
    assert.ok(u.pathname.startsWith(prefix));
    const path=u.pathname.slice(prefix.length);
    if(init.method==="POST"){
      assert.equal(path,"/versions");assert.equal(u.search,"?bindings_inherit=strict");
      posts++;
      const metadata=JSON.parse(await init.body.get("metadata").text());
      assert.equal(metadata.main_module,"index.js");
      assert.deepEqual(metadata.exports,runtime.exports);
      assert.equal(metadata.bindings.length,bindings.length);
      assert.ok(metadata.bindings.every(b=>b.type==="inherit"&&b.version_id==="latest"));
      for(const name of FILES)assert.deepEqual(new Uint8Array(await init.body.get(name).arrayBuffer()),raw[name]);
      latest=stagedVersion;
      if(failPost)throw Error("synthetic response lost after upload");
      return response({id:stagedVersion});
    }
    if(path==="/deployments")return response({deployments:[{id:deployment,created_on:"2026-12-01T01:00:00Z",versions:[{version_id:priorVersion,percentage:100}]}]});
    if(path==="/versions")return response({items:[{id:latest}]});
    if(path==="/versions/"+priorVersion||path==="/versions/"+stagedVersion){
      const current=path.endsWith(priorVersion);
      return response({id:current?priorVersion:stagedVersion,resources:{bindings,
        script_runtime:runtime,script:{etag:(current?"c":"d").repeat(64),handlers:["fetch","scheduled"]}}});
    }
    if(path==="/subdomain")return response({enabled:true,previews_enabled:drift});
    if(path==="/schedules")return response({schedules:[]});
    throw Error("unexpected provider path "+path);
  };
  const env={CLOUDFLARE_ACCOUNT_ID:ACCOUNT,PI_SIGNER_DEPLOY_BRIDGE_ENABLED:"1",PI_SIGNER_STAGE_ENABLED:"1",
    PI_SIGNER_EDITOR_TOKEN:{get:async()=>{tokenReads++;return "synthetic-not-a-real-token";}},
    MAINTENANCE_LEDGER:{idFromName:x=>x,get:()=>({fetch:async(url,init)=>{
      const body=JSON.parse(init.body);
      if(url.endsWith("/pi-signer-stage-reserve")){
        if(reserved)return new Response("",{status:409});
        reserved=true;return new Response("{}");
      }
      if(url.endsWith("/pi-signer-stage-terminal")){terminal=body;return new Response("{}");}
      throw Error("unexpected ledger path");
    }})}};
  try{await exercise({env,release,stats:()=>({latest,reserved,posts,terminal,tokenReads})});}
  finally{globalThis.fetch=original;}
}
async function approvalFor(env,release){
  const pre=await preparePiSigner(env,release),now=Math.floor(Date.now()/1000);
  const c={schema:SCHEMA,request_id:"pisig-stage-"+"a".repeat(32),action:"stage",account_id:ACCOUNT,target_worker:TARGET,release,
    expected_active_version:pre.expected_active_version,expected_snapshot_sha256:pre.expected_snapshot_sha256,
    not_before:now-1,expires_at:now+300};
  const [reviewEnv,w]=await signed(c);
  env.MAINTENANCE_AUTHORITY={verifyPiSignerDeployReview:wrapper=>verifyReview(reviewEnv,wrapper)};
  return w;
}
test("provider fixture stages exact bytes after review and preserves traffic; no replay",async()=>{
  await fakeStage(async({env,release,stats})=>{
    const w=await approvalFor(env,release);
    const receipt=await stagePiSigner(env,w);
    assert.equal(receipt.status,"STAGED_PROVIDER_METADATA_VERIFIED_NOT_PROMOTED");
    assert.equal(receipt.staged_version,stagedVersion);assert.equal(receipt.traffic_promoted,false);
    assert.deepEqual(stats().terminal,receipt);assert.equal(stats().posts,1);
    await assert.rejects(stagePiSigner(env,w),/latest_not_active/);
    assert.equal(stats().posts,1);
  });
});
test("standing maintenance flag is inherited exactly without granting new authority",async()=>{
  for(const flag of ["0","1"]){
    await fakeStage(async({env,release,stats})=>{
      const w=await approvalFor(env,release);
      const receipt=await stagePiSigner(env,w);
      assert.equal(receipt.status,"STAGED_PROVIDER_METADATA_VERIFIED_NOT_PROMOTED");
      assert.equal(receipt.root_authority_granted,false);
      assert.equal(stats().posts,1);
    },{mutateBindings:rows=>rows.push({name:"PI_OWNER_HISTORY_STANDING_ENABLED",type:"plain_text",text:flag})});
  }
  for(const row of [
    {name:"PI_OWNER_HISTORY_STANDING_ENABLED",type:"plain_text",text:"true"},
    {name:"PI_OWNER_HISTORY_STANDING_ENABLED",type:"secret_text"},
    {name:"PI_OWNER_HISTORY_STANDING_ENABLED",type:"plain_text"},
    {name:"UNREVIEWED_STANDING_FLAG",type:"plain_text",text:"1"}
  ]){
    await fakeStage(async({env,release,stats})=>{
      await assert.rejects(preparePiSigner(env,release),/pi_signer_(history_standing_flag_unreviewed|unreviewed_binding)/);
      assert.equal(stats().posts,0);assert.equal(stats().reserved,false);
    },{mutateBindings:rows=>rows.push(row)});
  }
});
test("ambiguous version POST keeps immutable indeterminate terminal and no replay",async()=>{
  await fakeStage(async({env,release,stats})=>{
    const w=await approvalFor(env,release);
    const receipt=await stagePiSigner(env,w);
    assert.equal(receipt.status,"INDETERMINATE_RECONCILE_NO_REPLAY");
    assert.equal(stats().reserved,true);assert.equal(stats().posts,1);
    assert.deepEqual(stats().terminal,receipt);
    await assert.rejects(stagePiSigner(env,w),/latest_not_active/);
    assert.equal(stats().posts,1);
  },{failPost:true});
});
test("unapproved preview ingress rejected before reservation or upload",async()=>{
  await fakeStage(async({env,release,stats})=>{
    await assert.rejects(preparePiSigner(env,release),/ingress_or_schedule_unverified/);
    assert.equal(stats().posts,0);assert.equal(stats().reserved,false);
  },{drift:true});
});

test("provider export guard denies missing, extra, and wrong-shape private readback before reserving",async()=>{
  for (const mutateExports of [
    ex=>{delete ex.PiSignerMaintenanceReadback;},
    ex=>{ex.Unreviewed={type:"worker"};},
    ex=>{ex.PiSignerMaintenanceReadback={type:"durable-object",storage:"sqlite"};},
    ex=>{ex.PiSignerMaintenanceReadback={type:"worker",state:"expecting-transfer"};},
  ]){
    await fakeStage(async({env,release,stats})=>{
      await assert.rejects(preparePiSigner(env,release),/pi_signer_exports_unreviewed/);
      assert.equal(stats().posts,0);assert.equal(stats().reserved,false);
      assert.equal(stats().terminal,null);
    },{mutateExports});
  }
});

test("fixed Git queue publishes immutable prepare receipt and refuses changed same-ID proposal",async()=>{
  const release=(await sample()).release;
  let proposal={schema:"commandcenter.neutral.pi_signer_deployment_proposal.v1",action:"prepare",request_id:"pisig-prepare-"+"c".repeat(32),release};
  let stored=null,writes=0,prepares=0;
  const original=globalThis.fetch;
  const make=doc=>new Response(JSON.stringify({sha:"a".repeat(40),encoding:"base64",content:Buffer.from(canonical(doc)).toString("base64")}));
  globalThis.fetch=async(url,init={})=>{
    const u=new URL(url);
    assert.equal(u.origin,"https://api.github.com");
    if(u.pathname.endsWith("/signer-deployment-proposal.json")){
      assert.equal(u.searchParams.get("ref"),"pi-node-inbox");return make(proposal);
    }
    assert.ok(u.pathname.endsWith("/signer-deployment-results/"+proposal.request_id+".json"));
    if(init.method==="PUT"){
      writes++;const body=JSON.parse(init.body);assert.equal(body.branch,"pi-node-outbox");
      assert.equal(body.sha,undefined);
      stored=JSON.parse(Buffer.from(body.content,"base64").toString("utf8"));
      return new Response(JSON.stringify({content:{sha:"a".repeat(40)}}));
    }
    return stored?make(stored):new Response("",{status:404});
  };
  const env={PI_SIGNER_BRIDGE_QUEUE_ENABLED:"1",PI_SIGNER_BRIDGE_QUEUE_TOKEN:{get:async()=>"synthetic-fixture-token"},
    MAINTAINER:{preparePiSignerDeployment:async()=>{prepares++;return {secret_material_included:false,root_authority_granted:false};}}};
  try{
    assert.equal((await pollPiSignerDeploymentQueue(env)).status,"RECEIPT_VERIFIED");
    assert.equal((await pollPiSignerDeploymentQueue(env)).status,"EXISTING_READONLY_RECEIPT");
    assert.equal(writes,1);assert.equal(prepares,1);
    proposal={...proposal,release:{...release,source_sha:"f".repeat(40)}};
    await assert.rejects(pollPiSignerDeploymentQueue(env),/receipt_replay_drift/);
    assert.equal(writes,1);
  }finally{globalThis.fetch=original;}
});
test("already committed stage terminal exports after expiry without invoking stage again",async()=>{
  const claims=await sample(),requestId=claims.request_id;
  const proposal={schema:"commandcenter.neutral.pi_signer_deployment_proposal.v1",action:"stage",request_id:requestId,
    review:{claims,reviewer_spki_sha256:"a".repeat(64),signature_b64:"expired-fixture"}};
  const receipt={request_id:requestId,secret_material_included:false,root_authority_granted:false,status:"INDETERMINATE_RECONCILE_NO_REPLAY"};
  const terminal={review_sha256:await sha256(canonical(claims)),receipt};
  let stored=null,calls=0;
  const original=globalThis.fetch;
  const make=doc=>new Response(JSON.stringify({sha:"b".repeat(40),encoding:"base64",content:Buffer.from(canonical(doc)).toString("base64")}));
  globalThis.fetch=async(url,init={})=>{
    const u=new URL(url);
    assert.equal(u.origin,"https://api.github.com");
    if(u.pathname.endsWith("/signer-deployment-proposal.json"))return make(proposal);
    if(init.method==="PUT"){
      calls++;stored=JSON.parse(Buffer.from(JSON.parse(init.body).content,"base64").toString("utf8"));
      return new Response(JSON.stringify({content:{sha:"b".repeat(40)}}));
    }
    return stored?make(stored):new Response("",{status:404});
  };
  try{
    const env={PI_SIGNER_BRIDGE_QUEUE_ENABLED:"1",PI_SIGNER_BRIDGE_QUEUE_TOKEN:{get:async()=>"synthetic-fixture-token"},
      MAINTAINER:{readPiSignerStageReceipt:async()=>terminal,stagePiSignerDeployment:async()=>{throw Error("unexpected replay");}}};
    assert.equal((await pollPiSignerDeploymentQueue(env)).status,"RECEIPT_VERIFIED");
    assert.deepEqual(stored.receipt,receipt);
    assert.equal((await pollPiSignerDeploymentQueue(env)).status,"RECEIPT_VERIFIED");
    assert.equal(calls,1);
  }finally{globalThis.fetch=original;}
});

// Actual incumbent ledger class, loaded with only its Cloudflare host base
// stubbed. Provider HTTP and Git remain fixture-only.
const ledgerSource=await readFile(new URL("../../reference-release-maintainer/src/index.js",import.meta.url),"utf8");
const ledgerCode=ledgerSource.replace('import { WorkerEntrypoint } from "cloudflare:workers";','class WorkerEntrypoint {}')
  .replace('"./pi-signer-deploy-bridge.mjs"',JSON.stringify(new URL("../../reference-release-maintainer/src/pi-signer-deploy-bridge.mjs",import.meta.url).href));
const {MaintenanceLedger}=await import("data:text/javascript;base64,"+Buffer.from(ledgerCode).toString("base64"));
class FixtureStorage{
  constructor(){this.map=new Map();}
  async get(k){return this.map.get(k);}
  async put(k,v){this.map.set(k,v);}
  async delete(k){return this.map.delete(k);}
  async transaction(fn){return fn(this);}
}
const fingerprint="968ed0bea3d3d3b8d55081e1b7050a2ba5b1bb2c91fa7bc86c9abd5ed0ba1c4e";
const identity={schema:"commandcenter.neutral.pi_signer_runtime_identity.v1",public_key_sha256:fingerprint,
  initialized:true,enrolled:true,root_public_key_matches_enrolled_pin:true,queue_configured:true,
  isolated_cloudflare_signer_enabled:true,first_issue_enabled:false,root_enroll_enabled:false,
  normal_release_enabled:true,bot_rejoin_enabled:true,scheduled_root_enabled:true,history_storage_enabled:true,
  independent_release_issuer_configured:true,issuer_owner_enrollment_enabled:false,bootstrap_permit_configured:false,
  public_ingress_authorized:false,root_authority_granted:false,secret_material_included:false};
const versionId=n=>"11111111-1111-1111-1111-"+String(n).padStart(12,"0");
const deploymentId=n=>"22222222-2222-2222-2222-"+String(n).padStart(12,"0");
async function fakeCycle(exercise,{badAfter=false,ambiguous=false,foreign=false}={}){
  const releases={},rawBySource={};
  for(const letter of ["b","c"]){
    const source_sha=letter.repeat(40);
    const raw=Object.fromEntries(FILES.map(n=>[n,new TextEncoder().encode("fixture "+letter+" "+n)]));
    const files=Object.fromEntries(await Promise.all(FILES.map(async n=>[n,await sha256(raw[n])])));
    releases[letter]={source_sha,files,package_sha256:await sha256(canonical(files))};
    rawBySource[source_sha]=raw;
  }
  const bindings=[{name:"PI_OWNER_APPROVER",type:"durable_object_namespace",class_name:"PiOwnerApprovalState",namespace_id:"fixture-do"},
    {name:"PI_OWNER_ACCESS_AUD",type:"plain_text",text:"fixture-aud"},
    {name:"PI_OWNER_SIGNER_ALLOWED_EMAILS",type:"plain_text",text:"fixture@example.invalid"},
    {name:"PI_OWNER_QUEUE_GITHUB_TOKEN",type:"secret_text"},
    {name:"PI_OWNER_ENROLLED_PUB_SHA256",type:"plain_text",text:fingerprint},
    {name:"PI_OWNER_SIGNER_ENABLED",type:"plain_text",text:"1"}];
  const runtime={compatibility_date:"2026-11-13",compatibility_flags:[],exports:{
    PiOwnerApprovalState:{type:"durable-object",storage:"sqlite",state:"created"},
    PiSignerMaintenanceReadback:{type:"worker",state:"created",cache:{enabled:false}}}};
  const storage=new FixtureStorage(),ledger=new MaintenanceLedger({storage});
  let activeVersion=versionId(1),latestVersion=activeVersion,activeDeployment=deploymentId(1),nextVersion=1,nextDeployment=1;
  const versions=new Map([[activeVersion,{etag:"a".repeat(64)}]]);
  const initial=activeVersion;
  let uploads=0,promotions=[],identityReads=0,tokenReads=0;
  const response=result=>new Response(JSON.stringify({success:true,result}));
  const original=globalThis.fetch;
  globalThis.fetch=async(url,init={})=>{
    const u=new URL(url);
    if(u.origin==="https://raw.githubusercontent.com"){
      const parts=u.pathname.split("/");
      const src=parts[3],name=parts.at(-1);
      assert.ok(rawBySource[src]&&FILES.includes(name));
      return new Response(rawBySource[src][name]);
    }
    if(u.origin==="https://research-compute-public.shared-compute-neutral-authorization.workers.dev"){
      assert.ok(["/","/api/status"].includes(u.pathname));assert.equal(init.redirect,"manual");
      assert.equal(new Headers(init.headers).has("authorization"),false);
      return new Response("",{status:302,headers:{location:"https://fixture.cloudflareaccess.com/cdn-cgi/access/login/test"}});
    }
    assert.equal(u.origin,"https://api.cloudflare.com");
    const prefix="/client/v4/accounts/"+ACCOUNT+"/workers/scripts/"+TARGET;
    assert.ok(u.pathname.startsWith(prefix));
    const path=u.pathname.slice(prefix.length);
    if(init.method==="POST"&&path==="/versions"){
      assert.equal(u.search,"?bindings_inherit=strict");
      const metadata=JSON.parse(await init.body.get("metadata").text());
      const raw=rawBySource[metadata.annotations["workers/commit_sha"]];
      assert.ok(raw);
      assert.deepEqual(metadata.exports,runtime.exports);
      assert.ok(metadata.bindings.every(b=>b.type==="inherit"&&b.version_id==="latest"));
      for(const name of FILES)assert.deepEqual(new Uint8Array(await init.body.get(name).arrayBuffer()),raw[name]);
      latestVersion=versionId(++nextVersion);uploads++;
      versions.set(latestVersion,{etag:await sha256(canonical(metadata.annotations))});
      return response({id:latestVersion});
    }
    if(init.method==="POST"&&path==="/deployments"){
      const body=JSON.parse(init.body),target=body.versions[0].version_id;
      assert.deepEqual(body.versions,[{version_id:target,percentage:100}]);
      assert.ok(versions.has(target));
      promotions.push(target);
      activeVersion=target;activeDeployment=deploymentId(++nextDeployment);
      if(promotions.length===1&&foreign){
        activeVersion=versionId(99);versions.set(activeVersion,{etag:"f".repeat(64)});
        activeDeployment=deploymentId(++nextDeployment);
      }
      if(promotions.length===1&&ambiguous)throw Error("fixture provider committed then lost response");
      return response({id:activeDeployment});
    }
    if(path==="/deployments")return response({deployments:[{id:activeDeployment,created_on:"2026-12-01T01:00:00Z",versions:[{version_id:activeVersion,percentage:100}]}]});
    if(path==="/versions")return response({items:[{id:latestVersion}]});
    if(path.startsWith("/versions/")){
      const v=path.slice("/versions/".length);assert.ok(versions.has(v));
      return response({id:v,resources:{bindings,script_runtime:runtime,script:{etag:versions.get(v).etag,handlers:["fetch","scheduled"]}}});
    }
    if(path==="/subdomain")return response({enabled:true,previews_enabled:false});
    if(path==="/schedules")return response({schedules:[]});
    throw Error("unexpected provider path "+path);
  };
  const reviewer=await crypto.subtle.generateKey("Ed25519",true,["sign","verify"]);
  const spki=new Uint8Array(await crypto.subtle.exportKey("spki",reviewer.publicKey)),fp=await sha256(spki);
  const reviewEnv={PI_SIGNER_DEPLOY_REVIEW_ENABLED:"1",PI_SIGNER_DEPLOY_REVIEWER_SPKI_B64:Buffer.from(spki).toString("base64"),PI_SIGNER_DEPLOY_REVIEWER_SPKI_SHA256:fp};
  const env={CLOUDFLARE_ACCOUNT_ID:ACCOUNT,PI_SIGNER_DEPLOY_BRIDGE_ENABLED:"1",PI_SIGNER_STAGE_ENABLED:"1",PI_SIGNER_PROMOTE_ENABLED:"1",
    PI_SIGNER_EDITOR_TOKEN:{get:async()=>{tokenReads++;return "synthetic-not-a-real-token";}},
    MAINTENANCE_AUTHORITY:{verifyPiSignerDeployReview:w=>verifyReview(reviewEnv,w)},
    PI_SIGNER_RELEASE_READBACK:{inspect:async()=>{identityReads++;return {...identity,...(badAfter&&activeVersion!==initial?{public_key_sha256:"f".repeat(64)}:{})};}},
    MAINTENANCE_LEDGER:{idFromName:x=>x,get:()=>({fetch:(url,init)=>ledger.fetch(new Request(url,init))})}};
  async function sign(claims){
    return {claims,reviewer_spki_sha256:fp,signature_b64:Buffer.from(await crypto.subtle.sign("Ed25519",reviewer.privateKey,reviewPayload(claims))).toString("base64")};
  }
  async function stage(letter,serial){
    const release=releases[letter],pre=await preparePiSigner(env,release),t=Math.floor(Date.now()/1000);
    const claims={schema:SCHEMA,request_id:"pisig-stage-"+String(serial).padStart(32,"0"),action:"stage",
      account_id:ACCOUNT,target_worker:TARGET,release,expected_active_version:pre.expected_active_version,
      expected_snapshot_sha256:pre.expected_snapshot_sha256,not_before:t-1,expires_at:t+300};
    const wrapper=await sign(claims),receipt=await stagePiSigner(env,wrapper);
    assert.equal(receipt.status,"STAGED_PROVIDER_METADATA_VERIFIED_NOT_PROMOTED");
    return {claims,wrapper,receipt};
  }
  async function promotionFor(s,serial,patch={}){
    const t=Math.floor(Date.now()/1000);
    return sign({...s.claims,request_id:"pisig-promote-"+String(serial).padStart(32,"0"),action:"promote",
      stage_request_id:s.receipt.request_id,staged_version:s.receipt.staged_version,
      stage_receipt_sha256:await sha256(canonical(s.receipt)),not_before:t-1,expires_at:t+300,...patch});
  }
  try{await exercise({env,stage,promotionFor,releases,ledger,storage,stats:()=>({activeVersion,latestVersion,uploads,promotions:[...promotions],identityReads,tokenReads})});}
  finally{globalThis.fetch=original;}
}
test("actual ledger and provider fixture complete two independent stage/promotion cycles without replay",async()=>{
  await fakeCycle(async({env,stage,promotionFor,ledger,storage,stats})=>{
    const a=await stage("b",1),wa=await promotionFor(a,1);
    const ra=await promotePiSigner(env,wa);
    assert.equal(ra.status,"PROMOTED_PROVIDER_AND_PRIVATE_IDENTITY_VERIFIED");
    assert.equal(ra.active_version,a.receipt.staged_version);
    assert.equal(ra.owner_browser_positive_verified,false);
    assert.equal(await storage.get("pi_signer_stage_reservation"),undefined);
    const b=await stage("c",2),wb=await promotionFor(b,2);
    const rb=await promotePiSigner(env,wb);
    assert.equal(rb.status,"PROMOTED_PROVIDER_AND_PRIVATE_IDENTITY_VERIFIED");
    assert.equal(rb.previous_version,ra.active_version);
    assert.deepEqual(stats().promotions,[ra.active_version,rb.active_version]);
    assert.equal(stats().uploads,2);
    const old=await ledger.fetch(new Request("https://maintenance-ledger/pi-signer-promote-receipt?request_id="+wa.claims.request_id));
    assert.deepEqual((await old.json()).receipt,ra);
    const replay=await ledger.fetch(new Request("https://maintenance-ledger/pi-signer-stage-reserve",{method:"POST",body:JSON.stringify({request_id:a.claims.request_id,review_sha256:"a".repeat(64)})}));
    assert.equal(replay.status,409);
    await assert.rejects(promotePiSigner(env,wa));
    assert.equal(stats().promotions.length,2);
  });
});
test("promotion cannot spend approval or mutate before exact stage receipt and incumbent private readback",async()=>{
  await fakeCycle(async({env,stage,promotionFor,stats,storage})=>{
    const a=await stage("b",1),bad=await promotionFor(a,1,{stage_receipt_sha256:"f".repeat(64)});
    await assert.rejects(promotePiSigner(env,bad),/stage_receipt_binding_mismatch/);
    const w=await promotionFor(a,1),readback=env.PI_SIGNER_RELEASE_READBACK;
    delete env.PI_SIGNER_RELEASE_READBACK;
    await assert.rejects(promotePiSigner(env,w),/private_readback_binding_missing/);
    assert.deepEqual(stats().promotions,[]);
    assert.equal(await storage.get("pi_signer_promote_reservation"),undefined);
    env.PI_SIGNER_RELEASE_READBACK=readback;
    assert.equal((await promotePiSigner(env,w)).status,"PROMOTED_PROVIDER_AND_PRIVATE_IDENTITY_VERIFIED");
  });
});
test("changed private identity after promotion restores exact predecessor and retains reconciliation lock",async()=>{
  await fakeCycle(async({env,stage,promotionFor,stats,storage,releases})=>{
    const a=await stage("b",1),w=await promotionFor(a,1);
    const receipt=await promotePiSigner(env,w);
    assert.equal(receipt.status,"ROLLED_BACK_VERIFIED_RECONCILIATION_HELD");
    assert.equal(receipt.rollback_performed,true);
    assert.equal(receipt.traffic_promoted,false);
    assert.deepEqual(stats().promotions,[a.receipt.staged_version,a.receipt.previous_version]);
    assert.equal(await storage.get("pi_signer_stage_reservation"),a.claims.request_id);
    await assert.rejects(preparePiSigner(env,releases.c),/latest_not_active/);
    // Rollback creates a different deployment ID, so the exact predecessor
    // snapshot also rejects the old review before the already-held ledger.
    await assert.rejects(promotePiSigner(env,w),/predecessor_drift|promotion_ledger_held/);
    assert.equal(await storage.get("pi_signer_promote_reservation"),w.claims.request_id);
    assert.equal(stats().promotions.length,2);
  },{badAfter:true});
});
test("lost response after provider commit is reconciled and rolled back, never blindly repeated",async()=>{
  await fakeCycle(async({env,stage,promotionFor,stats,storage})=>{
    const a=await stage("b",1),w=await promotionFor(a,1);
    const receipt=await promotePiSigner(env,w);
    assert.equal(receipt.status,"ROLLED_BACK_VERIFIED_RECONCILIATION_HELD");
    assert.deepEqual(stats().promotions,[a.receipt.staged_version,a.receipt.previous_version]);
    assert.equal(await storage.get("pi_signer_promote_reservation"),w.claims.request_id);
  },{ambiguous:true});
});
test("foreign active version after promotion is never overwritten by rollback",async()=>{
  await fakeCycle(async({env,stage,promotionFor,stats,storage})=>{
    const a=await stage("b",1),w=await promotionFor(a,1);
    const receipt=await promotePiSigner(env,w);
    assert.equal(receipt.status,"INDETERMINATE_RECONCILE_NO_REPLAY");
    assert.equal(receipt.rollback_performed,false);
    assert.deepEqual(stats().promotions,[a.receipt.staged_version]);
    assert.equal(stats().activeVersion,versionId(99));
    assert.equal(await storage.get("pi_signer_promote_reservation"),w.claims.request_id);
  },{foreign:true});
});
test("completed promotion queue receipt recovers after expiry from independent durable ledger",async()=>{
  const stage=await sample(),claims={...stage,action:"promote",request_id:"pisig-promote-"+"d".repeat(32),
    stage_request_id:stage.request_id,staged_version:stagedVersion,stage_receipt_sha256:"f".repeat(64)};
  const proposal={schema:"commandcenter.neutral.pi_signer_deployment_proposal.v1",action:"promote",request_id:claims.request_id,
    review:{claims,reviewer_spki_sha256:"a".repeat(64),signature_b64:"expired-fixture"}};
  const receipt={request_id:claims.request_id,secret_material_included:false,root_authority_granted:false,status:"PROMOTED_PROVIDER_AND_PRIVATE_IDENTITY_VERIFIED"};
  const terminal={review_sha256:await sha256(canonical(claims)),receipt};
  let stored=null,writes=0;
  const original=globalThis.fetch;
  const make=doc=>new Response(JSON.stringify({sha:"b".repeat(40),encoding:"base64",content:Buffer.from(canonical(doc)).toString("base64")}));
  globalThis.fetch=async(url,init={})=>{
    const u=new URL(url);
    assert.equal(u.origin,"https://api.github.com");
    if(u.pathname.endsWith("/signer-deployment-proposal.json"))return make(proposal);
    if(init.method==="PUT"){writes++;stored=JSON.parse(Buffer.from(JSON.parse(init.body).content,"base64").toString("utf8"));return new Response(JSON.stringify({content:{sha:"b".repeat(40)}}));}
    return stored?make(stored):new Response("",{status:404});
  };
  try{
    const env={PI_SIGNER_BRIDGE_QUEUE_ENABLED:"1",PI_SIGNER_BRIDGE_QUEUE_TOKEN:{get:async()=>"synthetic-fixture-token"},
      MAINTAINER:{readPiSignerPromoteReceipt:async()=>terminal,promotePiSignerDeployment:async()=>{throw Error("unexpected replay");}}};
    assert.equal((await pollPiSignerDeploymentQueue(env)).status,"RECEIPT_VERIFIED");
    assert.equal((await pollPiSignerDeploymentQueue(env)).status,"RECEIPT_VERIFIED");
    assert.equal(writes,1);assert.deepEqual(stored.receipt,receipt);
  }finally{globalThis.fetch=original;}
});

test("existing independent issuer key can issue a separately admitted exact deploy review, not a Git-only approval",async()=>{
  const claims=await sample();
  const key=generateKeyPairSync("ed25519").privateKey;
  // Public CI fixture only; production role admission/key files are never read.
  const {createPublicKey}=await import("node:crypto");
  const fingerprint=await sha256(createPublicKey(key).export({type:"spki",format:"der"}));
  const admission={schema:"commandcenter.neutral.pi_signer_deploy_reviewer_admission.v1",enabled:true,account_id:ACCOUNT,target_worker:TARGET,
    purpose:"INDEPENDENT_PI_SIGNER_DEPLOY_REVIEW_ONLY",reviewer_spki_sha256:fingerprint};
  const review={schema:"commandcenter.neutral.pi_signer_independent_deployment_review.v1",review_id:"a".repeat(32),
    request_id:claims.request_id,claims_sha256:await sha256(canonical(claims)),reviewer_spki_sha256:fingerprint,
    not_before:now-10,expires_at:now+600};
  const who=await reviewerIdentity(key,admission);
  const envelope=await issueReviewedDeployment({claims,review,admission,key},now);
  assert.deepEqual(await verifyReview({PI_SIGNER_DEPLOY_REVIEW_ENABLED:"1",
    PI_SIGNER_DEPLOY_REVIEWER_SPKI_SHA256:who.reviewer_spki_sha256,PI_SIGNER_DEPLOY_REVIEWER_SPKI_B64:who.reviewer_spki_b64},envelope,now),claims);
  await assert.rejects(issueReviewedDeployment({claims,review:null,admission,key},now));
  await assert.rejects(issueReviewedDeployment({claims,review,admission:{...admission,enabled:false},key},now),/not_admitted/);
  await assert.rejects(issueReviewedDeployment({claims:{...claims,expected_snapshot_sha256:"f".repeat(64)},review,admission,key},now),/review_mismatch/);
  await assert.rejects(issueReviewedDeployment({claims,review:{...review,expires_at:now+20},admission,key},now),/review_expired/);
  await assert.rejects(issueReviewedDeployment({claims,review,admission:{...admission,reviewer_spki_sha256:"b".repeat(64)},key},now),/identity_mismatch/);
});

import {NATIVE_INTENT_SCHEMA,NATIVE_REVIEW_SCHEMA,issueNativeReview,verifyNativeReview} from "../src/pi-signer-deploy-review.mjs";
async function nativeFixture(claims=undefined){
  claims=claims??await sample();
  const key=await crypto.subtle.generateKey({name:"ECDSA",namedCurve:"P-256"},true,["sign","verify"]);
  const raw=new Uint8Array(await crypto.subtle.exportKey("raw",key.publicKey));
  const id="sha256:"+await sha256(raw);
  const map=new Map(),storage={get:async k=>map.get(k),put:async(k,v)=>map.set(k,v)};
  storage.transaction=async fn=>fn(storage);
  const env={PI_SIGNER_DEPLOY_REVIEW_ENABLED:"1",PI_SIGNER_NATIVE_REVIEW_ENABLED:"1",
    PI_SIGNER_NATIVE_REVIEW_KEY_ID:id,PI_SIGNER_NATIVE_STAGE_CLAIMS_SHA256:await sha256(canonical(claims)),
    PI_SIGNER_NATIVE_PROMOTE_CLAIMS_SHA256:""};
  const intent={schema:NATIVE_INTENT_SCHEMA,claims};
  return {env,intent,id,key,storage,map};
}
test("native Cloudflare authority signs exact owner-pinned claims, commits once, and verifies with enrolled existing P-256 key",async()=>{
  const f=await nativeFixture();
  const issue=()=>issueNativeReview(f.env,f.intent,f.id,f.key.privateKey,f.storage,now);
  const w=await issue();
  assert.equal(w.schema,NATIVE_REVIEW_SCHEMA);
  assert.deepEqual(await issue(),w);
  assert.equal(f.map.size,1);
  assert.deepEqual(await verifyNativeReview(f.env,w,f.id,f.key.publicKey,f.storage,now),f.intent.claims);
  await assert.rejects(verifyNativeReview(f.env,{...w,signature_b64:"AAAA"},f.id,f.key.publicKey,f.storage,now),/not_committed/);
  await assert.rejects(verifyNativeReview(f.env,w,f.id,f.key.publicKey,{get:async()=>null},now),/not_committed/);
});
test("native exact pin cannot be supplied by Git, used while disabled, or reused for expired, altered, or wrong-key claims",async()=>{
  const f=await nativeFixture();
  const issue=(env,intent=f.intent,id=f.id,t=now)=>issueNativeReview(env,intent,id,f.key.privateKey,f.storage,t);
  await assert.rejects(issue({...f.env,PI_SIGNER_NATIVE_REVIEW_ENABLED:"0"}),/disabled/);
  await assert.rejects(issue({...f.env,PI_SIGNER_DEPLOY_REVIEW_ENABLED:"0"}),/disabled/);
  await assert.rejects(issue({...f.env,PI_SIGNER_NATIVE_STAGE_CLAIMS_SHA256:""}),/exact_owner_pin/);
  await assert.rejects(issue(f.env,{...f.intent,owner_approved:true}),/fields_rejected/);
  await assert.rejects(issue(f.env,{...f.intent,claims:{...f.intent.claims,expected_snapshot_sha256:"d".repeat(64)}}),/exact_owner_pin/);
  await assert.rejects(issue(f.env,f.intent,"sha256:"+"f".repeat(64)),/key_not_enrolled/);
  await assert.rejects(issue(f.env,f.intent,f.id,f.intent.claims.expires_at),/expired/);
  assert.equal(f.map.size,0);
});
test("native stage pin never grants promotion; exact promotion pin independently required; pin change and same-ID drift denied",async()=>{
  const f=await nativeFixture(),c=f.intent.claims;
  const stage=await issueNativeReview(f.env,f.intent,f.id,f.key.privateKey,f.storage,now);
  const promote={...c,request_id:"pisig-promote-"+"2".repeat(32),action:"promote",
    stage_request_id:c.request_id,staged_version:"22222222-2222-2222-2222-222222222222",stage_receipt_sha256:"e".repeat(64)};
  const intent={schema:NATIVE_INTENT_SCHEMA,claims:promote};
  await assert.rejects(issueNativeReview(f.env,intent,f.id,f.key.privateKey,f.storage,now),/exact_owner_pin/);
  const nextEnv={...f.env,PI_SIGNER_NATIVE_PROMOTE_CLAIMS_SHA256:await sha256(canonical(promote))};
  const w=await issueNativeReview(nextEnv,intent,f.id,f.key.privateKey,f.storage,now);
  assert.deepEqual(await verifyNativeReview(nextEnv,w,f.id,f.key.publicKey,f.storage,now),promote);
  const changed={...c,expected_snapshot_sha256:"f".repeat(64)};
  const changedEnv={...f.env,PI_SIGNER_NATIVE_STAGE_CLAIMS_SHA256:await sha256(canonical(changed))};
  await assert.rejects(issueNativeReview(changedEnv,{schema:NATIVE_INTENT_SCHEMA,claims:changed},f.id,f.key.privateKey,f.storage,now),/replay_drift/);
  await assert.rejects(verifyNativeReview(changedEnv,stage,f.id,f.key.publicKey,f.storage,now),/exact_owner_pin/);
});

test("native queue intent requires protected pin; actual crypto handoff verifies separately and reexports durable terminal",async()=>{
  const f=await nativeFixture(),c=f.intent.claims;
  const proposal={schema:"commandcenter.neutral.pi_signer_deployment_proposal.v1",action:"stage",request_id:c.request_id,review:f.intent};
  let stored=null,terminal=null,issues=0,dispatches=0,writes=0;
  const env={...f.env,PI_SIGNER_NATIVE_STAGE_CLAIMS_SHA256:"",PI_SIGNER_BRIDGE_QUEUE_ENABLED:"1",
    PI_SIGNER_BRIDGE_QUEUE_TOKEN:{get:async()=>"synthetic-fixture-token"},
    MAINTAINER:{
      readPiSignerStageReceipt:async id=>{assert.equal(id,c.request_id);return terminal;},
      stagePiSignerDeployment:async w=>{
        const verified=await verifyNativeReview(env,w,f.id,f.key.publicKey,f.storage,now);
        assert.deepEqual(verified,c);dispatches++;
        terminal={review_sha256:await sha256(canonical(verified)),
          receipt:{request_id:verified.request_id,secret_material_included:false,root_authority_granted:false,status:"STAGED_FIXTURE"}};
      }
    }};
  const issue=async intent=>{issues++;return issueNativeReview(env,intent,f.id,f.key.privateKey,f.storage,now);};
  const original=globalThis.fetch;
  const make=doc=>Response.json({sha:"a".repeat(40),encoding:"base64",content:Buffer.from(canonical(doc)).toString("base64")});
  globalThis.fetch=async(url,init={})=>{
    const u=new URL(url);assert.equal(u.origin,"https://api.github.com");
    if(u.pathname.endsWith("/signer-deployment-proposal.json")){
      assert.equal(u.searchParams.get("ref"),"pi-node-inbox");return make(proposal);
    }
    assert.ok(u.pathname.endsWith("/signer-deployment-results/"+c.request_id+".json"));
    if(init.method==="PUT"){
      const body=JSON.parse(init.body);assert.equal(body.branch,"pi-node-outbox");assert.equal(body.sha,undefined);
      writes++;stored=JSON.parse(Buffer.from(body.content,"base64").toString("utf8"));
      return Response.json({content:{sha:"a".repeat(40)}});
    }
    return stored?make(stored):new Response("",{status:404});
  };
  try{
    await assert.rejects(pollPiSignerDeploymentQueue(env),/native_review_rpc_missing/);
    await assert.rejects(pollPiSignerDeploymentQueue(env,issue),/exact_owner_pin/);
    assert.equal(dispatches,0);assert.equal(writes,0);
    env.PI_SIGNER_NATIVE_STAGE_CLAIMS_SHA256=f.env.PI_SIGNER_NATIVE_STAGE_CLAIMS_SHA256;
    assert.equal((await pollPiSignerDeploymentQueue(env,issue)).status,"RECEIPT_VERIFIED");
    assert.equal(issues,2);assert.equal(dispatches,1);assert.equal(writes,1);
    env.PI_SIGNER_NATIVE_REVIEW_ENABLED="0";
    assert.equal((await pollPiSignerDeploymentQueue(env)).status,"RECEIPT_VERIFIED");
    assert.equal(issues,2);assert.equal(dispatches,1);assert.equal(writes,1);
    assert.equal(stored.proposal_sha256,await sha256(canonical(proposal)));
  }finally{globalThis.fetch=original;}
});
