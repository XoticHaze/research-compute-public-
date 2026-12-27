import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import {SourceExchange} from '../cloudflare/fleet-authority/src/source_exchange.js';
import {resolvePiImageCandidate, PI_GHCR_OPAQUE_PUBLISH_IDENTITY} from '../cloudflare/fleet-authority/src/pi_opaque_ghcr.js';
const nowMs=Date.parse('2026-12-22T10:40:00Z'), expiry='2026-12-22T11:10:00Z';
const sha='a'.repeat(40), selectorBlob='b'.repeat(40), registryBlob='c'.repeat(40), candidateBlob='d'.repeat(40), receipt='e'.repeat(64);
const packageId=101, packageName='ghcr.io/xotichaze/fixture-gateway-private';
const selector={schema:'mmibkr.pi_ghcr_gateway_campaign_selector.v1',role:'GATEWAY',candidate_blob:candidateBlob,role_registry_blob:registryBlob,campaign_id:'fixture-campaign-1',expires_at:expiry,owner_admission_receipt_sha256:receipt};
const registry={schema:'mmibkr.pi_ghcr_gateway_role_registry.v1',status:'OWNER_APPROVED_GATEWAY_PUBLISHER_SCOPE',role:'GATEWAY',target_registry:packageName,package_id:packageId,visibility:'private',publisher_workflow_ref:PI_GHCR_OPAQUE_PUBLISH_IDENTITY.workflow_ref,source_repository:'XoticHaze/mm-IBKR',owner_admission_receipt_sha256:receipt,encrypted_transport_admitted:true,profile:'gateway_controller_overlay'};
const candidate={schema:'mmibkr.pi_gateway_ghcr_release_candidate.v1',role:'GATEWAY',approval_level:'GHCR_PRIVATE_IMAGE_BUILD_AND_PUBLISH_ONLY_NOT_RUNTIME_OR_BROKER_APPROVAL',source_repository:'XoticHaze/mm-IBKR',source_sha:sha,source_branch_at_review:'release/pi-gateway-fixture',source_branch_head_at_review:sha,require_exact_commit_sha:true,target_registry:packageName,target_visibility:'private',package_id:packageId,platform:'linux/arm64',profile:'gateway_controller_overlay',parent_image:'ghcr.io/code-hustler-ft3d/ibg-controller@sha256:'+'f'.repeat(64),controller_git_blob:'1'.repeat(40),controller_sha256:'2'.repeat(64),context_sha256:'3'.repeat(64),campaign_id:selector.campaign_id,owner_admission_receipt_sha256:receipt,release_expiry_utc:expiry,approval_not_sufficient_for_live:true};
const mockResponse=(doc,status=200)=>({ok:status===200,status,json:async()=>doc});
const file=(doc,blob)=>mockResponse({encoding:'base64',sha:blob,content:Buffer.from(JSON.stringify(doc)).toString('base64')});
function fixture(opts={}){
 const calls=[];const f=async(url)=>{
   calls.push(url);
   if(url.includes('ghcr_release_campaign_current'))return opts.missing?mockResponse({},404):opts.selectorError?mockResponse({},403):file({...selector,...opts.selector},selectorBlob);
   if(url.includes('ghcr_role_registry_current'))return file({...registry,...opts.registry},opts.registryBlob||registryBlob);
   if(url.includes('split-gateway/ghcr_release_candidate_current'))return file({...candidate,...opts.candidate},opts.candidateBlob||candidateBlob);
   if(url.includes('/git/ref/heads/'))return mockResponse({object:{sha:opts.branchHead||sha}});
   if(url.includes('pi-bot/ghcr_release_candidate_current'))return file({schema:'mmibkr.pi_ghcr_release_candidate.v1',approval_level:'GHCR_PRIVATE_IMAGE_BUILD_AND_PUBLISH_ONLY_NOT_RUNTIME_OR_BROKER_APPROVAL',source_repository:'XoticHaze/mm-IBKR',source_sha:sha,source_branch_at_review:'release/pi-bot-fixture',source_branch_head_at_review:sha,require_exact_commit_sha:true,target_registry:'ghcr.io/xotichaze/mmibkr-pi-canonical-private-20261030',target_visibility:'private',platform:'linux/arm64',dockerfile:'deploy/pi-bot/Dockerfile',approval_not_sufficient_for_live:true,native_brokerless_suites:['test_pi_root_external_baseline_owner_epoch_20261106','test_pi_canonical_live_fill_commit_bridge_20261106','test_pi_canonical_pending_live_fill_recovery_20261106','test_pi_canonical_account_margin_cap_bridge_20261106','test_pi_canonical_margin_call_binding_20261106','test_selected_runtime_live_execution_ledger_v1'],release_expiry_utc:expiry},candidateBlob);
   throw Error('unexpected path');
 };return {calls,fetchImpl:f,run:()=>resolvePiImageCandidate({MMIBKR_PRIVATE_SOURCE_TOKEN:'fixture'},{fetchImpl:f,nowMs})};
}
test('legacy BOT exact fallback on absent private selector',async()=>{let f=fixture({missing:true});let x=await f.run();assert.equal(x.source_sha,sha);assert.equal(x.native_brokerless_suites.length,6);assert.equal(x.role,undefined);assert.equal(f.calls.length,3);});
test('gateway same authorized resolver with fixed private registry',async()=>{let f=fixture();let x=await f.run();assert.equal(x.role,'GATEWAY');assert.equal(x.package_id,packageId);assert.equal(x.target_registry,packageName);assert.equal(x.broker_authorized,false);assert.equal(f.calls.length,4);});
test('malformed/forbidden selector never falls back to BOT',async()=>{for(const opts of [{selectorError:true},{selector:{role:'BOT'}},{selector:{expires_at:'2000-01-01T00:00:00Z'}},{selector:{unexpected:'data'}}]){const f=fixture(opts);await assert.rejects(f.run());assert.equal(f.calls.some(x=>x.includes('pi-bot/')),false);}});
test('registry blob or scope mismatch held',async()=>{for(const opts of [{registryBlob:'9'.repeat(40)},{registry:{encrypted_transport_admitted:false}},{registry:{target_registry:'ghcr.io/xotichaze/mmibkr-pi-canonical-private-20261030'}},{registry:{visibility:'public'}},{registry:{publisher_workflow_ref:'unrelated'}}])await assert.rejects(fixture(opts).run());});
test('candidate role/package/campaign/branch drift held',async()=>{for(const opts of [{candidateBlob:'9'.repeat(40)},{candidate:{package_id:999}},{candidate:{campaign_id:'other-campaign-id'}},{candidate:{source_branch_at_review:'release/pi-bot-fixture'}},{candidate:{approval_not_sufficient_for_live:false}},{branchHead:'9'.repeat(40)}])await assert.rejects(fixture(opts).run());});
test('same source HTTP and DO exact guards retained',()=>{const after=fs.readFileSync(new URL('../cloudflare/fleet-authority/src/source_exchange.js',import.meta.url),'utf8');for(const needle of ['const approved = await resolvePiImageCandidate(env);','const candidate = await resolvePiImageCandidate(this.env);','opaqueApprovedExactSource = candidate.source_sha === sourceSha;','if (approved.source_sha !== sourceSha)'])assert.ok(after.includes(needle));assert.ok(after.includes("schema: 'mmibkr.pi_ghcr_opaque_candidate.v2'"));});

