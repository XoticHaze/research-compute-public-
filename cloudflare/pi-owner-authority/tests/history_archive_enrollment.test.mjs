import assert from 'node:assert/strict';
import {unsignedHistoryArchiveGrant,validatePiHistoryArchiveEnrollment,canonicalPiJson} from './pi_owner_approval.js';
const now=Date.parse('2026-12-23T12:00:00Z');
const q={schema:'commandcenter.pi.history_archive.enrollment.v1',node_id:'cc-pi4',request_id:'archive-fixture-0001',action:'pi.storage.archive_egress.enroll',expected_release:'r123456789abc',scope:'PRE_DECEMBER_27ABC_HISTORY_CIPHERTEXT_ONLY',policy_source_sha256:'a'.repeat(64),created_at:new Date(now).toISOString(),expires_at:new Date(now+600000).toISOString(),source_repo:'XoticHaze/CommandCenter-gate-control',stage_branch:'pi-node-history-stage',initial_stage_head:'b'.repeat(40),head_repo:'XoticHaze/CommandCenter',head_branch:'pi-history-archive-head',head_path:'head.json',initial_recipient_head_revision:'c'.repeat(40),source_attestation_public_sha256:'d'.repeat(64),recipient_public_b64:Buffer.alloc(32,1).toString('base64'),ack_public_b64:Buffer.alloc(32,2).toString('base64'),cutoff:'20261201T000000Z'};
const a=await unsignedHistoryArchiveGrant(q);
assert.equal((await validatePiHistoryArchiveEnrollment(a,q,now)).request_id,q.request_id);
for(const changes of [{stage_branch:'main'},{head_repo:'public'},{scope:'ANY'},{recipient_public_b64:q.ack_public_b64},{initial_recipient_head_revision:'x'},{expires_at:new Date(now+3600000).toISOString()},{cutoff:'20270101T000000Z'}]){
 const r={...q,...changes};await assert.rejects(validatePiHistoryArchiveEnrollment(await unsignedHistoryArchiveGrant(r),r,now));
}
const rev={schema:q.schema,node_id:q.node_id,request_id:'archive-fixture-revoke',action:'pi.storage.archive_egress.revoke',expected_release:q.expected_release,scope:q.scope,policy_source_sha256:q.policy_source_sha256,created_at:q.created_at,expires_at:q.expires_at,enrollment_id:q.request_id};
assert.equal((await validatePiHistoryArchiveEnrollment(await unsignedHistoryArchiveGrant(rev),rev,now)).request_id,rev.request_id);
await assert.rejects(validatePiHistoryArchiveEnrollment(a,rev,now));
console.log('10 signer validator cases passed',a.request_sha256);
console.log(JSON.stringify({request:q,canonical:canonicalPiJson(q),approval:a}));
