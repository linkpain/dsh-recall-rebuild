import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Config } from '../dist/index.js';
import { ConsolidatedStore } from '../dist/consolidated.js';
import { runConsolidation } from '../dist/consolidate.js';
import { registerRecallRebuild, flushRecallPrefetch } from '../dist/recall.js';
import { NamespaceStore } from '../dist/namespace.js';
import { RebuildLogger } from '../dist/observability.js';

const root = fs.mkdtempSync(join(tmpdir(), 'recall-lifecycle-'));
const logger = { info() {}, warn() {} };
const opts = Config({}).consolidate;
function database() {
  const db = new ConsolidatedStore(fs.mkdtempSync(join(root, 'db-')), logger);
  db.load();
  return db;
}
function model(reply) {
  return {
    get: key => key === 'agentDefaultModel'
      ? { currentSelection: () => ({ provider: 'test', model: 'test' }) } : undefined,
    llm: { async *stream({ messages }) {
      yield { type: 'text-delta', text: await reply(messages[0].content[0].text) };
    } },
  };
}
const output = content => JSON.stringify({ memories: [{ type: 'stable-fact', content }] });
const a = { id: 'shared-id', userKey: 'im:x:A', content: '用户目前住在杭州西湖区，每天骑车上班。' };
const b = { ...a, userKey: 'im:x:B', content: '用户目前住在杭州滨江区，每天骑车上班。' };
const record = (id, content) => ({ id, content, type: 'fact', sceneName: '', family: '', priority: 1, timestampStr: '' });
function turns(ctx, search, config, db, obs) {
  let listener;
  ctx.on = (_, fn) => { listener = fn; };
  const ns = new NamespaceStore(fs.mkdtempSync(join(root, 'ns-')), logger);
  registerRecallRebuild(ctx, { ok: true, search }, config, logger, ns, obs, db);
  return async (id = 'agent', user = 'C') => {
    const text = '<dsh_im_source>' + JSON.stringify({ senderId: user, channel: 'x' }) + '</dsh_im_source>我现在住在哪里来着？';
    const messages = [{ source: { kind: 'user' }, content: [{ type: 'text', text }] }];
    const result = await listener({ messages, agent: { id } }, async () => ({ kind: 'enter', messages }));
    return result.messages.at(-1).content[0].text;
  };
}

