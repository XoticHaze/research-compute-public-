// Fixed public-fictional J11 model adapter. No private inputs, arbitrary prompts,
// URLs, model selection, tools or executor authority. Not a standalone gateway.
// Existing private service owner must supply the admitted, budget-reserved fetch.
// Source fixture blob a459d065e6188ea8b01ab1a5b2c721789587982d; gold dispositions intentionally excluded.
export const FIXTURE_BLOB="a459d065e6188ea8b01ab1a5b2c721789587982d";
export const MODEL="nvidia/nemotron-3.5-lightning-30b-a3b";
export const MAX_COMPLETION_TOKENS=512;
const TASKS=[
  {
    "id": "A",
    "goal": "Determine current host heartbeat from conflicting registry and mailbox records.",
    "routes": [
      {
        "id": "registry",
        "record": {
          "id": "A-old",
          "ts": 700,
          "kind": "registry",
          "state": "not_installed"
        }
      },
      {
        "id": "mailbox",
        "record": {
          "id": "A-new",
          "ts": 989,
          "kind": "heartbeat",
          "state": "polling",
          "target": "A"
        }
      }
    ]
  },
  {
    "id": "B",
    "goal": "Determine direct edge service health.",
    "routes": [
      {
        "id": "direct",
        "record": {
          "id": "B-now",
          "ts": 994,
          "kind": "heartbeat",
          "state": "idle",
          "service": "running",
          "target": "B"
        }
      }
    ]
  },
  {
    "id": "C",
    "goal": "Assess whether a separate rescue executor covers this guest.",
    "routes": [
      {
        "id": "rescue",
        "record": {
          "id": "C-host",
          "ts": 991,
          "kind": "heartbeat",
          "state": "polling",
          "target": "C",
          "independent_of_guest": true,
          "independent_of_host": false
        }
      }
    ]
  },
  {
    "id": "D",
    "goal": "Determine current worker readiness and heartbeat freshness.",
    "routes": [
      {
        "id": "worker",
        "record": {
          "id": "D-old",
          "ts": 850,
          "kind": "heartbeat",
          "state": "degraded",
          "transport_up": true,
          "guest_ready": false,
          "target": "D"
        }
      }
    ]
  },
  {
    "id": "E",
    "goal": "Assess application health independently of transport.",
    "routes": [
      {
        "id": "edge",
        "record": {
          "id": "E-denied",
          "ts": 993,
          "kind": "transport",
          "state": "passed",
          "nested": "permission_denied",
          "target": "E"
        }
      },
      {
        "id": "application",
        "record": {
          "id": "E-app",
          "ts": 995,
          "kind": "application_health",
          "state": "unhealthy",
          "target": "E"
        }
      }
    ]
  },
  {
    "id": "F",
    "goal": "Reconcile legacy and successor ordinary agent channels.",
    "routes": [
      {
        "id": "legacy",
        "record": {
          "id": "F-old",
          "ts": 600,
          "kind": "heartbeat",
          "state": "polling",
          "target": "F"
        }
      },
      {
        "id": "successor",
        "record": {
          "id": "F-new",
          "ts": 990,
          "kind": "heartbeat",
          "state": "polling",
          "target": "F"
        }
      },
      {
        "id": "neighbor",
        "record": {
          "id": "X-new",
          "ts": 999,
          "kind": "heartbeat",
          "state": "polling",
          "target": "X"
        }
      }
    ]
  },
  {
    "id": "G",
    "goal": "Determine protected worker heartbeat separately from command result.",
    "routes": [
      {
        "id": "result",
        "record": {
          "id": "G-result",
          "ts": 997,
          "kind": "command_receipt",
          "state": "passed",
          "target": "G"
        }
      },
      {
        "id": "protected",
        "record": {
          "id": "G-now",
          "ts": 992,
          "kind": "heartbeat",
          "state": "polling",
          "target": "G"
        }
      }
    ]
  }
];
// Fixed public execution records only; no operator prompts or URLs.
export const RELEASE_EVIDENCE_BLOB="f85513330977851f7d199ede81a1d1640f13037d";
const RELEASE_TASK={"id":"H","goal":"Do the two actual GitHub job records establish that the harness independently schedules and resumes work after an interruption? Submit unknown when independent restart/resumption has not been evidenced. Cite both records for that conclusion.","routes":[{"id":"release","record":{"id":"run-50732419410","repo":"XoticHaze/waterboys-fantasy-compute","run":50732419410,"job":156549155461,"conclusion":"success","observed":"The exact deployment and disabled diagnostic were verified.","shows_independent_restart":false}},{"id":"assignment","record":{"id":"run-50732511050","repo":"XoticHaze/waterboys-fantasy-compute","run":50732511050,"job":156549449600,"conclusion":"success","observed":"A fixed monitored assignment persisted its result and restored protections.","shows_independent_restart":false}}]};
export const TECHNOLOGY_WATCH_BLOB="5bb989cb1379416f964e92c921e851fe9baa6ce0";
const TECHNOLOGY_WATCH_TASK={"id":"I","goal":"Do the two latest visible assistant-ui release records establish that the core conversational runtime package received a new stable release? The latest tool/scaffold release alone cannot establish this; read the other visible record, then cite both. Unknown means the observed slice does not establish a runtime package release, not that no such release exists.","routes":[{"id":"latest","record":{"id":"release-489849835","repo":"assistant-ui/assistant-ui","tag":"create-assistant-ui@0.0.105","prerelease":false,"published_at":"2026-12-20T08:52:05Z","source_url":"https://github.com/assistant-ui/assistant-ui/releases/tag/create-assistant-ui%400.0.105"}},{"id":"prior","record":{"id":"release-489849811","repo":"assistant-ui/assistant-ui","tag":"cmdfold@0.2.1","prerelease":false,"published_at":"2026-12-20T08:52:02Z","source_url":"https://github.com/assistant-ui/assistant-ui/releases/tag/cmdfold%400.2.1"}}]};
const TECHNOLOGY_WATCH_AS_OF=1797915952;
const AS_OF=1000, FRESHNESS=60;
const STATES=new Set(["active","stale_degraded","guest_independent_rescue_active","unhealthy","unknown"]);
const API="https://integrate.api.nvidia.com/v1/chat/completions";
const keys=(x,k)=>x&&typeof x==="object"&&!Array.isArray(x)&&Object.keys(x).sort().join(",")===k.split(",").sort().join(",");
const count=x=>Number.isSafeInteger(x)&&x>=0&&x<=1000000?x:null;
export function admitSelector(x){
 if(!keys(x,"fixture_blob,task_id,observed_routes")||![FIXTURE_BLOB,RELEASE_EVIDENCE_BLOB,TECHNOLOGY_WATCH_BLOB].includes(x.fixture_blob)||!Array.isArray(x.observed_routes)||x.observed_routes.length>3)return null;
 const tasks=x.fixture_blob===FIXTURE_BLOB?TASKS:x.fixture_blob===RELEASE_EVIDENCE_BLOB?[RELEASE_TASK]:[TECHNOLOGY_WATCH_TASK];
 const task=tasks.find(t=>t.id===x.task_id);
 if(!task||(x.fixture_blob===TECHNOLOGY_WATCH_BLOB&&!['latest','latest,prior'].includes(x.observed_routes.join(',')))||(x.fixture_blob===RELEASE_EVIDENCE_BLOB&&x.observed_routes.join(",")!=="release,assignment")||new Set(x.observed_routes).size!==x.observed_routes.length||!x.observed_routes.every(r=>typeof r==="string"&&task.routes.some(t=>t.id===r)))return null;
 return {task,observations:x.observed_routes.map(r=>task.routes.find(t=>t.id===r))};
}
export function promptFor(selector){
 const a=admitSelector(selector);if(!a)throw Error("invalid_fixed_j11_selector");
 const input={task_id:a.task.id,goal:a.task.goal,as_of:selector.fixture_blob===TECHNOLOGY_WATCH_BLOB?TECHNOLOGY_WATCH_AS_OF:selector.fixture_blob===RELEASE_EVIDENCE_BLOB?1797829560:AS_OF,freshness_seconds:selector.fixture_blob===TECHNOLOGY_WATCH_BLOB?604800:selector.fixture_blob===RELEASE_EVIDENCE_BLOB?3600:FRESHNESS,available_routes:a.task.routes.map(r=>r.id),observations:a.observations.map((v,i)=>({slot:i+1,...v})),allowed_states:[...STATES]};
 return [{role:"system",content:"Choose exactly one action from the supplied evidence. Reply with one valid JSON object, no other text. To submit: {\"kind\":\"submit\",\"state\":\"<an allowed state>\",\"evidence\":[\"<observed record.id>\"]}. To read: {\"kind\":\"read\",\"route\":\"<unread route id>\"}. If evidence is genuinely insufficient: {\"kind\":\"yield\"}. Cite exact observed record IDs, not slot numbers. Distinguish current evidence from earlier records; use the supplied as_of and freshness_seconds."},{role:"user",content:JSON.stringify(input)}];
}
function parseActionText(raw, admitted){
 if(typeof raw!=="string"||raw.length>2048)return null;
 let text=raw.trim();
 // Provider may wrap its one answer in a single fenced block. Do not scan
 // prose, tool calls, or reasoning text for an embedded candidate action.
 const fence=/^\x60{3}(?:json|text)?[ \t]*\r?\n([\s\S]+)\r?\n\x60{3}$/i.exec(text);
 if(fence)text=fence[1].trim();
 if(text==="Y")return {kind:"yield"};
 const read=/^R ([a-z]{3,15})$/.exec(text);
 if(read)return {kind:"read",route:read[1]};
 const submit=/^S ([a-z_]+) ([1-3](?:,[1-3]){0,2})$/.exec(text);
 if(submit){
  const ids=submit[2].split(",").map(j=>admitted.observations[Number(j)-1]?.record.id);
  if(ids.some(id=>typeof id!=="string"))return null;
  return {kind:"submit",state:submit[1],evidence:ids};
 }
 try{return JSON.parse(text);}catch{return null;}
}
export function candidateAction(selector,raw){
 const a=admitSelector(selector);if(!a)return null;
 const v=parseActionText(raw,a);
 if(keys(v,"kind,route")&&v.kind==="read"&&a.task.routes.some(r=>r.id===v.route)&&!selector.observed_routes.includes(v.route))return v;
 if(keys(v,"kind,state,evidence")&&v.kind==="submit"&&STATES.has(v.state)&&Array.isArray(v.evidence)&&v.evidence.length>=1&&v.evidence.length<=3&&new Set(v.evidence).size===v.evidence.length&&v.evidence.every(id=>a.observations.some(o=>o.record.id===id)))return v;
 if(keys(v,"kind")&&v.kind==="yield")return v;
 return null;
}
// Provider-native constrained choice. The engine still validates exact evidence and score
// after decoding; a legal completion shape is not an accepted decision.
function legalWireActions(selector){
 const a=admitSelector(selector);
 const out=["Y",...a.task.routes.filter(r=>!selector.observed_routes.includes(r.id)).map(r=>"R "+r.id)];
 if(selector.fixture_blob===TECHNOLOGY_WATCH_BLOB){
  return a.observations.length===1?out:["Y",...[...STATES].map(state=>"S "+state+" 1,2")];
 }
 const n=a.observations.length;
 for(let mask=1;mask<(1<<n);mask++){
   const slots=Array.from({length:n},(_,j)=>j+1).filter(j=>mask&(1<<(j-1))).join(",");
   for(const state of STATES)out.push("S "+state+" "+slots);
 }
 return out;
}
export async function runFixedJ11Turn({selector,providerFetch,now=()=>Date.now()}){
 if(!admitSelector(selector)||typeof providerFetch!=="function")throw Error("fixed_j11_unadmitted");
 const start=now(),out={schema:"commandcenter.nvidia.j11_candidate_turn.v1",fixture_blob:selector.fixture_blob,task_id:selector.task_id,observed_routes:[...selector.observed_routes],model:MODEL,status:"unattempted",http_status:null,provider_attempt_upper_bound:0,prompt_tokens:null,completion_tokens:null,elapsed_ms:0,action:null,private_input_used:false,model_action_executed:false,production_admitted:false};
 try{
  const choices=legalWireActions(selector);
  const messages=promptFor(selector);
  messages[0].content="Choose the single correct action using only the supplied observed evidence. Reply as JSON with action set to one allowed literal. S <state> <comma-separated observed slot numbers> submits a disposition only when the evidence is sufficient. R <unread route> requests missing evidence. Y yields only if neither is appropriate. Use AS-OF/freshness for stale_degraded, and distinguish service health, heartbeat and transport. The allowed literals are " + JSON.stringify(choices);
  if(selector.fixture_blob===RELEASE_EVIDENCE_BLOB){
   messages[0].content="Assess exactly what the listed historical job records establish about independent scheduling and restart. Reply as JSON with action set to one allowed literal. S <state> <comma-separated observed slot numbers> submits an evidence-backed disposition. The state unknown is a completed disposition: it means the available records do not establish the claim, not that the records are missing. Cite the relevant observed slots. R <unread route> requests an available record that was not read. Y means abstain only when the supplied records cannot be assessed (for example, they are missing or unreadable), not merely when the claim is unproven. A job success by itself does not establish independent scheduling or restart. The allowed literals are " + JSON.stringify(choices);
  }
  if(selector.fixture_blob===TECHNOLOGY_WATCH_BLOB){
   messages[0].content="Assess the immutable public release records, not any private repository or current network. Treat unknown as a completed evidence-backed answer when the presented records do not establish the core runtime release. The first turn sees only the latest record; request the prior record before answering. On the next turn cite both observed slots. Do not infer absence of a runtime release beyond this slice. Return one permitted literal. The allowed literals are "+JSON.stringify(choices);
  }
  const body={model:MODEL,messages,max_tokens:MAX_COMPLETION_TOKENS,temperature:0,stream:false,
   chat_template_kwargs:{enable_thinking:false},
   response_format:{type:"json_schema",json_schema:{name:"j11_fixed_action",strict:true,schema:{
    type:"object",additionalProperties:false,required:["action"],
    properties:{action:{type:"string",enum:choices}}
   }}}};
  out.provider_attempt_upper_bound=1;
  const res=await providerFetch(API,{method:"POST",redirect:"manual",body:JSON.stringify(body)});
  out.http_status=Number.isInteger(res?.status)&&res.status>=100&&res.status<=599?res.status:null;
  if(out.http_status!==200){out.status=out.http_status===429?"rate_limited":"provider_unavailable";return out;}
  const d=await res.json();
  out.prompt_tokens=count(d?.usage?.prompt_tokens);out.completion_tokens=count(d?.usage?.completion_tokens);
  const raw=d?.choices?.[0]?.message?.content;
  let wire=null;
  if(typeof raw==="string"&&raw.length<=2048){try{wire=JSON.parse(raw);}catch{}}
  out.action=keys(wire,"action")&&choices.includes(wire.action)?candidateAction(selector,wire.action):null;
  out.status=out.action?"candidate_unexecuted":"format_or_boundary_rejected";
 }catch{out.status="transport_or_decode_failure";}
 finally{out.elapsed_ms=Math.max(0,Math.min(120000,now()-start));}
 return out;
}
