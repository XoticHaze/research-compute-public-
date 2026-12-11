import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const source = fs.readFileSync(new URL('../src/index.js', import.meta.url), 'utf8');
const rawClient = source.split('const client=' + String.fromCharCode(96))[1]
  .split(String.fromCharCode(96) + ';\nconst noStore')[0];
// Cook the worker template literal before running its browser script.
const code = Function('return ' + String.fromCharCode(96) + rawClient + String.fromCharCode(96))();
const proposal = {
  action: 'pi.release.apply', node_id: 'test-pi',
  source_repo: 'XoticHaze/CommandCenter', source_sha: 'a'.repeat(40),
  expected_release: 'r' + 'b'.repeat(12), expires_at: '2099-12-03T03:39:22Z',
  request_id: 'ccpi2-' + 'c'.repeat(64) + '-' + 'd'.repeat(16),
};
function setup() {
  let now=Date.parse('2026-01-01T00:00:00Z'), tick;
  class BrowserDate extends Date { static now(){ return now; } }
  const elements = {};
  const calls = [];
  let mode = 'ready', finishRoot;
  const element = () => ({
    children: [],
    append(...items) { this.children.push(...items); },
    set textContent(value) { this.children=[]; this._text=String(value); },
    get textContent() { return this._text; },
  });
  const get = (id) => elements[id] ??= element();
  const receive = async (path, options) => {
    calls.push({ path, options });
    const response = (body, status = 200) => ({
      ok: status === 200, status, json: async () => body,
    });
    if (path === '/api/status') return response({ initialized: true });
    if (path === '/api/storage-proposal')
      return response({ error: 'history_storage_disabled' }, 403);
    if (path === '/api/rejoin-proposal') {
      if (mode === 'root-pending') return response({ request: {...proposal,action:'pi.bot.rejoin_existing',
        request_id:'fixture-rejoin-other-operation'} });
      return response({ error: 'pi_owner_cloud_bot_rejoin_not_fresh' }, 403);
    }
    if (path === '/api/approve-rejoin') return response({ dispatched: true });
    if (path === '/api/approve-root') {
      if (mode === 'root-pending') await new Promise(r=>{ finishRoot=r; });
      if (mode === 'approve-stale') return response({ error: 'pi_owner_cloud_root_release_not_fresh' }, 403);
      if (mode === 'network') throw Error('Offline');
      return response({ dispatched: true });
    }
    if (path.startsWith('/api/receipt?')) return response({ status: 'failed' });
    assert.equal(path, '/api/proposal');
    if (mode === 'access')
      return { ok: false, status: 403, json: async () => { throw new SyntaxError(); } };
    if (mode === 'stale') return response({ error: 'pi_owner_cloud_root_release_not_fresh' }, 403);
    return response({ request: proposal });
  };
  new Function('document', 'fetch', 'Date', 'window', code)({ getElementById: get, createElement: element }, receive, BrowserDate,
    {setInterval(fn){ tick=fn; }});
  return { get, calls, finishRoot:()=>finishRoot(), setMode: (next) => { mode = next; }, moveClock: (next) => { now=next;tick(); } };
}
test('root form links the exact commit and labels the manifest digest', async () => {
  const { get } = setup();
  await get('load-proposal').onclick();
  assert.equal(get('request').value, JSON.stringify(proposal, null, 2));
  const rows = get('release-summary').children;
  assert.ok(rows.some((row) => row.children[0]?.href.endsWith('/commit/' + proposal.source_sha)));
  assert.ok(rows.some((row) => row.textContent === 'c'.repeat(64)));
  assert.match(get('result').textContent, /Nothing has been signed or dispatched/);
});
test('rejoin error cannot overwrite the root result', async () => {
  const { get } = setup();
  await get('load-proposal').onclick();
  const root = get('result').textContent;
  await get('load-rejoin').onclick();
  assert.equal(get('result').textContent, root);
  assert.match(get('rejoin-result').textContent, /pi_owner_cloud_bot_rejoin_not_fresh/);
});
test('approval requires a check and preserves the exact existing POST contract', async () => {
  const { get, calls } = setup();
  await get('load-proposal').onclick();
  await get('approve').onclick();
  assert.ok(!calls.some((call) => call.path === '/api/approve-root'));
  get('approved').checked = true;
  await get('approve').onclick();
  const call = calls.at(-1);
  assert.equal(call.path, '/api/approve-root');
  assert.deepEqual(JSON.parse(call.options.body), { request: proposal, approve_exact_release: true });
  await get('receipt').onclick();
  assert.match(get('result').textContent, /Check native root receipt/);
  assert.match(get('result').textContent, /"status": "failed"/);
});
test('failed load clears stale data and explains invalid sessions', async () => {
  const { get, setMode } = setup();
  await get('load-proposal').onclick();
  get('approved').checked = true;
  setMode('stale');
  await get('load-proposal').onclick();
  assert.equal(get('request').value, '');
  assert.equal(get('rid').value, '');
  assert.equal(get('approved').checked, false);
  assert.ok(get('release-summary').hidden);
  assert.match(get('result').textContent, /pi_owner_cloud_root_release_not_fresh/);
  setMode('access');
  await get('load-proposal').onclick();
  assert.match(get('result').textContent, /check your sign-in/);
});

