// Fixed command in the EXISTING independently admitted issuer account only.
// Never run in public CI, chat local compute, cc-pi4 or arbitrary host custody.
// The local review and role admission are independent of Git transport.
import {constants,closeSync,fstatSync,fsyncSync,lstatSync,openSync,readFileSync,writeFileSync} from "node:fs";
import {createHash,createPrivateKey} from "node:crypto";
import {execFileSync} from "node:child_process";
import {canonical,sha256} from "./pi-signer-deploy-review.mjs";
import {reviewerIdentity,issueReviewedDeployment} from "./pi-signer-deploy-review-issuer.mjs";
const ROOT="/var/lib/commandcenter/pi-release-issuer";
const REPO="repos/XoticHaze/CommandCenter-gate-control/contents/";
const IN="pi-node-inbox",OUT="pi-node-outbox";
const INTENT="pi-node/signer-deployment-review-intent.json",PROPOSAL="pi-node/signer-deployment-proposal.json";
const REQUEST=/^pisig-(prepare|stage|promote)-[a-f0-9]{32}$/;
function need(ok,code){if(!ok)throw Error(code);}
function privateDir(path){const s=lstatSync(path);need(s.isDirectory()&&s.uid===process.getuid()&&(s.mode&0o077)===0,"protected_directory_required");}
function privateFile(path,max){
  const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW);
  try{const s=fstatSync(fd);need(s.isFile()&&s.uid===process.getuid()&&(s.mode&0o077)===0&&s.nlink===1&&s.size>0&&s.size<=max,"protected_file_required");return readFileSync(fd);}
  finally{closeSync(fd);}
}
function gh(path,put=null,missing=false){
  const args=["api","-H","Accept: application/vnd.github+json",path];
  if(put)args.push("--method","PUT","--input","-");
  try{return JSON.parse(execFileSync("gh",args,{input:put?JSON.stringify(put):undefined,encoding:"utf8",stdio:["pipe","pipe","pipe"],timeout:30000,maxBuffer:2000000}));}
  catch(e){if(missing&&e.status!==0&&/HTTP 404\b/.test(String(e.stderr)))return null;throw Error("github_transport_failed");}
}
function blob(path,branch,missing=false){
  const d=gh(REPO+path+"?ref="+branch,null,missing);if(!d)return null;
  need(d.encoding==="base64"&&typeof d.content==="string"&&Number.isInteger(d.size)&&d.size>0&&d.size<=16384,"queue_blob_shape");
  const raw=Buffer.from(d.content.replace(/\s/g,""),"base64");
  need(raw.length===d.size&&createHash("sha1").update("blob "+raw.length+"\0").update(raw).digest("hex")===d.sha,"queue_blob_integrity");
  return {sha:d.sha,doc:JSON.parse(raw.toString("utf8")),raw};
}
function bindOnce(review,wrapper){
  privateDir(ROOT+"/signer-deploy-review-bindings");
  const dir=ROOT+"/signer-deploy-review-bindings",path=dir+"/"+review.review_id+".json";
  const raw=Buffer.from(canonical({review_id:review.review_id,request_id:wrapper.claims.request_id,
    claims_sha256:review.claims_sha256,reviewer_spki_sha256:wrapper.reviewer_spki_sha256})+"\n");
  let fd;
  try{fd=openSync(path,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600);}
  catch(e){if(e.code!=="EEXIST")throw e;need(privateFile(path,4096).equals(raw),"review_already_bound");return;}
  try{writeFileSync(fd,raw);fsyncSync(fd);}finally{closeSync(fd);}
  const dfd=openSync(dir,constants.O_RDONLY|constants.O_DIRECTORY|constants.O_NOFOLLOW);
  try{fsyncSync(dfd);}finally{closeSync(dfd);}
  need(privateFile(path,4096).equals(raw),"review_binding_unverified");
}
async function main(){
  need(process.argv.length===3&&["--public-identity","--poll"].includes(process.argv[2]),"fixed_command_required");
  need(!process.env.GITHUB_ACTIONS&&!process.env.CI&&process.platform==="linux"&&typeof process.getuid==="function","independent_executor_required");
  privateDir(ROOT);
  const admission=JSON.parse(privateFile(ROOT+"/signer-deploy-reviewer-admission.json",4096));
  const key=createPrivateKey(privateFile(ROOT+"/issuer-key.pem",8192));
  const identity=await reviewerIdentity(key,admission);
  if(process.argv[2]==="--public-identity"){console.log(JSON.stringify({schema:"commandcenter.neutral.pi_signer_deploy_reviewer_public_identity.v1",...identity,private_key_exported:false}));return;}
  privateDir(ROOT+"/signer-deploy-reviews");
  const intent=blob(INTENT,IN,true);
  if(!intent){console.log("NO_DEPLOY_REVIEW_INTENT");return;}
  const claims=intent.doc;
  need(/^pisig-(stage|promote)-[a-f0-9]{32}$/.test(claims?.request_id||""),"review_intent_identity");
  let review;
  try{review=JSON.parse(privateFile(ROOT+"/signer-deploy-reviews/"+claims.request_id+".json",8192));}
  catch(e){if(e.code==="ENOENT"){console.log("NO_INDEPENDENT_DEPLOY_REVIEW");return;}throw e;}
  // The role and per-request review files are independently created in
  // protected custody. The Git intent cannot supply either approval.
  const envelope=await issueReviewedDeployment({claims,review,admission,key});
  const proposal={schema:"commandcenter.neutral.pi_signer_deployment_proposal.v1",action:claims.action,request_id:claims.request_id,review:envelope};
  const old=blob(PROPOSAL,IN,true);
  if(old){
    if(canonical(old.doc)===canonical(proposal)){bindOnce(review,envelope);console.log("EXACT_DEPLOY_REVIEW_ALREADY_PUBLISHED");return;}
    need(REQUEST.test(old.doc?.request_id||"")&&old.doc.request_id!==claims.request_id,"deploy_proposal_replay_or_invalid");
    // Git receipt is only a mailbox collision check, NEVER deployment approval.
    // The maintainer independently verifies its own durable ledger.
    const prior=blob("pi-node/signer-deployment-results/"+old.doc.request_id+".json",OUT,true);
    need(prior?.doc?.schema==="commandcenter.neutral.pi_signer_deployment_queue_receipt.v1"
      &&prior.doc.request_id===old.doc.request_id&&prior.doc.proposal_sha256===await sha256(canonical(old.doc))
      &&prior.doc.secret_material_included===false,"prior_deploy_proposal_not_terminal");
  }
  need(blob(INTENT,IN)?.sha===intent.sha&&blob(PROPOSAL,IN,true)?.sha===old?.sha,"deploy_queue_changed");
  bindOnce(review,envelope);
  const raw=Buffer.from(canonical(proposal)+"\n");
  const put={branch:IN,message:"Independent exact neutral signer deployment review [skip ci]",content:raw.toString("base64")};
  if(old)put.sha=old.sha;
  const result=gh(REPO+PROPOSAL,put),observed=blob(PROPOSAL,IN);
  need(result.content?.sha===observed.sha&&observed.raw.equals(raw),"deploy_proposal_publish_unverified");
  console.log(JSON.stringify({schema:"commandcenter.neutral.pi_signer_deploy_review_publish_receipt.v1",
    request_id:claims.request_id,review_id:review.review_id,proposal_blob:observed.sha,
    reviewer_spki_sha256:identity.reviewer_spki_sha256,provider_mutation_claimed:false,root_dispatch_claimed:false}));
}
try{await main();}catch(e){const m=String(e.message||"");console.error("DEPLOY_REVIEW_HELD="+(/^[a-z_]{1,100}$/.test(m)?m:"protected_operation_failed"));process.exitCode=1;}
