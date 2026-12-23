import assert from 'node:assert/strict';
import {unsignedHistoryRetentionGrant as unsigned,validatePiHistoryRetentionEnrollment as validate,canonicalPiJson} from './pi_owner_approval.js';
const now=Date.parse('2026-12-23T13:00:00Z');
const q={schema:'commandcenter.pi.history_retention.enrollment.v1',node_id:'cc-pi4',request_id:'retention-fixture-001',action:'pi.storage.retention.enroll',expected_release:'r123456789abc',scope:'PRE_DECEMBER_27ABC_ARCHIVED_PACKETS_ONLY',archive_enrollment_id:'archive-fixture-001',archive_source_sha256:'a'.repeat(64),recipient_key_id:'b'.repeat(64),ack_key_id:'c'.repeat(64),retention_source_sha256:'d'.repeat(64),consumer_audit_source_sha256:'e'.repeat(64),cutoff:'20261201T000000Z',created_at:new Date(now).toISOString(),expires_at:new Date(now+600000).toISOString()};
const a=await unsigned(q);assert.equal((await validate(a,q,now)).request_id,q.request_id);
for(const patch of [{scope:'ALL'},{cutoff:'20270101T000000Z'},{archive_enrollment_id:'x'},{recipient_key_id:q.ack_key_id},{archive_source_sha256:'bad'},{expires_at:new Date(now+3600000).toISOString()},{consumer_audit_source_sha256:'bad'}]){
 const r={...q,...patch};await assert.rejects(validate(await unsigned(r),r,now));
}
const r={schema:q.schema,node_id:q.node_id,request_id:'retention-fixture-revoke',action:'pi.storage.retention.revoke',expected_release:q.expected_release,scope:q.scope,retention_source_sha256:q.retention_source_sha256,retention_enrollment_id:q.request_id,created_at:q.created_at,expires_at:q.expires_at};
assert.equal((await validate(await unsigned(r),r,now)).request_id,r.request_id);await assert.rejects(validate(a,r,now));
console.log('10 retention signer validator cases passed',a.request_sha256);
console.log(JSON.stringify({request:q,canonical:canonicalPiJson(q),approval:a}));