test('expiry boundary drops confirmation, blocks POST and leaves receipt usable', async () => {
  const { get, calls, moveClock }=setup();
  moveClock(Date.parse(proposal.expires_at)-1250);
  await get('load-proposal').onclick();
  assert.match(get('root-freshness').textContent,/0m 2s left/);
  get('approved').checked=true;
  get('approved').onchange();
  assert.equal(get('approve').disabled,false);
  moveClock(Date.parse(proposal.expires_at));
  assert.equal(get('approved').checked,false);
  assert.equal(get('approve').disabled,true);
  await get('approve').onclick();
  assert.match(get('result').textContent,/Signing window closed.*check its native receipt first/);
  assert.ok(!calls.some(({path})=>path==='/api/approve-root'));
  assert.equal(get('rid').value,proposal.request_id);
  await get('receipt').onclick();
  assert.match(get('result').textContent,/Check native root receipt/);
});
test('already expired proposal returned after load never allows approval', async () => {
  const {get, calls, moveClock}=setup();
  moveClock(Date.parse(proposal.expires_at)+1);
  await get('load-proposal').onclick();
  assert.match(get('result').textContent,/Signing window closed/);
  get('approved').checked=true;
  await get('approve').onclick();
  assert.ok(!calls.some(({path})=>path==='/api/approve-root'));
});
test('server can reject freshness before client countdown reaches zero', async () => {
  const {get,calls,setMode}=setup();
  await get('load-proposal').onclick();
  get('approved').checked=true;
  setMode('approve-stale');
  await get('approve').onclick();
  assert.match(get('result').textContent,/pi_owner_cloud_root_release_not_fresh.*signer rejected.*fresh root release proposal/);
  assert.equal(get('approved').checked,false);
  assert.equal(get('approve').disabled,true);
  assert.equal(get('rid').value,proposal.request_id);
  await get('approve').onclick();
  assert.equal(calls.filter(({path})=>path==='/api/approve-root').length,1);
});
test('ambiguous failure preserves receipt and does not auto-retry', async () => {
  const {get,calls,setMode}=setup();
  await get('load-proposal').onclick();
  get('approved').checked=true;
  setMode('network');
  await get('approve').onclick();
  assert.match(get('result').textContent,/Sign and dispatch root release failed.*Check this request/);
  assert.equal(get('rid').value,proposal.request_id);
  assert.equal(get('approved').checked,false);
  assert.equal(calls.filter(({path})=>path==='/api/approve-root').length,1);
});
test('receipt operations preserve other result surfaces and report their own error', async () => {
  const {get}=setup();
  await get('load-proposal').onclick();
  const root=get('result').textContent;
  await get('rejoin-receipt').onclick();
  assert.equal(get('result').textContent,root);
  assert.match(get('rejoin-result').textContent,/Check native bot-only rejoin receipt failed/);
});