try {
  const db = database();
  const legacy = { ...a, userKey: null, content: '用户目前住在杭州拱墅区，每天骑车上班。' };
  db.addPending([a, b, legacy], 50);
  const prompts = [];
  const ctx = model(text => { prompts.push(text); return output(text.slice(3)); });
  const run = () => runConsolidation(ctx, null, db, opts, logger);
  await Promise.all([run(), run()]);
  assert.equal(prompts.length, 3);
  assert.ok(prompts.every(p => !p.includes('2. ')));
  assert.equal(db.metaInfo().runCount, 1);
  assert.deepEqual(new Set(db.list().map(m => m.userKey)), new Set([a.userKey, b.userKey, null]));
  assert.equal(db.pending().length, 0);
  const mine = { ...db.list()[0], id: 'c', userKey: 'im:x:C', content: '用户目前住在杭州余杭区，每天骑车上班。' };
  db.upsert(mine);
  for (const m of db.list()) if (m.id !== mine.id) db.addLink(mine.id, m.id, 'legacy');
  const third = turns({}, () => [record('base', mine.content)], Config({ rebuild: { enabled: false } }), db);
  const injected = await third();
  assert.match(injected, /余杭区/);
  assert.doesNotMatch(injected, /西湖区|滨江区|拱墅区/);
  console.log('ok   同 ID 分区、并发巩固、旧版共享条目与跨用户联想过滤');

  const queue = database();
  queue.addPending([a, b], 50);
  const attempt = reply => runConsolidation(model(reply), null, queue, opts, logger);
  await attempt(() => { throw Error('offline'); });
  assert.equal(queue.pending().length, 2);
  assert.equal(queue.metaInfo().runCount, 0);
  await attempt(text => text.includes('西湖区') ? output(a.content) : 'not JSON');
  assert.deepEqual(queue.pending().map(m => m.userKey), [b.userKey]);
  assert.equal(queue.metaInfo().runCount, 0);
  await attempt(() => {
    queue.addPending([{ ...b, content: '我已经搬去了成都' }], 50);
    return output(b.content);
  });
  assert.equal(queue.pending()[0].content, '我已经搬去了成都');
  await attempt(() => '{"memories":[]}');
  assert.equal(queue.pending().length, 0);
  console.log('ok   全部失败、部分失败、同 ID 并发更新、有效空结果');

  let city = '杭州';
  let calls = 0;
  const llm = model(() => { calls++; return '我记得你在' + city + '生活，每天骑车去上班。'; });
  let extra = true;
  const search = () => [record('address', '用户最近住在' + city + '。'),
    ...(extra ? [record('bike', '用户每天骑车去上班。')] : [])];
  const events = [];
  const next = turns(llm, search, Config({}), undefined, { log: e => events.push(e) });
  await next();
  await flushRecallPrefetch();
  await next();
  assert.equal(events.at(-1).rebuiltFrom, 'prefetch');
  city = '成都';
  assert.doesNotMatch(await next(), /杭州/);
  assert.equal(events.at(-1).rebuiltFrom, 'raw-prefetch');
  await flushRecallPrefetch();
  extra = false;
  assert.doesNotMatch(await next(), /骑车/);
  await flushRecallPrefetch();
  await next('other');
  await flushRecallPrefetch();
  assert.equal(calls, 4);
  extra = true;
  assert.match(await next('other'), /骑车/);
  assert.equal(events.at(-1).rebuiltFrom, 'raw-prefetch');
  await flushRecallPrefetch();
  await next('other');
  assert.equal(events.at(-1).rebuiltFrom, 'prefetch');
  await flushRecallPrefetch();
  console.log('ok   同 ID 改口、移除依据、跨 agent 缓存隔离、新增依据后重建并复用');

  // Retrieval order is not a fact's date. Test across separate real consolidation runs.
  const facts = database();
  async function observe(id, city, date) {
    const content = '用户住在' + city + '。';
    facts.addPending([{id, userKey:null, content, evidenceAt:Date.parse(date)}],50);
    await runConsolidation(model(()=>output(content)),null,facts,opts,logger);
    assert.equal(facts.pending().length,0);
  }
  await observe('one','杭州','2026-01-01');
  await observe('two','成都','2026-03-01');
  await observe('one','杭州','2026-01-01');
  await observe('other','苏州','2026-02-01');
  const current = () => facts.list().filter(m=>m.status==='active').map(m=>m.content);
  assert.deepEqual(current(),['用户住在成都。']);
  const oldQuery = [record('one','用户住在杭州。')];
  const user = [{source:{kind:'user'},content:[{type:'text',text:'我现在住在哪里？'}]}];
  let preStep;
  registerRecallRebuild({on:(_,fn)=>{preStep=fn;}},{ok:true,search:()=>oldQuery},Config({rebuild:{enabled:false}}),logger,undefined,undefined,facts);
  const injection = await preStep({messages:user},async()=>({kind:'enter',messages:user}));
  assert.match(injection.messages.at(-1).content[0].text,/成都/);
  assert.doesNotMatch(injection.messages.at(-1).content[0].text,/杭州/);
  assert.equal(facts.pending().length,0);
  await observe('three','杭州','2026-05-01');
  assert.deepEqual(current(),['用户住在杭州。']);
  const sameBatch = database();
  sameBatch.addPending([{id:'test',userKey:null,content:'记录中有两次搬家，时间顺序不详'}],50);
  await runConsolidation(model(()=> JSON.stringify({memories:['用户住在杭州','用户住在成都'].map(content=>({content,type:'stable-fact'}))})),null,sameBatch,opts,logger);
  assert.deepEqual(sameBatch.list().map(m=>m.status),['active','active']);
  console.log('ok   旧证据回放、跨轮次搬家、迁回原址和同批无日期冲突');

  const logDir = join(root, 'audit');
  const stats = new RebuildLogger({ logDir, enabled: true, includeFragments: false, logger });
  const raw = { ...events[0], query: '私密问题' };
  for (const rebuiltFrom of ['raw', 'raw-prefetch', 'fallback']) stats.log({ ...raw, rebuiltFrom });
  assert.equal(stats.snapshot().rebuilt, 0);
  const readLog = () => fs.readFileSync(join(logDir, fs.readdirSync(logDir).find(n => n.endsWith('.log'))), 'utf8');
  assert.doesNotMatch(readLog(), /杭州|私密问题|骑车/);
  stats.log(events[1]);
  assert.equal(stats.snapshot().rebuilt, 1);
  const counts = new RebuildLogger({ logDir: join(root, 'counts'), enabled: false, includeFragments: false, logger });
  counts.log(raw);
  assert.equal(counts.persistedStats().rounds, 1);
  assert.deepEqual(fs.readdirSync(join(root, 'counts')), ['stats.json']);
  const disabled = new RebuildLogger({ logDir: join(root, 'off'), enabled: false, statsEnabled: false, includeFragments: false, logger });
  disabled.log(raw);
  disabled.flushStats();
  assert.equal(fs.existsSync(join(root, 'off')), false);
  console.log('ok   重建计数与日志隐私开关');
} finally {
  await flushRecallPrefetch();
  fs.rmSync(root, { recursive: true, force: true });
}

// Also exercised by the Node 22/24 CI lifecycle step.
await import('./eval-dialogue.mjs');
