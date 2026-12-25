// Deterministic pre-step integration tests. No network, user data or live models.
import assert from 'node:assert/strict';
import { RebuildLogger } from '../dist/observability.js';
import { mountSeaWeb } from '../dist/web.js';
import { Config } from '../dist/index.js';
import { registerRecallRebuild, flushRecallPrefetch } from '../dist/recall.js';
import { makeTextStore } from '../dist/sources/kit.js';

const logger = { info() {}, warn: msg => { throw Error(msg); } };
const trip = '用户去湖边时坐地铁，出站再步行十分钟。';
const shore = '湖的北岸比较安静，豆包在那里可以放松下来。';
const doc = (id, text) => ({ id, text, type: 'fact', hints: [], scene: '', ts: '', family: 'fixture' });
const docs = [doc('trip', trip), doc('shore', shore)];
const question = '上次去湖边坐什么交通工具？';
const follow = '上次带豆包去湖边，哪边比较安静？';
const msg = text => ({ source: { kind: 'user' }, content: [{ type: 'text', text }] });
const real = makeTextStore('eval', docs, logger);
const records = real.search(question, 5);
let rounds = 0;
function dialogue(settings = {}, store = real, db, obs) {
  let listener;
  const prompts = [], events = [];
  const ctx = {
    get: key => key === 'agentDefaultModel' ? { currentSelection: () => ({ provider:'test', model:'test' }) } : undefined,
    on: (_, fn) => { listener = fn; },
    llm: { async *stream({messages}) {
      const prompt = messages[0].content[0].text;
      prompts.push(prompt);
      yield {type:'text-delta', text:prompt.split('检索到的记忆碎片')[0].includes('安静') ? shore : trip};
    } },
  };
  registerRecallRebuild(ctx, store, Config(settings), logger, undefined, { log: e => { events.push(e); obs?.log(e); } }, db);
  return { prompts, events, async ask(text, history = []) {
    const messages = [msg(text)];
    const result = await listener({messages: [...history, ...messages], agent: {id:'test'}},
      async () => ({kind:'enter', messages}));
    await flushRecallPrefetch();
    assert.deepEqual(result.messages[0], msg(text));
    rounds++;
    return {body: result.messages[1]?.content[0].text ?? '', ...events.at(-1)};
  }};
}

// A real ranker may change the order. Also keep order fixed to isolate query invalidation.
for (const store of [real, {ok:true, search: () => records.slice()}]) {
  const d = dialogue({}, store);
  assert.equal((await d.ask(question)).rebuiltFrom, 'raw-prefetch');
  assert.equal((await d.ask(question)).rebuiltFrom, 'prefetch');
  const changed = await d.ask(follow);
  assert.match(changed.body, /北岸/);
  assert.equal(changed.rebuiltFrom, 'raw-prefetch');
  assert.equal((await d.ask(follow)).rebuilt, shore);
  assert.equal(d.prompts.length, 2);
  assert.equal((await d.ask(follow, [msg('换一个湖再问你')])).rebuiltFrom, 'raw-prefetch');
}
console.log('ok  连续追问、相同候选、同问复用和上下文变化');

const accessed = [];
const disabled = dialogue({rebuild:{enabled:false},consolidate:{enabled:false}}, real,
  new Proxy({}, {get: (_, key) => { accessed.push(key); return () => []; }}));
assert.match((await disabled.ask(question)).body, /地铁/);
assert.deepEqual(accessed, []);
console.log('ok  关闭巩固后不读、不写、不强化，原始记忆仍可用');

const long = {ok:true, search: () => [
  {...records[0], id:'first', content:trip.repeat(20)},
  {...records[1], id:'second', content:'我的雨伞是紫色的。'},
]};
const limited = dialogue({rebuild:{prefetch:false,maxTotalChars:200,maxMemoryChars:400}},long);
const built = await limited.ask(question);
assert.doesNotMatch(limited.prompts[0], /雨伞/);
assert.match(built.body, /记忆依据: first\)/);
const duplicate = dialogue({rebuild:{enabled:false}},
  {ok:true, search: () => [records[0], {...records[0], id:'copy'}]});
assert.doesNotMatch((await duplicate.ask(question)).body, /copy/);
console.log('ok  模型输入限长、原文去重后均只列实际提供的依据');

// Date order is independent of rank. Replaying a historical question may show old evidence.
const city = (id, place, date) => ({...records[0], id, content:'用户住在' + place + '。', timestampStr:date});
const older = city('before','杭州','2026-01-10');
const current = city('now','成都','2026-10-10');
const changedCity = dialogue({rebuild:{enabled:false}}, {ok:true, search:() => [older, current]});
const today = await changedCity.ask('我现在住在哪里？');
assert.match(today.body,/成都/);
assert.doesNotMatch(today.body,/杭州/);
const past = await changedCity.ask('我以前住在哪里？');
assert.match(past.body,/杭州/);
assert.match(past.body,/记录日期 2026-01-10/);
const ties = dialogue({rebuild:{enabled:false}}, {ok:true, search:() => [older, {...current,timestampStr:older.timestampStr}]});
assert.equal((await ties.ask('我现在住在哪里？')).sourceIds.length,2);
const negation = dialogue({rebuild:{enabled:false}}, {ok:true, search:() => [
  {...older,content:'用户喜欢咖啡。'}, {...current,content:'用户不喜欢咖啡。'}]});
