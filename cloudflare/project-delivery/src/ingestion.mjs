// Bounded marketplace ingestion. Disabled unless separately admitted on a dedicated HTTPS hostname.
// No public object enumeration, no admin credentials, no reuse of private site ingress.
import { isId, isSha, validProject, validPath, validHost, validHostSlot, hostPolicy, contentType } from './policy.mjs';
export const SCHEMA='commandcenter.cloudflare.marketplace_ingestion.v1';
const TTL=900, MAX_READS=6;
const HEADERS={'cache-control':'private, no-store, max-age=0','x-content-type-options':'nosniff','referrer-policy':'no-referrer','x-robots-tag':'noindex, nofollow, noarchive'};
const json=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{...HEADERS,'content-type':'application/json; charset=utf-8'}});
const denied=()=>new Response(null,{status:404,headers:HEADERS});
const keys=(o,k)=>o&&typeof o==='object'&&!Array.isArray(o)&&Object.keys(o).sort().join(',')===k;
const hex=b=>[...new Uint8Array(b)].map(x=>x.toString(16).padStart(2,'0')).join('');
const digest=async s=>hex(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(s)));
const now=()=>Math.floor(Date.now()/1000);
export function ingestionHost(env){
 if(env?.MARKETPLACE_INGEST_ENABLED!=='1'||!env.CONTENT||!env.RELEASE_LEDGER)return null;
 const host=env.MARKETPLACE_INGEST_HOSTNAME;
 if(typeof host!=='string'||!/^[a-z0-9-]+(\.[a-z0-9-]+){2,7}$/.test(host)||host===env.CONTROL_HOSTNAME)return null;
 try{if(validHostSlot(host,hostPolicy(env)))return null;}catch{return null;}
 return host;
}
function eligible(kind,path){
 return validPath(path)&&(kind==='buyer_zip'?/\.zip$/i.test(path):kind==='cover_image'?/\.(png|jpe?g|webp)$/i.test(path):false);
}
function target(env,id){
 const ns=env.RELEASE_LEDGER;
 return ns.get(ns.idFromName('marketplace-ingestion:'+id));
}
async function ledgerCall(env,id,op,body){
 const r=await target(env,id).fetch(new Request('https://ledger.local/ingestion/'+op,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)}));
 if(!r.ok)throw Error('ingestion_denied');
 return r.json();
}
// Called only after existing controller Access verification and same-origin POST checks.
export async function grantIngestion(req,env,readJson){
 const host=ingestionHost(env);if(!host)return denied();
 const a=await readJson(req);
 if(!keys(a,'artifact_kind,bytes,expires_at,marketplace,path,project_id,release_id,request_id,schema,sha256')||a.schema!==SCHEMA||
    a.marketplace!=='gumroad'||!isId(a.request_id)||!isId(a.release_id)||!validProject(a.project_id)||
    !eligible(a.artifact_kind,a.path)||!isSha(a.sha256)||!Number.isInteger(a.bytes)||a.bytes<1||a.bytes>20_000_000||
    !Number.isInteger(a.expires_at)||a.expires_at<=now()||a.expires_at>now()+TTL)throw Error('invalid_ingestion_grant');
 const record=await env.CONTENT.get('pending/'+a.project_id+'/'+a.release_id+'.json');
 if(!record)throw Error('manifest_missing');
 const manifest=JSON.parse(await record.text());
 if(manifest.project_id!==a.project_id||manifest.release_id!==a.release_id||!validHost(manifest.hostname,a.project_id,hostPolicy(env))||
    !manifest.files?.some(f=>f.path===a.path&&f.sha256===a.sha256&&f.bytes===a.bytes))throw Error('unmanifested_artifact');
 const object=await env.CONTENT.head('blobs/'+a.sha256);
 if(!object||object.size!==a.bytes)throw Error('blob_unverified');
 const token=hex(crypto.getRandomValues(new Uint8Array(32)));
 await ledgerCall(env,a.request_id,'grant',{...a,token_sha256:await digest(token),host,remaining:MAX_READS});
 // Bearer is returned ONLY to the authenticated controller; never persisted in receipts.
 const url='https://'+host+'/v1/ingestion/'+a.request_id+'?token='+token;
 return json({schema:SCHEMA,state:'GRANTED',request_id:a.request_id,expires_at:a.expires_at,url,sha256:a.sha256,bytes:a.bytes});
}
export async function revokeIngestion(req,env,readJson){
 if(!ingestionHost(env))return denied();
 const a=await readJson(req);
 if(!keys(a,'request_id,schema')||a.schema!==SCHEMA||!isId(a.request_id))throw Error('invalid_revoke');
 await ledgerCall(env,a.request_id,'revoke',{request_id:a.request_id});
 return json({schema:SCHEMA,state:'REVOKED',request_id:a.request_id});
}
export async function serveIngestion(req,env,u){
 const host=ingestionHost(env);
 if(!host||u.hostname!==host||u.protocol!=='https:'||u.port||!['GET','HEAD'].includes(req.method))return denied();
 const id=u.pathname.match(/^\/v1\/ingestion\/([a-f0-9]{32})$/)?.[1], token=u.searchParams.get('token');
 if(!id||[...u.searchParams.keys()].join(',')!=='token'||!isSha(token))return denied();
 try{
  const grant=await ledgerCall(env,id,'consume',{request_id:id,token_sha256:await digest(token),host});
  if(!eligible(grant.artifact_kind,grant.path)||!isSha(grant.sha256)||!Number.isInteger(grant.bytes))return denied();
  const object=await env.CONTENT.get('blobs/'+grant.sha256);
  if(!object||object.size!==grant.bytes)return denied();
  const filename=grant.path.split('/').pop();
  const headers={...HEADERS,'content-type':contentType(grant.path),'content-length':String(grant.bytes),'content-disposition':'attachment; filename="'+filename+'"','accept-ranges':'none'};
  return new Response(req.method==='HEAD'?null:object.body,{status:200,headers});
 }catch{return denied()}
}
// The existing DO namespace provides atomic replay protection and read limits; grant IDs cannot be reused.
export async function ingestionLedger(req,state,env,operation){
 if(!ingestionHost(env)||req.method!=='POST'||!['grant','consume','revoke'].includes(operation))return denied();
 try{
  const input=await req.json();
  if(!isId(input?.request_id))throw Error('bad_id');
  const result=await state.storage.transaction(async txn=>{
   const key='marketplace_ingestion_grant';
   const previous=await txn.get(key);
   if(operation==='grant'){
    if(previous||input.host!==ingestionHost(env)||!isSha(input.token_sha256)||input.remaining!==MAX_READS||
       input.expires_at<=now()||input.expires_at>now()+TTL||!eligible(input.artifact_kind,input.path)||!isSha(input.sha256))throw Error('invalid_or_replay');
    await txn.put(key,input);return {granted:true};
   }
   if(!previous||previous.request_id!==input.request_id)throw Error('missing');
   if(operation==='revoke'){await txn.put(key,{...previous,revoked:true});return {revoked:true}}
   if(previous.revoked||previous.expires_at<=now()||previous.remaining<1||previous.host!==input.host||previous.host!==ingestionHost(env)||
      !isSha(input.token_sha256)||previous.token_sha256!==input.token_sha256)throw Error('expired_or_denied');
   await txn.put(key,{...previous,remaining:previous.remaining-1});
   return {path:previous.path,artifact_kind:previous.artifact_kind,sha256:previous.sha256,bytes:previous.bytes};
  });
  return json(result);
 }catch{return denied()}
}
