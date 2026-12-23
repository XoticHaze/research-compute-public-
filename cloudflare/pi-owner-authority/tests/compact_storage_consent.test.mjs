import test from 'node:test';
import assert from 'node:assert/strict';
import {webcrypto} from 'node:crypto';
import {validatePiHistoryStorageConsent} from '../src/pi_owner_approval.js';
globalThis.crypto ??= webcrypto;
const scope='VERIFIED_CLOSED_MARKET_EQUITY_IDLE_ONLY';
const helper='f114e4409079bd35e67fdfa043e102b03345f367';
function fixture(action='pi.storage.maintenance_consent.apply_standing'){
 const now=Date.now();
 const req={schema:'commandcenter.pi.history_storage_request.v1',node_id:'cc-pi4',request_id:'compact-idle-fixture-01',
  action,expected_release:'r123456789abc',helper_git_blob:helper,scope,created_at:new Date(now-1000).toISOString(),
  expires_at:new Date(now+60000).toISOString()};
 return [req,{...req,schema:'commandcenter.pi.history_storage_grant.v1'},now];
}
test('compact scope signed once standing, can revoke',async()=>{
 for(const action of ['pi.storage.maintenance_consent.apply_standing','pi.storage.maintenance_consent.revoke']){
  const [r,g,now]=fixture(action);assert.equal((await validatePiHistoryStorageConsent(g,r,now)).request_id,r.request_id);
 }
});
test('no timed compact or scope/identity interchange',async()=>{
 const [r,g,now]=fixture('pi.storage.maintenance_consent.apply');
 await assert.rejects(validatePiHistoryStorageConsent(g,r,now),/scope_mismatch/);
 const [a,b,t]=fixture();await assert.rejects(validatePiHistoryStorageConsent({...b,scope:'LOSSLESS_IDENTICAL_27A_27B_ONLY'},a,t),/scope_mismatch/);
 await assert.rejects(validatePiHistoryStorageConsent({...b,helper_git_blob:'d83c712b657a2e1b40c1a829ced48ab49de4da8f'},{...a,helper_git_blob:'d83c712b657a2e1b40c1a829ced48ab49de4da8f'},t),/scope_mismatch/);
 await assert.rejects(validatePiHistoryStorageConsent({...b,action:'pi.storage.maintenance_consent.revoke'},a,t),/scope_mismatch/);
});
