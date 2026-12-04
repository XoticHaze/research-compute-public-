// Default-off scoped role in the existing independent maintenance authority.
// No new key, service, deployment, ingress, or trust enrollment. The owner
// must separately approve the existing key for this role and enroll its SPKI
// through the target's protected trust mechanism. Never put real pins here.
const FIELDS = ["schema","issuer","job_id","node_id","command","request_blob",
  "release_ref","package_blob","package_sha256","package_bytes","issued_at","expires_at","approved"];
const ENVELOPE_FIELDS = ["schema","job_id","node_id","issuer","key_sha256","payload_b64","signature_b64"];
const GRANT_SCHEMA = "commandcenter.lenny_release_grant.v1";
export const LENNY_ENVELOPE = "commandcenter.lenny_signed_release_grant.v1";
const ISSUER = "cc-lenny-maintenance";
const hex = (s,n) => typeof s === "string" && s.length===n && /^[0-9a-f]+$/.test(s);
const exact = (o,k) => o!==null && typeof o==="object" && !Array.isArray(o) &&
  Object.keys(o).length===k.length && k.every(x=>Object.hasOwn(o,x));
const need = (yes,error) => { if (!yes) throw new Error(error); };
const utc = s => typeof s==="string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/.test(s);
export function canonicalLenny(v) {
  if (Array.isArray(v)) return "["+v.map(canonicalLenny).join(",")+"]";
  if (v && typeof v==="object") return "{"+Object.keys(v).sort()
    .map(k=>JSON.stringify(k)+":"+canonicalLenny(v[k])).join(",")+"}";
  return JSON.stringify(v);
}
export function validateLennyGrant(g, nowMs=Date.now()) {
  need(exact(g,FIELDS),"lenny_grant_shape");
  need(g.schema===GRANT_SCHEMA && g.issuer===ISSUER && g.node_id==="lenny" &&
    g.command==="lenny.maintenance.apply_pinned_v1" && g.approved===true &&
    typeof g.job_id==="string" && /^[a-z][a-z0-9-]{5,79}$/.test(g.job_id),
    "lenny_grant_scope");
  need(hex(g.request_blob,40) && hex(g.release_ref,40) && hex(g.package_blob,40) &&
    hex(g.package_sha256,64) && Number.isInteger(g.package_bytes) &&
    g.package_bytes>=1 && g.package_bytes<=180000,"lenny_grant_pins");
  need(utc(g.issued_at) && utc(g.expires_at),"lenny_grant_time");
  const start=Date.parse(g.issued_at),end=Date.parse(g.expires_at);
  need([start,end,nowMs].every(Number.isFinite) && start<=nowMs &&
    nowMs<end && end-start<=3600000 && end>start,"lenny_grant_window");
  // Reject normalized invalid dates, e.g. February 30.
  const norm=s=>s.replace(/(?:\.(\d{1,3}))?Z$/,(_,f)=>"."+((f||"")+"000").slice(0,3)+"Z");
  need(new Date(start).toISOString()===norm(g.issued_at) &&
       new Date(end).toISOString()===norm(g.expires_at),"lenny_grant_date");
  return g;
}
export function buildOwnerApprovedLennyGrant(env,nowMs=Date.now()) {
  need(env && env.LENNY_RELEASE_SIGNING_ENABLED==="1","lenny_signing_disabled");
  need(hex(env.LENNY_OWNER_APPROVAL_SHA256,64),"lenny_owner_approval_absent");
  need(typeof env.LENNY_EXPECTED_AUTHORITY_KEY_ID==="string" &&
    /^sha256:[0-9a-f]{64}$/.test(env.LENNY_EXPECTED_AUTHORITY_KEY_ID) &&
    hex(env.LENNY_EXPECTED_SPKI_SHA256,64),"lenny_owner_key_pin_absent");
  need(typeof env.LENNY_APPROVED_GRANT_JSON==="string" &&
    env.LENNY_APPROVED_GRANT_JSON.length<=4096,"lenny_grant_config_bound");
  let grant;
  try { grant=JSON.parse(env.LENNY_APPROVED_GRANT_JSON); }
  catch { throw new Error("lenny_grant_config_invalid"); }
  validateLennyGrant(grant,nowMs);
  return {grant,signer_key_id:env.LENNY_EXPECTED_AUTHORITY_KEY_ID,
    spki_sha256:env.LENNY_EXPECTED_SPKI_SHA256,
    approval_sha256:env.LENNY_OWNER_APPROVAL_SHA256};
}
export function validateLennySigningRequest(candidate,env,nowMs=Date.now()) {
  const approved=buildOwnerApprovedLennyGrant(env,nowMs);
  need(canonicalLenny(candidate)===canonicalLenny(approved),"lenny_owner_pin_mismatch");
  return approved;
}
export function lennyPayload(grant,nowMs=Date.now()) {
  // The installed Windows verifier signs the exact JSON bytes (no prefix).
  return new TextEncoder().encode(canonicalLenny(validateLennyGrant(grant,nowMs)));
}
export function lennySpki(raw) {
  need(raw instanceof Uint8Array && raw.length===65 && raw[0]===4,"lenny_public_key_shape");
  const der=new Uint8Array(91);
  der.set([0x30,0x59,0x30,0x13,0x06,0x07,0x2a,0x86,0x48,0xce,0x3d,0x02,0x01,
    0x06,0x08,0x2a,0x86,0x48,0xce,0x3d,0x03,0x01,0x07,0x03,0x42,0x00],0);
  der.set(raw,26);
  return der;
}
export function validateLennyIssuedEnvelope(e,a,nowMs=Date.now()) {
  need(exact(e,ENVELOPE_FIELDS) && e.schema===LENNY_ENVELOPE &&
    e.job_id===a.grant.job_id && e.node_id==="lenny" && e.issuer===ISSUER &&
    e.key_sha256===a.spki_sha256,"lenny_envelope_identity");
  need(typeof e.payload_b64==="string" && e.payload_b64.length<=8192 &&
    typeof e.signature_b64==="string" && /^[A-Za-z0-9+/]{86}==$/.test(e.signature_b64),
    "lenny_envelope_encoding");
  const expected=lennyPayload(a.grant,nowMs);
  const raw=Uint8Array.from(atob(e.payload_b64),c=>c.charCodeAt(0));
  need(raw.length===expected.length && raw.every((v,i)=>v===expected[i]),"lenny_envelope_payload_mismatch");
  return e;
}
