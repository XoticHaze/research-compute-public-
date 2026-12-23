// Review-only: owner loads an exact inert source template and receives a
// newly bounded request. Never signs, dispatches, mutates the queue or
// silently reuses an expired request. Native root remains authoritative.
import {canonicalPiJson,validatePiCloudRootReleaseApproval} from './pi_owner_approval.js';
const hex=(n)=>new RegExp('^[a-f0-9]{'+n+'}$');
const id=/^[A-Za-z0-9._:-]{6,100}$/;
const te=new TextEncoder();
const sha=async b=>[...new Uint8Array(await crypto.subtle.digest('SHA-256',b))].map(x=>x.toString(16).padStart(2,'0')).join('');
export async function freshRootReviewFromTemplate(template,{readPriorRequest,readPriorTerminal,readManifest,now=Date.now(),randomBytes=()=>crypto.getRandomValues(new Uint8Array(8))}){
 const fields=['schema','node_id','source_repo','source_sha','expected_release','manifest_sha256','predecessor_receipt_id'];
 if(!template||Object.keys(template).length!==fields.length||!fields.every(k=>Object.hasOwn(template,k))||
    template.schema!=='commandcenter.pi.root_release.review_template.v1'||template.node_id!=='cc-pi4'||
    template.source_repo!=='XoticHaze/CommandCenter'||!hex(40).test(template.source_sha)||!/^r[a-f0-9]{12}$/.test(template.expected_release)||
    !hex(64).test(template.manifest_sha256)||!id.test(template.predecessor_receipt_id))throw Error('root_review_template_scope_held');
 const prior=await readPriorRequest();
 if(prior?.request_id!==template.predecessor_receipt_id||prior?.action!=='pi.release.apply'||prior?.node_id!=='cc-pi4')
   throw Error('root_review_template_prior_request_changed');
 const receipt=await readPriorTerminal(prior.request_id);
 // Never generate a new ID for a pending, failed, mismatched or already
 // superseded accepted predecessor. A failure requires fresh source review.
 if(receipt?.root_receipt_verified!==true||receipt.status!=='passed'||receipt.replay_allowed!==false||
    receipt.request_id!==prior.request_id||receipt.source_sha!==prior.source_sha||receipt.predecessor!==prior.expected_release||
    receipt.accepted_generation!==template.expected_release)throw Error('root_review_template_prior_terminal_held');
 const raw=await readManifest(template.source_sha);
 if(!(raw instanceof Uint8Array)||raw.length<1||raw.length>20000||await sha(raw)!==template.manifest_sha256)
    throw Error('root_review_template_artifact_hash_held');
 const manifest=JSON.parse(new TextDecoder().decode(raw));
 if(manifest?.schema!=='commandcenter.pi.release_artifact.v1'||manifest.source_repo!==template.source_repo||
    manifest.source_sha!==template.source_sha||manifest.source_ref!=='main'||manifest.expected_release!==template.expected_release||
    !manifest.files||Array.isArray(manifest.files)||Object.keys(manifest.files).length!==manifest.file_count||
    manifest.file_count<23||manifest.file_count>80)throw Error('root_review_template_artifact_identity_held');
 const nonce=randomBytes();
 if(!(nonce instanceof Uint8Array)||nonce.length!==8)throw Error('root_review_template_nonce_held');
 const suffix=[...nonce].map(x=>x.toString(16).padStart(2,'0')).join('');
 const request={schema:'commandcenter.pi.release_request.v1',node_id:'cc-pi4',request_id:'ccpi2-'+template.manifest_sha256+'-'+suffix,
   action:'pi.release.apply',source_repo:template.source_repo,source_sha:template.source_sha,expected_release:template.expected_release,
   created_at:new Date(now).toISOString(),expires_at:new Date(now+9*60*1000).toISOString()};
 if(request.request_id===prior.request_id)throw Error('root_review_template_replay_held');
 const approval={schema:'commandcenter.pi.release_request_approval.v1',request_id:request.request_id,source_sha:request.source_sha,expected_release:request.expected_release,expires_at:request.expires_at};
 await validatePiCloudRootReleaseApproval(approval,request,now);
 return {schema:'commandcenter.pi.pending_root_review.v1',request,review_only:true,cloudflare_signature_issued:false,queue_mutation_attempted:false};
}
