import test from 'node:test';
import assert from 'node:assert/strict';
import {boundedPlan} from '../src/native-static-bounded-plan.mjs';
const A={path:'/index.html',bytes:3,hash:'a'.repeat(32),sha256:'a'.repeat(64),mime:'text/html'};
const B={path:'/m.glb',bytes:7,hash:'b'.repeat(32),sha256:'b'.repeat(64),mime:'model/gltf-binary'};
const L={maxFiles:1000,maxFileBytes:25*1024*1024,maxTotalBytes:1024*1024*1024,maxBucketEncodedBytes:32*1024*1024,maxBucketObjects:32};
test('cache hit, missing object and deduplicated alias',()=>{
 assert.equal(boundedPlan([A,B],[],L).missingObjects,0);
 assert.equal(boundedPlan([A,B],[[B.hash]],L).buckets[0].encodedBytes,12);
 assert.equal(boundedPlan([A,B,{...B,path:'/copy.glb'}],[[B.hash]],L).objectCount,2);
});
test('reject conflicting identities, paths and provider buckets',()=>{
 assert.throws(()=>boundedPlan([A,A],[],L),/static_entry_invalid/);
 assert.throws(()=>boundedPlan([A,B,{...B,path:'/copy.glb',bytes:8}],[],L),/static_content_id_collision/);
 assert.throws(()=>boundedPlan([A,B],[['c'.repeat(32)]],L),/static_bucket_unknown_or_duplicate/);
 assert.throws(()=>boundedPlan([A,B],[[B.hash],[B.hash]],L),/static_bucket_unknown_or_duplicate/);
 assert.throws(()=>boundedPlan([A,B],[[]],L),/static_bucket_count_limit/);
 assert.throws(()=>boundedPlan([A,{...B,path:'/../m.glb'}],[],L),/static_entry_invalid/);
});
test('reject unsafe executor budgets',()=>{
 assert.throws(()=>boundedPlan([A,B],[[B.hash]],{...L,maxBucketEncodedBytes:11}),/static_bucket_encoded_limit/);
 assert.throws(()=>boundedPlan([A],[],{...L,maxBucketObjects:50}),/static_limits_invalid/);
 assert.throws(()=>boundedPlan([A,{...B,bytes:26*1024*1024}],[],L),/static_entry_invalid/);
});
test('production-scale metadata only, no asset bytes retained by planner',()=>{
 const rows=[A,...Array.from({length:419},(_,i)=>({...B,path:'/model-'+i+'.glb',hash:(i+1).toString(16).padStart(32,'0'),sha256:(i+1).toString(16).padStart(64,'0'),bytes:1700000}))];
 const p=boundedPlan(rows,[[rows[419].hash]],L);
 assert.equal(p.pathCount,420);assert.equal(p.objectCount,420);assert.equal(p.missingObjects,1);
 assert.equal(p.missingBytes,1700000);
});
