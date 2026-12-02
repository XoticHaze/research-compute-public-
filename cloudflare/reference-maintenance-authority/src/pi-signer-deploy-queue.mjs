// Fixed private Git proposal and receipt transport, not an approval source.
// The existing authority cron consumes only explicit stage review envelopes.
import {canonical,sha256,exactFields,validateRelease,verifyReview,NATIVE_INTENT_SCHEMA,NATIVE_REVIEW_SCHEMA} from "./pi-signer-deploy-review.mjs";
const REPO="https://api.github.com/repos/XoticHaze/CommandCenter-gate-control/contents/";
const PROPOSAL="pi-node/signer-deployment-proposal.json";
const OUT="pi-node/signer-deployment-results/";
const idPattern=/^pisig-(prepare|stage|promote)-[a-f0-9]{32}$/;
function need(ok,code){if(!ok)throw Error(code);}
function b64(bytes){return btoa(String.fromCharCode(...bytes));}
async function api(token,path,ref,doc){
  need(path===PROPOSAL&&ref==="pi-node-inbox"&&doc===undefined ||
       path.startsWith(OUT)&&idPattern.test(path.slice(OUT.length,-5))&&path.endsWith(".json")&&ref==="pi-node-outbox",
       "pi_signer_bridge_queue_path_rejected");
  const r=await fetch(REPO+path+(doc===undefined?"?ref="+ref:""),{
    method:doc===undefined?"GET":"PUT",
    headers:{authorization:"Bearer "+token,accept:"application/vnd.github+json",
      "user-agent":"commandcenter-neutral-signer-bridge-v1","x-github-api-version":"2022-11-28",
      ...(doc===undefined?{}:{"content-type":"application/json"})},
    redirect:"error",...(doc===undefined?{}:{body:JSON.stringify({message:"neutral signer bridge immutable receipt",
      branch:ref,content:b64(new TextEncoder().encode(canonical(doc)))})})});
  if(doc===undefined&&r.status===404)return null;
  if(doc!==undefined&&(r.status===409||r.status===422))return {conflict:true};
  need(r.ok,"pi_signer_bridge_queue_http_"+r.status);
  const j=await r.json();
  if(doc!==undefined){
    need(/^[a-f0-9]{40}$/.test(j?.content?.sha||""),"pi_signer_bridge_queue_write_unverified");return {sha:j.content.sha};
  }
  need(j.encoding==="base64"&&typeof j.content==="string"&&j.content.length<=32768&&/^[a-f0-9]{40}$/.test(j.sha||""),"pi_signer_bridge_queue_snapshot_invalid");
  const raw=Uint8Array.from(atob(j.content.replace(/\s/g,"")),c=>c.charCodeAt(0));
  need(raw.length<=16384,"pi_signer_bridge_queue_body_too_large");
  return {sha:j.sha,doc:JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(raw))};
}
export async function pollPiSignerDeploymentQueue(env,issueNative=null){
  if(env?.PI_SIGNER_BRIDGE_QUEUE_ENABLED!=="1")return {status:"DISABLED"};
  need(typeof env.PI_SIGNER_BRIDGE_QUEUE_TOKEN?.get==="function","pi_signer_bridge_queue_binding_missing");
  const token=await env.PI_SIGNER_BRIDGE_QUEUE_TOKEN.get();
  need(typeof token==="string"&&token.length>=20,"pi_signer_bridge_queue_credential_unavailable");
  const proposal=await api(token,PROPOSAL,"pi-node-inbox");
  if(!proposal)return {status:"NO_PROPOSAL"};
  const p=proposal.doc;
  need(p?.schema==="commandcenter.neutral.pi_signer_deployment_proposal.v1"&&idPattern.test(p.request_id||""),"pi_signer_bridge_proposal_invalid");
  const path=OUT+p.request_id+".json",proposalHash=await sha256(canonical(p));
  const m=env.MAINTAINER;
  need(m,"pi_signer_bridge_maintainer_binding_missing");
  let receipt;
  if(p.action==="prepare"){
    exactFields(p,["schema","action","request_id","release"]);
    need(p.request_id.startsWith("pisig-prepare-"),"pi_signer_bridge_action_mismatch");
    validateRelease(p.release);
    const previous=await api(token,path,"pi-node-outbox");
    if(previous){
      need(previous.doc?.proposal_sha256===proposalHash,"pi_signer_bridge_receipt_replay_drift");
      return {status:"EXISTING_READONLY_RECEIPT"};
    }
    receipt=await m.preparePiSignerDeployment(p.release);
  }else if(["stage","promote"].includes(p.action)){
    exactFields(p,["schema","action","request_id","review"]);
    const claims=p.review?.claims;
    need(p.request_id.startsWith("pisig-"+p.action+"-")&&claims?.request_id===p.request_id
      &&claims.action===p.action,"pi_signer_bridge_action_mismatch");
    const read=p.action==="stage"?"readPiSignerStageReceipt":"readPiSignerPromoteReceipt";
    const dispatch=p.action==="stage"?"stagePiSignerDeployment":"promotePiSignerDeployment";
    const reviewHash=await sha256(canonical(claims));
    // A completed stage can be exported after approval expiry without replay.
    // Only the independently stored maintainer terminal is authoritative.
    let durable=await m[read](p.request_id);
    if(!durable){
      need(!(await api(token,path,"pi-node-outbox")),"pi_signer_bridge_unbacked_git_receipt");
      let reviewed=p.review;
      if(p.review?.schema===NATIVE_INTENT_SCHEMA){
        need(typeof issueNative==="function","pi_signer_native_review_rpc_missing");
        reviewed=await issueNative(p.review);
        need(reviewed?.schema===NATIVE_REVIEW_SCHEMA&&canonical(reviewed.claims)===canonical(claims),
             "pi_signer_native_review_binding_mismatch");
      }else{
        await verifyReview(env,p.review);
      }
      await m[dispatch](reviewed);
      durable=await m[read](p.request_id);
    }
    need(durable?.review_sha256===reviewHash&&durable.receipt?.request_id===p.request_id,"pi_signer_bridge_terminal_binding_mismatch");
    receipt=durable.receipt;
  }else throw Error("pi_signer_bridge_action_rejected");
  need(receipt?.secret_material_included===false&&receipt.root_authority_granted===false,"pi_signer_bridge_receipt_rejected");
  const out={schema:"commandcenter.neutral.pi_signer_deployment_queue_receipt.v1",
    request_id:p.request_id,proposal_sha256:proposalHash,receipt,secret_material_included:false};
  let old=await api(token,path,"pi-node-outbox");
  if(!old){
    await api(token,path,"pi-node-outbox",out);
    old=await api(token,path,"pi-node-outbox");
  }
  need(old&&canonical(old.doc)===canonical(out),"pi_signer_bridge_receipt_readback_mismatch");
  return {status:"RECEIPT_VERIFIED",request_id:p.request_id,receipt_blob:old.sha};
}