test('a dispatched request that expires keeps the same receipt reachable without replay', async () => {
  const { get, calls, moveClock } = setup();
  await get('load-proposal').onclick();
  get('approved').checked = true;
  await get('approve').onclick();
  moveClock(Date.parse(proposal.expires_at)+1);
  assert.match(get('root-freshness').textContent, /A missing receipt does not prove failure/);
  assert.match(get('result').textContent, /dispatched/);
  get('approved').checked = true;
  await get('approve').onclick();
  await get('receipt').onclick();
  assert.equal(calls.filter(c => c.path === '/api/approve-root').length,1);
  assert.ok(calls.at(-1).path.includes(encodeURIComponent(proposal.request_id)));
});

test('a lost approval response cannot make the same ID signable again in the loaded tab', async () => {
  const { get, calls, setMode } = setup();
  await get('load-proposal').onclick();
  const enter = async () => { get('approved').checked=true;get('approved').onchange();await get('approve').onclick(); };
  setMode('network');
  await enter();
  assert.equal(calls.filter(c=>c.path==='/api/approve-root').length,1);
  setMode('ready');
  await enter();
  assert.equal(calls.filter(c=>c.path==='/api/approve-root').length,1);
  assert.match(get('result').textContent,/already attempted.*native receipt/i);
  await get('load-proposal').onclick();
  await enter();
  assert.equal(calls.filter(c=>c.path==='/api/approve-root').length,1);
  await get('receipt').onclick();
  assert.ok(calls.at(-1).path.includes(encodeURIComponent(proposal.request_id)));

  const fresh = { ...proposal, request_id: 'ccpi2-'+'c'.repeat(64)+'-'+'e'.repeat(16) };
  get('request').value=JSON.stringify(fresh);
  get('request').oninput();
  await enter();
  const p = calls.filter(c=>c.path==='/api/approve-root');
  assert.equal(p.length,2);
  assert.deepEqual(JSON.parse(p[1].options.body),{request:fresh,approve_exact_release:true});
});

test('a failed reload does not discard the receipt locator of an attempted request', async () => {
  const { get, calls, setMode } = setup();
  await get('load-proposal').onclick();
  get('approved').checked=true;
  setMode('network');
  await get('approve').onclick();
  setMode('access');
  await get('load-proposal').onclick();
  assert.equal(get('request').value,'');
  assert.equal(get('rid').value,proposal.request_id);
  assert.equal(get('approve').disabled,true);
  await get('receipt').onclick();
  assert.ok(calls.at(-1).path.includes(encodeURIComponent(proposal.request_id)));
});

test('paste cannot enable a different operation or malformed request identity', async () => {
  const { get, calls } = setup();
  const models = [
    ['request','approved','approve',{...proposal,action:'pi.bot.rejoin_existing'}],
    ['request','approved','approve',{...proposal,request_id:'a?b'}],
    ['rejoin-request','rejoin-approved','approve-rejoin',proposal],
  ];
  for(const [input,box,submit,packet] of models){
    get(input).value=JSON.stringify(packet);get(input).oninput();
    get(box).checked=true;get(box).onchange();
    await get(submit).onclick();
    assert.equal(get(submit).disabled,true);
  }
  assert.ok(!calls.some(c=>c.path.startsWith('/api/approve-')));
});


test('root and rejoin approval cannot overlap in the existing browser page', async () => {
  const { get, calls, setMode, finishRoot }=setup();
  setMode('root-pending');
  await get('load-proposal').onclick();
  await get('load-rejoin').onclick();
  get('rejoin-approved').checked=true;
  get('rejoin-approved').onchange();
  assert.equal(get('approve-rejoin').disabled,false);
  get('approved').checked=true;
  get('approved').onchange();
  const pending=get('approve').onclick();
  try {
    await get('approve-rejoin').onclick();
    assert.equal(calls.filter(c=>c.path==='/api/approve-rejoin').length,0);
    assert.equal(get('approve-rejoin').disabled,true);
    assert.equal(get('rejoin-approved').checked,false);
    await get('receipt').onclick();  // root's own busy state prevents a conflicting local read
  } finally {
    finishRoot();
    await pending;
  }
  assert.equal(get('approve-rejoin').disabled,true);
  get('rejoin-approved').checked=true;
  get('rejoin-approved').onchange();
  await get('approve-rejoin').onclick();
  assert.equal(calls.filter(c=>c.path==='/api/approve-root').length,1);
  assert.equal(calls.filter(c=>c.path==='/api/approve-rejoin').length,1);
});