assert.deepEqual((await negation.ask('我喜欢咖啡吗？')).sourceIds,['now']);
const latest = await dialogue({rebuild:{maxResults:1,enabled:false}}).ask(follow, [msg('地铁出站步行十分钟'.repeat(25))]);
assert.deepEqual(latest.sourceIds,['shore']);
console.log('ok  旧住址、历史查询、同日证据、否定偏好和长历史切题性');

const recorder = (previewText) => new RebuildLogger({logDir:'',enabled:false,statsEnabled:false,includeFragments:false,previewText,logger});
const privateLog = recorder(false);
const source = {ok:true,search:() => records.map(m => ({...m,source:'prime'}))};
const redacted = dialogue({},source,undefined,privateLog);
await redacted.ask(question);
assert.equal(privateLog.lastRecall().cache,'miss');
assert.doesNotMatch(JSON.stringify(privateLog.lastRecall()),/湖边|交通工具|地铁/);
const log = recorder(true);
assert.equal(log.lastRecall(), null);
const visible = dialogue({},source,undefined,log);
await visible.ask(follow);
await visible.ask(follow);
const detail = log.lastRecall();
assert.equal(detail.cache,'hit');
assert.equal(detail.result,shore);
assert.equal(detail.candidates[0].source,'prime');
assert.equal(detail.candidates[0].supplied,true);
assert.equal(detail.query,follow);
const noResult = dialogue({}, {ok:true, search:()=>[]}, undefined,log);
await noResult.ask('换个无关的话题');
assert.equal(log.lastRecall().mode,'none');
assert.equal(log.lastRecall().result,'');
const skipped = dialogue({rebuild:{prefetchFallbackMode:'skip'}},source,undefined,log);
await skipped.ask(question);
assert.equal(log.lastRecall().cache,'miss');
assert.equal(log.lastRecall().mode,'none');
assert.ok(log.lastRecall().candidates.every(c => !c.supplied));
await visible.ask('<dsh_im_source>{"senderId":"private-id"}</dsh_im_source>' + question);
assert.doesNotMatch(JSON.stringify(log.lastRecall()),/湖边|交通工具|地铁|private-id/);
assert.equal(log.lastRecall().preview,'private');
let handler;
mountSeaWeb({inject:([,name], use) => {
  if (name === 'webRuntime') use({effect: fn=>fn(), webServer:{register:route=>{handler=route.handler;}}});
}}, () => ({}), {enabled:false,logger,settings:{dir:'.',config:()=>Config({}),lastRecall:()=>detail}});
async function read(url, host='localhost', ip='127.0.0.1', site='same-origin', preview='1') {
  const response={};
  await handler({method:'GET',url:'/recall-rebuild/settings/'+url,socket:{remoteAddress:ip},
    headers:{host,'sec-fetch-site':site,'x-recall-preview':preview}}, {
    writeHead(status,headers){Object.assign(response,{status,headers});},
    end(body){response.body = body;},
  });
  return response;
}
const response = await read('recall');
assert.equal(response.headers['cache-control'],'no-store');
assert.equal(JSON.parse(response.body).result,shore);
assert.doesNotMatch((await read('data')).body,/湖边|交通工具|地铁/);
assert.equal((await read('recall','localhost','192.0.2.2')).status,403);
assert.equal((await read('recall','localhost','127.0.0.1','cross-site')).status,403);
assert.equal((await read('recall','localhost','127.0.0.1','same-origin','')).status,403);
console.log('ok  详情来源、缓存、空结果、跳过、默认脱敏、IM 隐私和本机访问限制');
// Additional vocabulary and distractors outside the original 40 questions.
const travel = makeTextStore('travel', [
  doc('bike','用户把自行车停在图书馆西门。'),
  doc('flight','用户订了下周四早上的航班。'),
  doc('other','用户每周骑车上班，路过书店。'),
  doc('coffee','用户把咖啡放在图书馆里。'),
],logger);
assert.equal(travel.search('上回单车停在哪里？',1)[0].id,'bike');
assert.equal(travel.search('下周的机票订好了吗？',1)[0].id,'flight');
assert.equal(travel.search('我每周骑车上班会路过哪儿？',1)[0].id,'other');
console.log('ok  关联词召回与直接命中优先级');
const pasted = dialogue({}, source);
const prefix = '一段很长的背景材料。'.repeat(85);
await pasted.ask(prefix + question);
const nextTopic = await pasted.ask(prefix + follow);
assert.equal(nextTopic.cache, 'miss');
assert.match(pasted.prompts.at(-1), /哪边比较安静/);
console.log('ok  长文本末尾的问题变化使旧缓存失效');
console.log('已验证 ' + rounds + ' 轮模拟对话');
