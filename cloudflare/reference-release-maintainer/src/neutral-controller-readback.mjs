// Private, review-only deployment readback for two existing neutral controllers.
const ACCOUNT = "b33595eb85f346b0d1bf201810b4499a";
const API = "https://api.cloudflare.com/client/v4/accounts/" + ACCOUNT + "/workers/scripts/";
const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const NS = /^[0-9a-f]{32}$/;
const MAX_RESPONSE_BYTES = 512 * 1024;
const REQUEST = /^cc-neutral-controllers-ro-[0-9a-f]{32}$/;
const CONTROLLERS = [
  ["reference-maintenance-authority-v1", "AUTHORITY_STATE", "AuthorityState", "MAINTAINER", "reference-release-maintainer-v1"],
  ["reference-release-maintainer-v1", "MAINTENANCE_LEDGER", "MaintenanceLedger", "MAINTENANCE_AUTHORITY", "reference-maintenance-authority-v1"],
];
function requireIt(ok, code) {
  if (!ok) throw Error("neutral_controller_" + code);
}
async function readBoundedJson(response) {
  const len = response.headers.get("content-length");
  if (len !== null && (!/^\d+$/.test(len) || Number(len) > MAX_RESPONSE_BYTES)) throw Error();
  const reader = response.body?.getReader();
  if (!reader) throw Error();
  const decoder = new TextDecoder("utf-8", {fatal: true});
  let bytes = 0;
  let text = "";
  let complete = false;
  try {
    for (;;) {
      const {done, value} = await reader.read();
      if (done) {
        complete = true;
        break;
      }
      bytes += value.byteLength;
      if (bytes > MAX_RESPONSE_BYTES) throw Error();
      text += decoder.decode(value, {stream: true});
    }
    return JSON.parse(text + decoder.decode());
  } finally {
    if (!complete) void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
async function get(path, token, request, signal) {
  let body;
  try {
    const response = await request(API + path, {
      method: "GET", redirect: "error", signal,
      headers: {authorization: "Bearer " + token, accept: "application/json"},
    });
    if (!response.ok) throw Error();
    body = await readBoundedJson(response);
  } catch {
    throw Error("neutral_controller_provider_read_failed");
  }
  requireIt(body?.success === true && body.result, "provider_response_rejected");
  return body.result;
}
function active(result) {
  const rows = result?.deployments;
  requireIt(Array.isArray(rows) && rows.length > 0 &&
    rows.every(row => row && UUID.test(row.id) && Number.isFinite(Date.parse(row.created_on))),
    "deployment_inventory_rejected");
  // The provider's first record is serving; never infer another active row.
  const [row, ...older] = rows;
  const servingAt = Date.parse(row.created_on);
  requireIt(older.every(record => Date.parse(record.created_on) < servingAt) &&
    row.versions?.length === 1 && row.versions[0]?.percentage === 100 &&
    UUID.test(row.versions[0]?.version_id), "deployment_split_or_ambiguous");
  return {deployment_id: row.id, active_version_id: row.versions[0].version_id};
}
function layout(metadata, version, [worker, doName, className, serviceName, peer]) {
  requireIt(metadata?.id === version && Array.isArray(metadata.resources?.bindings),
    "version_binding_inventory_rejected");
  const bindings = metadata.resources.bindings;
  const usable = name => {
    const records = bindings.filter(b => b?.name === name);
    requireIt(records.length === 1, "expected_binding_not_unique");
    return records[0];
  };
  const durable = usable(doName);
  const service = usable(serviceName);
  const production = binding => binding.environment === undefined || binding.environment === "production";
  requireIt(durable.type === "durable_object_namespace" && durable.class_name === className &&
    NS.test(durable.namespace_id) &&
    (durable.script_name === undefined || durable.script_name === worker) &&
    durable.dispatch_namespace === undefined && production(durable) &&
    service.type === "service" && service.service === peer &&
    production(service) &&
    (service.entrypoint === undefined || service.entrypoint === "default"), "binding_identity_rejected");
  return {namespace_id: durable.namespace_id, class_name: className, service_binding: serviceName, peer_worker: peer};
}
async function readWorker(pin, token, request, signal) {
  const [worker] = pin;
  const first = active(await get(worker + "/deployments", token, request, signal));
  const [meta, latest] = await Promise.all([
    get(worker + "/versions/" + first.active_version_id, token, request, signal),
    get(worker + "/versions", token, request, signal),
  ]);
  const binds = layout(meta, first.active_version_id, pin);
  const latestId = latest?.items?.[0]?.id;
  requireIt(UUID.test(latestId), "latest_version_rejected");
  const second = active(await get(worker + "/deployments", token, request, signal));
  requireIt(first.deployment_id === second.deployment_id && first.active_version_id === second.active_version_id,
    "active_version_changed");
  return {worker, ...first, latest_version_id: latestId, ...binds};
}
export async function readNeutralControllerDeployment(env, requestId, request = fetch) {
  requireIt(env?.NEUTRAL_CONTROLLER_READBACK_ENABLED === "1" &&
    env.CLOUDFLARE_ACCOUNT_ID === ACCOUNT, "readback_disabled_or_wrong_account");
  requireIt(typeof requestId === "string" && REQUEST.test(requestId) &&
    requestId === env.NEUTRAL_CONTROLLER_READBACK_REQUEST_ID, "readback_request_not_admitted");
  requireIt(typeof env.NEUTRAL_CONTROLLER_READONLY_TOKEN?.get === "function",
    "readonly_custody_unavailable");
  let token;
  try { token = await env.NEUTRAL_CONTROLLER_READONLY_TOKEN.get(); }
  catch { throw Error("neutral_controller_readonly_custody_unavailable"); }
  requireIt(typeof token === "string" && /^[A-Za-z0-9_-]{20,200}$/.test(token), "readonly_custody_unavailable");
  // Admission and Cloudflare-side read-only credential policy must be verified
  // independently. This leaf cannot certify the token's provider policy.
  const signal = AbortSignal.timeout(10000);
  const workers = await Promise.all(CONTROLLERS.map(pin => readWorker(pin, token, request, signal)));
  requireIt(new Set(workers.map(row => row.namespace_id)).size === workers.length,
    "controller_namespace_not_distinct");
  return {schema: "commandcenter.neutral.controller_readback.v1", request_id: requestId,
    workers, provider_mutations: 0, secret_material_included: false, deployment_authorized: false};
}
