import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createHash} from 'node:crypto';
import {canonicalPiJson,publishPiRootReleaseGrant} from '../src/pi_owner_approval.js';

const grantPath='pi-node/release-signed-approval.json';
const requestPath='pi-node/release-request.json';
const env={PI_OWNER_QUEUE_GITHUB_TOKEN:'synthetic-fixture-only-no-live-token'};
const id='ccpi2-'+'a'.repeat(64)+'-'+'b'.repeat(16);
const iso=t=>new Date(t).toISOString();
function fixture(){
  const request={request_id:id,expires_at:iso(Date.now()+300000),source_sha:'c'.repeat(40),expected_release:'r'+'d'.repeat(12)};
  const grant={...request,key_id:'synthetic-only',signature_b64:'synthetic-only'};
  return {request,grant};
}
function snapshot(raw){
  const sha=createHash('sha1').update('blob '+Buffer.byteLength(raw)+'\0').update(raw).digest('hex');
  return {sha,encoding:'base64',content:Buffer.from(raw).toString('base64')};
}
const previous=snapshot(canonicalPiJson({request_id:'ccpi2-'+'e'.repeat(64)+'-'+'f'.repeat(16),expires_at:iso(Date.now()-300000)}));
async function mailbox(mode,exercise){
  const original=globalThis.fetch;const files=new Map([[grantPath,previous],[requestPath,previous]]);
  const commits=new Map(),writes=[],reads=[];let grantReadCount=0,expired=false;const realNow=Date.now;
  globalThis.fetch=async(raw,opts={})=>{
    const u=new URL(raw),path=u.pathname.split('/contents/')[1],ref=u.searchParams.get('ref');
    assert.ok([grantPath,requestPath].includes(path));
    if(opts.method==='PUT'){
      const body=JSON.parse(opts.body);assert.equal(body.branch,'pi-node-inbox');assert.equal(body.sha,files.get(path).sha);
      const value=snapshot(Buffer.from(body.content,'base64').toString('utf8'));
      const commit=(path===grantPath?'1':'2').repeat(40);files.set(path,value);commits.set(commit,new Map(files));writes.push(path);
      return Response.json({content:{sha:value.sha},...(mode==='missing-commit'?{}:{commit:{sha:commit}})});
    }
    assert.match(opts.headers['cache-control'],/no-cache/);
    reads.push({path,ref});
    if(ref!=='pi-node-inbox'){
      assert.ok(commits.has(ref));
      if(mode==='immutable-mismatch' && path===grantPath)return Response.json(previous);
      return Response.json(commits.get(ref).get(path));
    }
    if(path===grantPath && writes.includes(grantPath) && !writes.includes(requestPath)){
      grantReadCount++;
      if(mode==='stale-once' && grantReadCount===1)return Response.json(previous);
      if(mode==='always-stale')return Response.json(previous);
      if(mode==='conflict')return Response.json(snapshot(canonicalPiJson({request_id:'ccpi2-'+'9'.repeat(64)+'-'+'8'.repeat(16),expires_at:iso(Date.now()+300000)})));
      if(mode==='expire' && !expired){expired=true;Date.now=()=>realNow()+600000;}
    }
    return Response.json(files.get(path));
  };
  try{await exercise({files,writes,reads,grantReads:()=>grantReadCount});}
  finally{globalThis.fetch=original;Date.now=realNow;}
}
test('immutable readback + one stale branch GET recovers without duplicate PUT',async()=>{
  await mailbox('stale-once',async({writes,reads,grantReads})=>{
    const {request,grant}=fixture();
    const r=await publishPiRootReleaseGrant(env,request,grant);
    assert.deepEqual(writes,[grantPath,requestPath]);assert.equal(grantReads(),2);
    assert.equal(reads.filter(r=>r.ref==='1'.repeat(40)).length,1);
    assert.equal(reads.filter(r=>r.ref==='2'.repeat(40)).length,1);
    assert.equal(r.root_receipt_verified,false);
    const second=await publishPiRootReleaseGrant(env,request,grant);
    assert.equal(second.recovered_exact_same_id,true);assert.deepEqual(writes,[grantPath,requestPath]);
  });
});
for(const [mode,error] of [['immutable-mismatch','immutable_readback_mismatch'],['missing-commit','write_unverified'],['conflict','readback_conflict'],['always-stale','readback_mismatch'],['expire','not_fresh']]){
  test(mode+' holds executable request without repeating grant write',async()=>{
    await mailbox(mode,async({files,writes})=>{
      const {request,grant}=fixture();
      await assert.rejects(publishPiRootReleaseGrant(env,request,grant),new RegExp(error));
      assert.deepEqual(writes,[grantPath]);assert.equal(files.get(requestPath).sha,previous.sha);
    });
  });
}
