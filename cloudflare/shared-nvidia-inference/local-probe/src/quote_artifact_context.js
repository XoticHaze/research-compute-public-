// Context adapter for the original loopback quote workbench. The authorized
// host supplies its current fixed-path J11 CAS store and a scope verifier.
// The legacy caller stays unchanged in availability; no new route or grant.
import {admitStep,safeSource} from "../../src/quote_artifact_loop.js";
import {createQuoteArtifactCaller} from "./quote_artifact_caller.js";
const SCHEMA="agent-fabric.j11.quote_artifact_context.v1";
const ID=/^[A-Za-z0-9_-]{1,80}$/;
const SHA=/^[a-f0-9]{40}$/;
const clone=x=>JSON.parse(JSON.stringify(x));
const equal=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const response=(status,body)=>new Response(JSON.stringify(body),{
  status,headers:{"Content-Type":"application/json","Cache-Control":"no-store"}
});
const exactKeys=(doc,names)=>doc&&typeof doc==="object"&&!Array.isArray(doc)&&
  Object.keys(doc).length===names.length&&names.every(n=>Object.hasOwn(doc,n));
function must(ok){if(!ok)throw Error("quote_context_invalid");}
const stoppedReasons=new Set(["quote_turn_stopped_no_replay","upstream_diagnostic_not_admitted",
  "upstream_binding_unavailable","upstream_secret_unavailable","rate_limited",
  "provider_unavailable","format_rejected","transport_or_decode_failure"]);