test('real DO grant and attestation share exact live role and claim; reject changed authority and replay',async()=>{
 const oldFetch=globalThis.fetch, oldNow=Date.now;
 const state=new Map();let opt={};Date.now=()=>nowMs;
 globalThis.fetch=(url)=>fixture(opt).fetchImpl(url);
 const doObj=new SourceExchange({storage:{
   get:async key=>state.get(key),put:async (key,value)=>state.set(key,value),
   delete:async key=>state.delete(key),list:async ({prefix})=>new Map([...state].filter(([k])=>k.startsWith(prefix))),
 }},{MMIBKR_PRIVATE_SOURCE_TOKEN:'fixture'});
 const headers={'x-mmibkr-source-role':'consumer','x-mmibkr-oidc-repository':PI_GHCR_OPAQUE_PUBLISH_IDENTITY.repository,
   'x-mmibkr-oidc-ref':PI_GHCR_OPAQUE_PUBLISH_IDENTITY.ref,'x-mmibkr-oidc-workflow-ref':PI_GHCR_OPAQUE_PUBLISH_IDENTITY.workflow_ref,
   'x-mmibkr-oidc-event':'push','x-mmibkr-oidc-run-id':'12345','x-mmibkr-oidc-run-attempt':'1','content-type':'application/json'};
 const streamId='11111111-1111-4111-8111-111111111111';
 const grant={schema:'mmibkr-fleet-private-source-stream-v1',source_sha:sha,stream_id:streamId,expected_archive_bytes:5};
 const attest={schema:'mmibkr-fleet-private-source-attest-v1',source_sha:sha,stream_id:streamId,archive_sha256:'4'.repeat(64),archive_bytes:5};
 const call=(phase,body,h={})=>doObj.fetch(new Request('https://internal/v1/source-vault/private-archive/'+phase,{method:'POST',headers:{...headers,...h},body:JSON.stringify(body)}));
 try{
   assert.equal((await call('grant',grant)).status,201);
   assert.ok(state.get('streamgrant:12345').opaque_candidate_binding);
   assert.equal((await call('attest',attest,{'x-mmibkr-oidc-run-attempt':'2'})).status,409);
   opt={branchHead:'9'.repeat(40)};
   assert.equal((await call('attest',attest)).status,409);
   opt={};
   assert.equal((await call('attest',{...attest,archive_bytes:6})).status,409);
   assert.equal((await call('attest',attest)).status,200);
   assert.equal(state.has('streamgrant:12345'),false);
   assert.ok(state.has('attest:'+sha+':'+attest.archive_sha256));
   assert.equal((await call('attest',attest)).status,409);
   opt={selector:{expires_at:'2000-01-01T00:00:00Z'}};
   assert.equal((await call('grant',grant)).status,400);
 } finally {globalThis.fetch=oldFetch;Date.now=oldNow;}
});
