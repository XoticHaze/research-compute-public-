// Source-only mocked DOM/API regression; no network, credentials, production mutation or browser claim.
// Run: node cloudflare/pi-owner-authority/tests/operator-ui.test.mjs
import { readFileSync } from 'node:fs';
function extractClient(source){
  const first="const client=String.raw`",last="`;\nconst noStore";
  const a=source.indexOf(first),b=source.indexOf(last,a);
  if(a<0||b<0)throw Error("Client boundaries missing");
  return {js:source.slice(a+first.length,b),html:source.slice(source.indexOf("const page="),a)};
}
async function exerciseOperatorUI(source){
  const {html,js}=extractClient(source);
  const ids=[...html.matchAll(/id="([^"]+)"/g)].map(m=>m[1]);
  if(new Set(ids).size!==ids.length)throw Error("Duplicate DOM IDs");
  const els=new Map(ids.map(id=>[id,{value:"",checked:false,disabled:false,textContent:""}]));
  const document={getElementById(id){if(!els.has(id))throw Error("Missing DOM "+id);return els.get(id)}};
  const $=id=>document.getElementById(id);
  const epoch=Date.parse("2026-12-02T00:00:00Z");
  let clock=epoch,ticker,proposalError=null,receiptState={status:"PENDING",root_receipt_verified:false},postBarrier=null,statusError=false;
  const calls=[];
  const status={initialized:true,enrolled:true,queue_configured:true,root_public_fingerprint_configured:true,isolated_cloudflare_signer_enabled:true,normal_release_enabled:true,bot_rejoin_enabled:true,history_storage_enabled:true,independent_release_issuer_configured:false,scheduled_root_enabled:false,issuer_owner_enrollment_enabled:false,bootstrap_permit_configured:false};
  const mk=(id,action,extra={})=>({request_id:id,action,expected_release:"r000000000000",expires_at:"2026-12-02T00:05:00Z",...extra});
  const fixtures={
    "/api/proposal":mk("synthetic-root-1","pi.release.apply",{source_sha:"1".repeat(40)}),
    "/api/rejoin-proposal":mk("synthetic-rejoin-1","pi.bot.rejoin_existing",{source_sha:"2".repeat(40)}),
    "/api/storage-proposal":mk("synthetic-storage-1","pi.storage.maintenance_consent.apply",{helper_git_blob:"3".repeat(40)}),
  };
  const fetch=async(url,opt)=>{
    calls.push({url,opt});
    let data,ok=true,http=200;
    if(url==="/api/status"){
      if(statusError)return {ok:false,status:401,json:async()=>{throw Error("Not JSON")}};
      data={...status};
    }else if(Object.hasOwn(fixtures,url)){
      if(proposalError){ok=false;http=403;data={error:proposalError}}
      else data={review_only:true,cloudflare_signature_issued:false,request:fixtures[url]};
    }else if(url.includes("receipt?"))data={request_id:decodeURIComponent(url.split("request_id=")[1]),...receiptState};
    else {
      if(postBarrier)await postBarrier;
      data={request_id:JSON.parse(opt.body).request?.request_id,cloudflare_signature_issued:true,root_execution_verified:false};
    }
    return {ok,status:http,json:async()=>data};
  };
  await new Function("document","fetch","setInterval","Date","return "+js)(document,fetch,fn=>{ticker=fn},Object.assign(function(value){return new Date(value)},{now:()=>clock,parse:Date.parse}));
  const checks=[];
  function check(name,test){if(!test)throw Error("FAIL "+name);checks.push(name)}
  function posts(){return calls.filter(x=>x.opt.method==="POST")}
  check("unique real markup IDs",ids.length===new Set(ids).size);
  check("no POST on startup",posts().length===0);
  check("root blocked before load",$("approve").disabled);
  check("issuer admission default blocked",$("issuer-admit").disabled);
  check("one-time gates disabled",$("initialize").disabled&&$("enroll").disabled);
  check("readiness summary distinguishes facts",$("readiness-summary").textContent.includes("Signer: initialized"));
  for(const lane of [
    {load:"load-proposal",input:"request",confirm:"approved",approve:"approve",path:"approve-root",proposal:"proposal",field:"approve_exact_release",result:"result"},
    {load:"load-rejoin",input:"rejoin-request",confirm:"rejoin-approved",approve:"approve-rejoin",path:"approve-rejoin",proposal:"rejoin-proposal",field:"approve_exact_bot_rejoin",result:"rejoin-result"},
    {load:"load-storage",input:"storage-request",confirm:"storage-approved",approve:"approve-storage",path:"approve-storage",proposal:"storage-proposal",field:"approve_exact_storage_consent",result:"storage-result"},
  ]){
    const previous=posts().length;
    await $(lane.load).onclick();
    check(lane.path+" GET-only load",posts().length===previous);
    check(lane.path+" snapshot read-only",$(lane.input).readOnly);
    check(lane.path+" explicit review required",$(lane.approve).disabled);
    await $(lane.approve).onclick();
    check(lane.path+" unchecked action never posts",posts().length===previous);
    $(lane.confirm).checked=true;$(lane.confirm).onchange();
    check(lane.path+" explicit review enables",!$(lane.approve).disabled);
    $(lane.input).value='{"unreviewed":true}';
    await $(lane.approve).onclick();
    const post=posts().at(-1),body=JSON.parse(post.opt.body);
    check(lane.path+" exact reviewed request",post.url==="/api/"+lane.path&&JSON.stringify(body.request)===JSON.stringify(fixtures["/api/"+lane.proposal])&&body[lane.field]===true);
    check(lane.path+" review consumed",$(lane.approve).disabled&&!$(lane.confirm).checked);
    check(lane.path+" dispatch not native completion",$(lane.result).textContent.includes("native execution not verified"));
  }
  await $("receipt").onclick();check("pending receipt",$("result").textContent.includes("No verified native"));
  for(const state of ["failed","indeterminate","passed"]){
    receiptState={status:state,root_receipt_verified:true};await $("receipt").onclick();
    check("native "+state,$("result").textContent.toLowerCase().includes(state));
  }
  check("passed receipt not independent live readback",$("result").textContent.includes("independent live readback is separate"));
  await $("load-proposal").onclick();$("approved").checked=true;$("approved").onchange();clock=Date.parse(fixtures["/api/proposal"].expires_at);ticker();
  check("expiry revokes approval",$("approve").disabled&&!$("approved").checked);
  const postCount=posts().length;await $("approve").onclick();
  check("expired request never posts",posts().length===postCount);
  proposalError="pi_owner_cloud_root_release_not_fresh";await $("load-proposal").onclick();
  check("not-fresh error and old payload cleared",$("root-summary").textContent.includes("Not fresh")&&$("request").value==="");
  proposalError="cloudflare_owner_access_denied";await $("load-proposal").onclick();
  check("authorization error distinct",$("root-summary").textContent.includes("Authorization not admitted"));
  proposalError="pi_owner_private_queue_write_unverified";await $("load-proposal").onclick();
  check("uncertain dispatch explicitly classified",$("root-summary").textContent.includes("Dispatch unverified"));
  proposalError=null;clock=epoch;
  await $("load-rejoin").onclick();status.bot_rejoin_enabled=false;await $("refresh").onclick();
  check("separate purpose disabled",$("rejoin-approved").disabled);
  statusError=true;await $("refresh").onclick();
  check("unreadable HTTP401 classified authorization",$("status").textContent.includes("Authorization not admitted"));
  check("unavailable readiness fails closed",$("approved").disabled&&$("rejoin-approved").disabled&&$("storage-approved").disabled);
  statusError=false;await $("refresh").onclick();
  $("issuer-fp").value="a".repeat(64);$("issuer-spki").value="c3ludGhldGlj";$("issuer-fp").oninput();
  check("unadmitted issuer still blocked",$("issuer-confirm").disabled);
  status.issuer_owner_enrollment_enabled=true;await $("refresh").onclick();
  check("independent review required",!$("issuer-confirm").disabled&&$("issuer-admit").disabled);
  $("issuer-confirm").checked=true;$("issuer-confirm").onchange();
  check("explicit issuer review enables",!$("issuer-admit").disabled);
  $("issuer-fp").value="b".repeat(64);$("issuer-fp").oninput();
  check("identity change revokes issuer review",$("issuer-admit").disabled&&!$("issuer-confirm").checked);
  $("issuer-confirm").checked=true;$("issuer-confirm").onchange();
  let release;postBarrier=new Promise(resolve=>{release=resolve});
  const pending=$("issuer-admit").onclick();
  check("issuer in-flight actions disabled",$("issuer-admit").disabled&&$("issuer-revoke").disabled);
  const count=posts().length;await $("issuer-admit").onclick();
  check("duplicate issuer dispatch prevented",posts().length===count);
  release();await pending;postBarrier=null;
  check("exact issuer fingerprint transmitted",JSON.parse(posts().at(-1).opt.body).sha256==="b".repeat(64));
  $("issuer-revoke-confirm").checked=true;$("issuer-revoke-confirm").onchange();
  await $("issuer-revoke").onclick();
  check("revoke uses separate endpoint and exact fingerprint",posts().at(-1).url==="/api/revoke-issuer"&&JSON.parse(posts().at(-1).opt.body).confirm_revoke===true);
  status.bootstrap_permit_configured=true;await $("refresh").onclick();
  check("bootstrap permit blocks owner issuer enrollment",$("issuer-confirm").disabled&&$("issuer-revoke-confirm").disabled);
  const history=()=> $("execution-history").textContent;
  check("signed dispatch kept separate from terminal",history().includes("SIGNED DISPATCH")&&history().includes("NATIVE TERMINAL"));
  check("history identifies exact request",history().includes("synthetic-root-1"));
  receiptState={status:"passed",root_receipt_verified:true,request_id:"wrong-id"};
  await $("receipt").onclick();
  check("foreign receipt cannot become verified",history().split("\n")[0].includes("RECEIPT NOT VERIFIED")&&!history().split("\n")[0].includes("NATIVE TERMINAL"));
  check("identity mismatch visible",$("result").textContent.includes("Receipt response identity mismatch"));
  receiptState={status:"PENDING",root_receipt_verified:false};
  for(let i=0;i<45;i++)await $("receipt").onclick();
  check("history bounded at 40 observations",history().split("\n").length===40);
  check("pending never reported as terminal",history().split("\n").every(x=>x.includes("NATIVE PENDING")));
  const advanced=html.indexOf('<details id="advanced-setup">');
  const routine=html.indexOf('<section id="routine-approval">');
  check("routine approval precedes advanced administration",routine>=0&&advanced>routine);
  check("advanced administration closed by default",advanced>=0&&!html.includes('<details id="advanced-setup" open'));
  for(const id of ["activation","enroll-code","issuer-spki","issuer-fp"]){
    check(id+" isolated in advanced section",html.indexOf('id="'+id+'"')>advanced);
  }
  check("scheduled status remains above normal approval",html.indexOf('id="issuer-summary"')<routine);
  check("ordinary approval does not invoke setup APIs",!posts().some(x=>["/api/initialize","/api/enroll"].includes(x.url)));
  return checks;
}
const source=readFileSync(new URL('../src/index.js',import.meta.url),'utf8');
const checks=await exerciseOperatorUI(source);
console.log(JSON.stringify({passed:checks.length,checks},null,2));