function validateResult(result,stage){
  must(exactKeys(result,["status","body"]));
  const {status,body}=result;
  if(status===200){
    must(exactKeys(body,["schema","stage","model","provider_calls","status","http_status","elapsed_ms","source","synthetic_only","private_input_used","model_code_executed","commands_executed","production_admitted"]));
    must(body.schema==="commandcenter.public_synthetic_quote_artifact_step.v1"&&body.stage===stage&&
      body.model==="poolside/laguna-xs-2.1"&&body.provider_calls===1&&body.status==="candidate_unexecuted"&&
      body.http_status===200&&Number.isSafeInteger(body.elapsed_ms)&&body.elapsed_ms>=0&&body.elapsed_ms<=120000&&
      typeof body.source==="string"&&safeSource(body.source)===body.source&&
      body.synthetic_only===true&&body.private_input_used===false&&body.model_code_executed===false&&
      body.commands_executed===false&&body.production_admitted===false);
  }else{
    must(status===503&&exactKeys(body,["error"])&&stoppedReasons.has(body.error));
  }
  return result;
}
function normalized(input){
  const stage=admitStep(input);
  must(stage);
  if(stage.stage===0)return {stage:0};
  // Fix key order; do not allow the request to change the saved parent bytes.
  return {stage:1,source:stage.source,failed_examples:stage.failedExamples.map(
    x=>({input:[...x.input],expected:x.expected}))};
}
export function createDurableQuoteArtifactCaller({identity,store,authorize,now=()=>Date.now()}){
  must(exactKeys(identity,["mission_id","controller_blob","deadline"])&&
    typeof identity.mission_id==="string"&&ID.test(identity.mission_id)&&
    typeof identity.controller_blob==="string"&&SHA.test(identity.controller_blob)&&
    Number.isSafeInteger(identity.deadline)&&typeof authorize==="function"&&
    typeof store?.read==="function"&&typeof store?.compareAndSet==="function");
  identity=clone(identity);
  const empty=()=>({schema:SCHEMA,identity:clone(identity),revision:0,turns:[]});
  function validate(document){
    must(exactKeys(document,["schema","identity","revision","turns"])&&
      document.schema===SCHEMA&&equal(document.identity,identity)&&
      Array.isArray(document.turns)&&document.turns.length<=2);
    let revision=0;
    for(const [stage,turn] of document.turns.entries()){
      must(exactKeys(turn,["request","result"])&&turn.request?.stage===stage&&
        equal(turn.request,normalized(turn.request)));
      if(stage===1)must(document.turns[0]?.result?.status===200&&
        turn.request.source===document.turns[0].result.body.source);
      revision++;
      if(turn.result===null)must(stage===document.turns.length-1);
      else{validateResult(turn.result,stage);revision++;}
    }
    must(document.revision===revision);
    return document;
  }
  async function read(){
    const entry=await store.read();
    if(entry===null)return null;
    must(entry&&typeof entry.blob_sha==="string"&&SHA.test(entry.blob_sha));
    return {...entry,document:validate(clone(entry.document))};
  }
  async function write(before,document){
    validate(document);
    const receipt=await store.compareAndSet(before?.blob_sha??null,clone(document));
    if(receipt?.status==="conflict")throw Error("quote_context_compare_and_set_conflict");
    must(receipt?.status==="written"&&SHA.test(receipt.blob_sha??"")&&SHA.test(receipt.commit_sha??""));
    const checked=await read();
    must(checked?.blob_sha===receipt.blob_sha&&equal(checked.document,document));
    return checked;
  }
  async function writeTerminal(reservation,document){
    try{return await write(reservation,document);}
    catch(error){
      // A confirmed compare-and-set conflict is not a lost acknowledgement.
      if(error?.message==="quote_context_compare_and_set_conflict")throw error;
      // Work was dispatched once. An authenticated, validated read is the only
      // recovery here; an unresolved reservation never reaches this function.
      let actual;
      try{actual=await read();}catch{throw error;}
      if(!actual||actual.blob_sha===reservation?.blob_sha||!equal(actual.document,document))throw error;
      return actual;
    }
  }
  async function admitted(operation,stage){
    return (await authorize({identity:clone(identity),operation,stage}))===true;
  }
  const continuation={async run(input,forward,bound){
    const safe=normalized(input),stage=safe.stage;
    if(!await admitted("turn",stage))return response(403,{error:"quote_turn_not_admitted"});
    const before=await read(),doc=before?.document??empty(),prior=doc.turns[stage];
    if(prior){
      if(!equal(prior.request,safe))return response(409,{error:"quote_turn_conflict"});
      if(!prior.result)return response(409,{error:"quote_turn_pending_or_uncertain_no_replay"});
      return response(prior.result.status,prior.result.body);
    }
    if(stage!==doc.turns.length||(stage===1&&
       (doc.turns[0].result?.status!==200||doc.turns[0].result.body.source!==input.source)))
      return response(409,{error:"quote_revision_not_bound_to_saved_draft"});
    if(!bound)return response(503,{error:"binding_unavailable"});
    const clock=now();
    if(!Number.isSafeInteger(clock)||clock>=identity.deadline)
      return response(409,{error:"quote_scope_expired"});
    doc.turns.push({request:safe,result:null}); doc.revision++;
    const reservation=await write(before,doc);
    const permitted=await admitted("dispatch",stage);
    const fence=await read(),at=now();
    if(fence?.blob_sha!==reservation.blob_sha||!Number.isSafeInteger(at)||at<clock||at>=identity.deadline||
       !permitted)
      return response(409,{error:"quote_reservation_not_dispatchable_no_replay"});
    const sendAt=now();
    if(!Number.isSafeInteger(sendAt)||sendAt<at||sendAt>=identity.deadline)
      return response(409,{error:"quote_scope_expired_no_replay"});
    let result={status:503,body:{error:"quote_turn_stopped_no_replay"}};
    try{
      const candidate=await forward();
      const body=await candidate.json();
      if(candidate.status===200)result=validateResult({status:200,body},stage);
      else if(stoppedReasons.has(body?.error)||stoppedReasons.has(body?.status))
        result={status:503,body:{error:stoppedReasons.has(body?.error)?body.error:body.status}};
    }catch{/* Ambiguous provider boundary: never dispatch this reservation again. */}
    const doneAt=now();
    if(!Number.isSafeInteger(doneAt)||doneAt<sendAt||doneAt>=identity.deadline)
      return response(409,{error:"quote_receipt_expired_no_replay"});
    doc.turns[stage].result=result; doc.revision++;
    // A lost terminal ACK is recoverable by reading the already-written turn;
    // never reissue a write or inference from the same reservation.
    await writeTerminal(reservation,doc);
    return response(result.status,result.body);
  }};
  return {...createQuoteArtifactCaller(continuation),
    async observe(){
      if(!await admitted("observe",null))throw Error("quote_context_not_admitted");
      const snapshot=await read();
      return snapshot?clone(snapshot.document):null;
    }
  };
}
