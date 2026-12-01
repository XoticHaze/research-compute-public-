import test from "node:test";
import assert from "node:assert/strict";
import {webcrypto} from "node:crypto";
import {ACCOUNT,TARGET,FILES,SCHEMA,canonical,sha256,reviewPayload,verifyReview,validateReview} from "../src/pi-signer-deploy-review.mjs";
import {pollPiSignerDeploymentQueue} from "../src/pi-signer-deploy-queue.mjs";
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
async function fakeStage(exercise,{failPost=false,drift=false}={}){
  const raw=Object.fromEntries(FILES.map(n=>[n,new TextEncoder().encode("synthetic module "+n)]));
  const files=Object.fromEntries(await Promise.all(FILES.map(async n=>[n,await sha256(raw[n])])));
  const release={source_sha:"b".repeat(40),files,package_sha256:await sha256(canonical(files))};
  const bindings=[{name:"PI_OWNER_APPROVER",type:"durable_object_namespace",class_name:"PiOwnerApprovalState",namespace_id:"fixture-do"},
    {name:"PI_OWNER_ACCESS_AUD",type:"plain_text",text:"fixture-aud"},
    {name:"PI_OWNER_SIGNER_ALLOWED_EMAILS",type:"plain_text",text:"fixture@example.invalid"},
    {name:"PI_OWNER_QUEUE_GITHUB_TOKEN",type:"secret_text"},
    {name:"PI_OWNER_ENROLLED_PUB_SHA256",type:"plain_text",text:"a".repeat(64)}];
  const runtime={compatibility_date:"2026-11-13",compatibility_flags:[],exports:{PiOwnerApprovalState:{type:"durable-object",storage:"sqlite",state:"created"}}};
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
