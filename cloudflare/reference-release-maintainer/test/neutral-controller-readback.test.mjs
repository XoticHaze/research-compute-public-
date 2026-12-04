import test from "node:test";
import assert from "node:assert/strict";
import {readNeutralControllerDeployment} from "../src/neutral-controller-readback.mjs";

const acct = "b33595eb85f346b0d1bf201810b4499a";
const requestId = "cc-neutral-controllers-ro-" + "1".repeat(32);
const token = "fixture_token_never_rendered";
const A = "reference-maintenance-authority-v1";
const M = "reference-release-maintainer-v1";
const V = "00000000-0000-0000-0000-000000000011";
const L = "00000000-0000-0000-0000-000000000012";
const D = "00000000-0000-0000-0000-000000000013";
const X = "00000000-0000-0000-0000-000000000014";
const ns = "a".repeat(32), otherNs = "b".repeat(32);
function env(overrides = {}) {
  return {CLOUDFLARE_ACCOUNT_ID:acct,NEUTRAL_CONTROLLER_READBACK_ENABLED:"1",
    NEUTRAL_CONTROLLER_READBACK_REQUEST_ID:requestId,
    NEUTRAL_CONTROLLER_READONLY_TOKEN:{async get(){return token;}},...overrides};
}
function fixture(options = {}) {
  const hits = [], reread = new Map();
  const read = async (url, init) => {
    hits.push({url,method:init.method});
    assert.equal(init.method,"GET");
    assert.equal(init.redirect,"error");
    assert.equal(init.headers.authorization,"Bearer " + token);
    assert.ok(init.signal instanceof AbortSignal);
    const origin = "https://api.cloudflare.com/client/v4/accounts/" + acct + "/workers/scripts/";
    assert.ok(url.startsWith(origin));
    const [worker, path, id] = url.slice(origin.length).split("/");
    assert.ok([A,M].includes(worker));
    let result;
    if (path === "deployments") {
      const n = (reread.get(worker) || 0) + 1;
      reread.set(worker,n);
      result = {deployments:[{id:options.drift && n === 2 ? X : D,created_on:"2026-12-03T01:00:00Z",
        versions:options.split ? [{version_id:V,percentage:50},{version_id:L,percentage:50}] : [{version_id:V,percentage:100}]}]};
      if (options.secondDeploymentAt) result.deployments.push({
        id:X,created_on:options.secondDeploymentAt,versions:[{version_id:L,percentage:100}]});
    } else if (path === "versions" && id) {
      assert.equal(id,V);
      const authority = worker === A;
      const bindings = [
        {name:authority ? "AUTHORITY_STATE":"MAINTENANCE_LEDGER",type:"durable_object_namespace",
          class_name:authority ? "AuthorityState":"MaintenanceLedger",
          namespace_id:authority || options.sameNamespace ? ns:otherNs,...options.durableFields},
        {name:authority ? "MAINTAINER":"MAINTENANCE_AUTHORITY",type:"service",
          service:options.peer || (authority ? M:A),...options.serviceFields},
        {name:"UNRELATED_SECRET",type:"secret_text",text:"never_return_this"},
      ];
      if (options.duplicate) bindings.push(bindings[0]);
      result = {id:V,resources:{bindings}};
    } else if (path === "versions") {
      result = {items:[{id:options.badLatest ? "invalid" : L}]};
    } else {
      assert.fail("unreviewed GET");
    }
    if (options.denied) throw Error("secret-laden provider error " + token);
    if (options.streamBytes) {
      const size = options.streamBytes;
      const encoder = new TextEncoder();
      return new Response(new ReadableStream({start(controller) {
        controller.enqueue(encoder.encode(JSON.stringify({success:true,result}).slice(0,-1)));
        // Valid JSON plus whitespace with or without a false Content-Length.
        controller.enqueue(new Uint8Array(size).fill(32));
        controller.enqueue(encoder.encode("}"));
        controller.close();
      }}),{headers:options.responseHeaders});
    }
    return new Response(JSON.stringify({success:true,result}),{headers:{"content-type":"application/json"}});
  };
  return {read,hits};
}
test("default off, wrong account and foreign request reject before touching custody",async()=>{
  const {read,hits}=fixture();
  let accesses=0;
  const binding={async get(){accesses++; return token;}};
  await assert.rejects(readNeutralControllerDeployment(env({NEUTRAL_CONTROLLER_READBACK_ENABLED:undefined,NEUTRAL_CONTROLLER_READONLY_TOKEN:binding}),requestId,read),/readback_disabled/);
  await assert.rejects(readNeutralControllerDeployment(env({CLOUDFLARE_ACCOUNT_ID:"other",NEUTRAL_CONTROLLER_READONLY_TOKEN:binding}),requestId,read),/wrong_account/);
  for (const bad of [A,"cc-neutral-controllers-ro-"+"2".repeat(32),{request_id:requestId}])
    await assert.rejects(readNeutralControllerDeployment(env({NEUTRAL_CONTROLLER_READONLY_TOKEN:binding}),bad,read),/request_not_admitted/);
  assert.equal(accesses,0);
  assert.equal(hits.length,0);
});
test("never falls back to live broker/signer editor bindings",async()=>{
  const {read,hits}=fixture();
  const editor={async get(){assert.fail("unrelated editor reused");}};
  await assert.rejects(readNeutralControllerDeployment(env({NEUTRAL_CONTROLLER_READONLY_TOKEN:undefined,BROKER_EDITOR_TOKEN:editor,PI_SIGNER_EDITOR_TOKEN:editor}),requestId,read),/readonly_custody_unavailable/);
  assert.equal(hits.length,0);
});
test("eight fixed GETs, sanitized snapshot only; no provider mutations or grant",async()=>{
  const {read,hits}=fixture();
  const result=await readNeutralControllerDeployment(env(),requestId,read);
  assert.equal(hits.length,8);
  assert.deepEqual(new Set(result.workers.map(x=>x.worker)),new Set([A,M]));
  assert.ok(result.workers.every(x=>x.active_version_id === V && x.latest_version_id === L && x.namespace_id === (x.worker===A?ns:otherNs)));
  assert.equal(result.provider_mutations,0);
  assert.equal(result.deployment_authorized,false);
  assert.equal(result.secret_material_included,false);
  assert.doesNotMatch(JSON.stringify(result),/fixture_token|UNRELATED_SECRET|never_return_this/);
});
test("split traffic and in-flight active version change are held",async()=>{
  for (const [options,reason] of [[{split:true},/split_or_ambiguous/],[{drift:true},/active_version_changed/]]) {
    const {read}=fixture(options);
    await assert.rejects(readNeutralControllerDeployment(env(),requestId,read),reason);
  }
});
test("replaced/duplicate peer or malformed latest version are held",async()=>{
  for (const [options,reason] of [[{peer:"unrelated"},/binding_identity_rejected/],[{duplicate:true},/expected_binding_not_unique/],[{badLatest:true},/latest_version_rejected/]]) {
    const {read}=fixture(options);
    await assert.rejects(readNeutralControllerDeployment(env(),requestId,read),reason);
  }
});
test("provider failure cannot echo credential or provider body",async()=>{
  const {read}=fixture({denied:true});
  await assert.rejects(readNeutralControllerDeployment(env(),requestId,read),
    {message:"neutral_controller_provider_read_failed"});
});
test("bounded JSON parses multiple chunks and rejects oversized actual bodies without trusting the header",async()=>{
  const valid=fixture({streamBytes:32});
  assert.equal((await readNeutralControllerDeployment(env(),requestId,valid.read)).workers.length,2);
  for (const responseHeaders of [undefined,{"content-length":"10"}]) {
    const big=fixture({streamBytes:512*1024,responseHeaders});
    await assert.rejects(readNeutralControllerDeployment(env(),requestId,big.read),
      {message:"neutral_controller_provider_read_failed"});
  }
});
test("oversized declared Content-Length also fails closed",async()=>{
  const big=fixture({streamBytes:32,responseHeaders:{"content-length":"524289"}});
  await assert.rejects(readNeutralControllerDeployment(env(),requestId,big.read),
    {message:"neutral_controller_provider_read_failed"});
});
test("first returned deployment is serving even when an older row lists a different version",async()=>{
  const {read}=fixture({secondDeploymentAt:"2026-12-03T00:59:00Z"});
  const result=await readNeutralControllerDeployment(env(),requestId,read);
  assert.ok(result.workers.every(w=>w.deployment_id===D&&w.active_version_id===V));
});
test("never reinterpret contradictory newer or tied rows as the active deployment",async()=>{
  for (const at of ["2026-12-03T01:00:01Z","2026-12-03T01:00:00Z"]) {
    const {read}=fixture({secondDeploymentAt:at});
    await assert.rejects(readNeutralControllerDeployment(env(),requestId,read),/split_or_ambiguous/);
  }
});

test("holds alternate service and Durable Object binding scopes",async()=>{
 for (const options of [
   {serviceFields:{environment:"staging"}},
   {durableFields:{environment:"shadow"}},
   {durableFields:{dispatch_namespace:"unreviewed"}},
 ]) {
   await assert.rejects(readNeutralControllerDeployment(env(),requestId,fixture(options).read),
                        /binding_identity_rejected/);
 }
});
test("accepts provider production spelling but not a shared controller namespace",async()=>{
 const normal=fixture({serviceFields:{environment:"production"},
                       durableFields:{environment:"production"}});
 assert.equal((await readNeutralControllerDeployment(env(),requestId,normal.read)).workers.length,2);
 await assert.rejects(readNeutralControllerDeployment(env(),requestId,fixture({sameNamespace:true}).read),
                      /controller_namespace_not_distinct/);
});
