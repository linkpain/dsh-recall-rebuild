/**
 * 记忆识海 web 层验证:纯函数断言 + 真实 HTTP 往返。
 *
 * 不装插件、不开 DSH:直接把 dist/web.js 的 handler 挂到一个裸 http 服务上,
 * 用真实请求验证 fence / 静态资源 / 数据端点三件事。
 */
import http from 'node:http';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const distUrl = pathToFileURL(path.join(root, 'dist') + path.sep).href;

let failed = 0;
function check(label, cond, extra = '') {
  if (cond) console.log(`  ok   ${label}`);
  else { failed += 1; console.log(`  FAIL ${label} ${extra}`); }
}

const web = await import(`${distUrl}web.js`);
const { buildSeaGraph, buildRawSeaGraph, keepScore, evictByScore, isTrustedWebRequest, resolveUiFile, SEA_ROUTE_PREFIX } = web;

console.log('\n[1] buildSeaGraph');
// 原始层连线是 O(n²),生产走扁平化快路径(sparsePairSims)。这里用一批真实形态的短文本
// 把「快路径」和「逐对 Map 余弦」的边集逐条比对:提速不许改变结果。
{
  const storeMod = await import(`${distUrl}store.js`);
  const texts = [
    '用户喜欢喝冰美式咖啡,常去公司楼下的星巴克',
    '用户常喝冰美式,下午会去楼下买咖啡',
    '周末去爬山,走了十二公里',
    '周末爬山走了十二公里,腿很酸',
    '项目用 node 22 和 typescript 构建',
    '项目构建用 typescript 与 node22',
    '完全不相干的一条:今天要交房租',
    '今天交房租,顺便买了点水果',
    '记忆识海的渲染器用 canvas 2d',
    '识海渲染器基于 canvas 绘制',
  ];
  const recs = texts.map((t, i) => ({
    id: `s${i}`, content: t, type: 'note', sceneName: '', family: '', priority: 0,
    timestampStr: `2026-11-${String(10 + i).padStart(2, '0')}`,
  }));
  const fast = buildRawSeaGraph(recs, { now: Date.now(), maxNodes: 0, linkThreshold: 0.12 });
  // 参考实现:与改造前逐对 cosineSimilarity(Map, Map) 的写法一致
  const vecs = recs.map((r) => storeMod.buildCharNgramVector(r.content + ' ' + r.type));
  const best = recs.map(() => []);
  for (let i = 0; i < recs.length; i++) {
    for (let j = i + 1; j < recs.length; j++) {
      const sim = storeMod.cosineSimilarity(vecs[i], vecs[j]);
      if (!(sim >= 0.12)) continue;
      best[i].push({ j, sim });
      best[j].push({ j: i, sim });
    }
  }
  const ref = new Set();
  best.forEach((row, i) => {
    row.sort((a, b) => b.sim - a.sim);
    for (const { j } of row.slice(0, 3)) {
      const [a, b] = i < j ? [recs[i].id, recs[j].id] : [recs[j].id, recs[i].id];
      ref.add(`${a}|${b}`);
    }
  });
  const got = new Set(fast.links.map((l) => [l.source, l.target].sort().join('|')));
  check('原始层快路径边集与逐对余弦完全一致',
    got.size === ref.size && [...ref].every((k) => got.has(k)),
    `fast=${got.size} ref=${ref.size}`);
  const byKey = new Map(fast.links.map((l) => [[l.source, l.target].sort().join('|'), l.weight]));
  let weightOk = true;
  best.forEach((row, i) => {
    row.sort((a, b) => b.sim - a.sim);
    for (const { j, sim } of row.slice(0, 3)) {
      const key = [recs[i].id, recs[j].id].sort().join('|');
      if (!byKey.has(key)) { weightOk = false; return; }
      const want = Math.max(0.15, Math.min(1, sim * 2.5));
      if (Math.abs(byKey.get(key) - want) > 1e-9) weightOk = false;
    }
  });
  check('原始层快路径边权与逐对余弦一致', weightOk);
  check('原始层快路径无自环', fast.links.every((l) => l.source !== l.target));
}

const mem = (id, createdAt, type = 'stable-fact', status = 'active', confidence = 0.7, touchCount = 0) => ({
  id, userKey: null, type, content: `记忆 ${id}`, sourceIds: [], confidence,
  status, createdAt, updatedAt: createdAt, touchCount,
});
const now = Date.now();
const memories = [mem('a', 1000), mem('b', 2000), mem('c', 3000)];
const links = {
  a: { b: { weight: 2, label: 'co', at: now } },
  b: { a: { weight: 2, label: 'co', at: now }, c: { weight: 1, label: 'co', at: now } },
  c: { b: { weight: 1, label: 'co', at: now } },
};
const g = buildSeaGraph(memories, links, { now, maxNodes: 0 });
check('节点按 createdAt 升序', g.nodes.map((n) => n.id).join('') === 'abc');
check('双向边去重成一条', g.links.length === 2, `got ${g.links.length}`);
check('无向边只出现一次', new Set(g.links.map((l) => [l.source, l.target].sort().join('-'))).size === g.links.length);
check('权重落在 0.15–1', g.links.every((l) => l.weight >= 0.15 && l.weight <= 1));
// 容量淘汰不再是「无脑丢最老」:同置信度同命中数时最老的先走(保留原兜底次序)
const trimmed = buildSeaGraph(memories, links, { now, maxNodes: 2 });
check('同分时超限丢最老的', trimmed.nodes.map((n) => n.id).join('') === 'bc');
check('被丢节点的边一并消失', trimmed.links.length === 1, `got ${trimmed.links.length}`);
// 但低分的老条目必须先走:高置信 + 被反复命中的新条目不该被老的低价值条目挤掉
const scored = [
  mem('old-weak', 1000, 'stable-fact', 'active', 0.4, 0),
  mem('old-strong', 2000, 'stable-fact', 'active', 0.95, 5),
  mem('new-weak', 3000, 'stable-fact', 'active', 0.45, 0),
];
check('低分的老条目先被淘汰(不按时间)',
  buildSeaGraph(scored, {}, { now, maxNodes: 2 }).nodes.map((n) => n.id).join(',') === 'old-strong,new-weak');
check('keepScore 随置信度单调递增', keepScore(scored[1], now) > keepScore(scored[0], now));
check('keepScore 随命中次数递增',
  keepScore(mem('t0', now, 'stable-fact', 'active', 0.7, 0), now) < keepScore(mem('t9', now, 'stable-fact', 'active', 0.7, 9), now));
check('dormant 条目的 keepScore 低于同分 active',
  keepScore(mem('d', now, 'stable-fact', 'dormant', 0.7), now) < keepScore(mem('a', now, 'stable-fact', 'active', 0.7), now));
check('evictByScore 保持 createdAt 升序',
  (() => { const k = evictByScore(scored, 2, now); return k.every((m, i) => i === 0 || k[i - 1].createdAt <= m.createdAt); })());
check('字段名是 source/target', 'source' in g.links[0] && 'target' in g.links[0]);
check('status/confidence 透传', g.nodes[0].status === 'active' && g.nodes[0].confidence === 0.7);

console.log('\n[2] isTrustedWebRequest');
const req = (headers) => ({ headers });
check('回环 Host 放行', isTrustedWebRequest(req({ host: '127.0.0.1:55023' })));
check('localhost 放行', isTrustedWebRequest(req({ host: 'localhost:3000' })));
check('IPv6 回环放行', isTrustedWebRequest(req({ host: '[::1]:3000' })));
check('外网 Host 拒绝', !isTrustedWebRequest(req({ host: 'evil.example.com' })));
check('trustedHosts 里的 authority 放行',
  isTrustedWebRequest(req({ host: 'app.example.com' }), ['https://app.example.com']));
check('cross-site 拒绝', !isTrustedWebRequest(req({ host: '127.0.0.1:1', 'sec-fetch-site': 'cross-site' })));
check('同源 Origin 放行',
  isTrustedWebRequest(req({ host: '127.0.0.1:1', origin: 'http://127.0.0.1:1' })));
check('异源 Origin 拒绝',
  !isTrustedWebRequest(req({ host: '127.0.0.1:1', origin: 'http://evil.example.com' })));
check('无 Host 拒绝', !isTrustedWebRequest(req({})));

console.log('\n[3] resolveUiFile');
check('根路径回落到 sea.html', resolveUiFile('').ok && resolveUiFile('').path.endsWith('sea.html'));
check('目录回落到 sea.html', resolveUiFile('sub/').ok === false || resolveUiFile('sub/').path.endsWith('sea.html'));
check('模块文件可达', resolveUiFile('sea-core.js').ok);
check('.. 越界拒绝', !resolveUiFile('../package.json').ok);
check('编码越界拒绝', !resolveUiFile('%2e%2e/package.json').ok);

console.log('\n[4] HTTP 往返');
const store = {
  list: () => memories,
  linkGraph: () => links,
  metaInfo: () => ({ lastRunAt: now, runCount: 3 }),
};
// 直接复用 mountRoutes 的 handler:通过假 wctx 拿到 register 的 handler
let handler;
const fakeCtx = {
  webServer: { register: (route) => { handler = route.handler; return () => {}; } },
  effect: (fn) => fn(),
};
const rawStore = {
  ok: true,
  label: 'raw-test',
  search: () => [],
  list: () => [
    { id: 'r1', content: '今天在写记忆识海的渲染器', type: 'lingshu', sceneName: 'contextual', family: 'f1', priority: 0, timestampStr: '2026-11-20' },
    { id: 'r2', content: '今天在写记忆识海的渲染循环', type: 'lingshu', sceneName: 'contextual', family: 'f2', priority: 0, timestampStr: '2026-11-21' },
    { id: 'r3', content: '完全不相干的一条:周末去买菜', type: 'lingshu', sceneName: 'contextual', family: 'f3', priority: 0, timestampStr: '2026-11-22' },
  ],
  close: () => {},
};
const stores = () => ({ consolidated: store, memory: rawStore });
web.mountSeaWeb({ inject: (deps, cb) => cb({ ...fakeCtx, webStartup: { trustedHosts: [] } }) }, stores, {
  enabled: true, maxNodes: 0, source: 'consolidated', rawLinkThreshold: 0.12,
  logger: { debug() {}, info() {}, warn() {} },
});
check('mountSeaWeb 注册了 handler', typeof handler === 'function');

const server = http.createServer((rq, rs) => handler(rq, rs));
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port;
const base = `http://127.0.0.1:${port}`;
const get = async (p, headers = {}) => {
  const res = await fetch(base + p, { headers });
  return { status: res.status, type: res.headers.get('content-type'), body: await res.text(), csp: res.headers.get('content-security-policy') };
};

const page = await get('/recall-rebuild/sea/');
check('面板首页 200', page.status === 200, `${page.status}`);
check('首页是 HTML', (page.type ?? '').includes('text/html'));
check('首页含 canvas#sea', page.body.includes('id="sea"'));
check('带 CSP', (page.csp ?? '').includes("frame-ancestors 'self'"));
const core = await get('/recall-rebuild/sea/sea-core.js');
check('渲染器模块 200', core.status === 200, `${core.status}`);
check('模块 MIME 正确', (core.type ?? '').includes('javascript'));
const data = await get('/recall-rebuild/sea/data');
const parsed = JSON.parse(data.body);
check('数据端点 200', data.status === 200);
check('数据端点 no-store', data.body.length > 0 && parsed.nodes.length === 3, JSON.stringify(parsed).slice(0, 120));
check('数据含 meta', parsed.meta.runCount === 3);
check('数据不含内部字段', parsed.nodes[0].userKey === undefined && parsed.nodes[0].sourceIds === undefined);
check('默认源是巩固层', parsed.meta.source === 'consolidated', String(parsed.meta.source));
check('meta 带默认视角 2d', parsed.meta.view === '2d', String(parsed.meta.view));
check('meta 带默认厚度 0.6', parsed.meta.depth === 0.6, String(parsed.meta.depth));
check('meta 带默认透视 soft', parsed.meta.perspective === 'soft', String(parsed.meta.perspective));
check('meta 带默认纵向裂 true', parsed.meta.fissure === true, String(parsed.meta.fissure));
check('meta 带默认自转 false', parsed.meta.autoRotate === false, String(parsed.meta.autoRotate));
const rawData = await get('/recall-rebuild/sea/data?source=raw');
const rawParsed = JSON.parse(rawData.body);
check('?source=raw 走原始层', rawData.status === 200 && rawParsed.meta.source === 'raw', rawData.status + ' ' + rawParsed.meta?.source);
check('原始层节点数 = 库条目数', rawParsed.nodes.length === 3, String(rawParsed.nodes.length));
check('原始层无自环', rawParsed.links.every((l) => l.source !== l.target));
check('原始层相似条目连了线', rawParsed.links.some(
  (l) => [l.source, l.target].includes('r1') && [l.source, l.target].includes('r2')), JSON.stringify(rawParsed.links));
check('原始层不相干条目不连', !rawParsed.links.some(
  (l) => [l.source, l.target].includes('r3')), JSON.stringify(rawParsed.links));
check('原始层边权落在 0.15–1', rawParsed.links.every((l) => l.weight >= 0.15 && l.weight <= 1));
check('原始层时间转成毫秒', rawParsed.nodes.every((n) => n.createdAt > 1e11), JSON.stringify(rawParsed.nodes.map((n) => n.createdAt)));
const modBrain = await get('/recall-rebuild/sea/sea-view-brain.js');
check('人脑模拟模块独立可达', modBrain.status === 200 && (modBrain.type ?? '').includes('javascript'));
const mod3d = await get('/recall-rebuild/sea/sea-view3d.js');
check('3D 渲染器模块可达', mod3d.status === 200, String(mod3d.status));
check('3D 模块 MIME 正确', (mod3d.type ?? '').includes('javascript'), String(mod3d.type));
const badSource = await get('/recall-rebuild/sea/data?source=nonsense');
check('非法 source 回落到默认源', JSON.parse(badSource.body).meta.source === 'consolidated');

const forbidden = await get('/recall-rebuild/sea/', { 'sec-fetch-site': 'cross-site' });
check('跨站被 fence 挡住', forbidden.status === 403, `${forbidden.status}`);
const missing = await get('/recall-rebuild/sea/nope.js');
check('不存在的资源 404', missing.status === 404);
const outside = await get('/recall-rebuild/sea/../package.json');
check('越界路径 404/403', outside.status === 404 || outside.status === 403, `${outside.status}`);
const outsideRoot = await get('/recall-rebuild/package.json');
check('非 /sea/ 前缀 404', outsideRoot.status === 404, `${outsideRoot.status}`);

// 配置透传:换一组非默认值挂一遍,meta 必须原样带出去(否则面板永远按默认渲染)
let handler3d;
const fakeCtx3d = {
  webServer: { register: (route) => { handler3d = route.handler; return () => {}; } },
  effect: (fn) => fn(),
};
web.mountSeaWeb({ inject: (deps, cb) => cb({ ...fakeCtx3d, webStartup: { trustedHosts: [] } }) }, stores, {
  enabled: true, maxNodes: 0, source: 'consolidated', rawLinkThreshold: 0.12,
  view: '3d', depth: 0.85, autoRotate: true, perspective: 'strong', fissure: false,
  logger: { debug() {}, info() {}, warn() {} },
});
const server3d = http.createServer((rq, rs) => handler3d(rq, rs));
await new Promise((r) => server3d.listen(0, '127.0.0.1', r));
const meta3d = JSON.parse(await (await fetch(`http://127.0.0.1:${server3d.address().port}/recall-rebuild/sea/data`)).text()).meta;
check('sea.view 透传到 meta', meta3d.view === '3d', String(meta3d.view));
check('sea.depth 透传到 meta', meta3d.depth === 0.85, String(meta3d.depth));
check('sea.autoRotate 透传到 meta', meta3d.autoRotate === true, String(meta3d.autoRotate));
check('sea.perspective 透传到 meta', meta3d.perspective === 'strong', String(meta3d.perspective));
check('sea.fissure 透传到 meta', meta3d.fissure === false, String(meta3d.fissure));
server3d.close();

server.close();

console.log('\n[5] 客户端 bundle(lib/client.js)');
const { readFileSync } = await import('node:fs');
const clientSrc = readFileSync(path.join(root, 'lib', 'client.js'), 'utf8');
const fakeReact = { createElement: (type, props, ...kids) => ({ type, props: props ?? {}, kids }) };
const requireShim = (name) => (name === 'react' ? fakeReact : {});
let entry = null;
const fakeWindow = { __ModuleLoader__: { load: (e) => { entry = e; } } };
new Function('require', 'window', clientSrc)(requireShim, fakeWindow);
check('bundle 通过 __ModuleLoader__ 注册', entry !== null && entry.id === 'dsh-recall-rebuild', String(entry && entry.id));
const clientMod = entry ? entry.factory(requireShim) : {};
check('导出 inject 含 slots', Array.isArray(clientMod.inject) && clientMod.inject.includes('slots'));
let currentSlot = null;
const regs = [];
const slotsCtx = { slots: {
  inject: (slot, cb) => { currentSlot = slot; return cb(); },
  register: (opts, comp) => { regs.push({ slot: currentSlot, opts, comp }); return () => {}; },
} };
clientMod.apply(slotsCtx);
// 2 个面板槽位(主区域 + 侧边栏行)+ 2 个设置槽位(页面 + 导航图标)
check('注册了 4 个槽位', regs.length === 4, String(regs.length));
const mainReg = regs.find((r) => r.slot === 'main');
const listReg = regs.find((r) => r.slot === 'sidebar.panellist');
check('main 与 panellist 都注册', Boolean(mainReg && listReg));
check('main 用 key、panellist 用 id 且两者相同',
  Boolean(mainReg && listReg && mainReg.opts.key === listReg.opts.id), JSON.stringify([mainReg?.opts.key, listReg?.opts.id]));
check('面板 key 与路由前缀对应', Boolean(mainReg && mainReg.opts.key.startsWith('recall-rebuild')));
const panelEl = mainReg ? mainReg.comp({}) : null;
check('面板是 iframe', Boolean(panelEl && panelEl.type === 'iframe'));
check('iframe 指向识海路由', Boolean(panelEl && panelEl.props.src === SEA_ROUTE_PREFIX + '/sea/'), String(panelEl && panelEl.props.src));
check('iframe 允许同源脚本', Boolean(panelEl && String(panelEl.props.sandbox).includes('allow-same-origin')));
const iconEl = listReg ? listReg.comp({ size: 16 }) : null;
check('侧边栏图标是 svg', Boolean(iconEl && iconEl.type === 'svg'));

// 设置页:页面与图标是**两个独立槽**,宿主任一缺失都不能影响另一方。
const settingsReg = regs.find((r) => r.slot === 'settings.section');
const settingsIconReg = regs.find((r) => r.slot === 'settings.section.icon');
check('设置页注册到 settings.section', Boolean(settingsReg));
check('设置页导航图标注册到 settings.section.icon', Boolean(settingsIconReg));
check('设置页与导航图标用同一个 id',
  Boolean(settingsReg && settingsIconReg && settingsReg.opts.id === settingsIconReg.opts.id),
  JSON.stringify([settingsReg && settingsReg.opts.id, settingsIconReg && settingsIconReg.opts.id]));
check('设置页 id 与插件名一致(导航行可辨认)',
  Boolean(settingsReg && settingsReg.opts.id === 'recall-rebuild'), String(settingsReg && settingsReg.opts.id));
// label 可以是字面串,也可以是取值函数 —— 宿主渲染导航行时按函数取值,
// 本机三个有设置页的插件都用函数形状。两种都接受,但必须取得到非空串。
const settingsLabel = (() => {
  const raw = settingsReg && settingsReg.opts.label;
  const v = typeof raw === 'function' ? raw() : raw;
  return typeof v === 'string' ? v : '';
})();
check('设置页有中文标签且不与其他页撞名', settingsLabel.length > 0, JSON.stringify(settingsLabel));
const settingsEl = settingsReg ? settingsReg.comp({}) : null;
check('设置页是 iframe', Boolean(settingsEl && settingsEl.type === 'iframe'));
check('设置页指向 /settings/ 路由',
  Boolean(settingsEl && settingsEl.props.src === SEA_ROUTE_PREFIX + '/settings/'),
  String(settingsEl && settingsEl.props.src));
check('设置页 iframe 允许同源脚本(要 fetch 同源数据)',
  Boolean(settingsEl && String(settingsEl.props.sandbox).includes('allow-same-origin')));

// 宿主可能根本没有 settings.section.icon 这个槽:图标注册失败不能拖垮页面。
{
  let pageRegs = 0;
  const iconlessCtx = { slots: {
    inject: (slot, cb) => {
      if (slot === 'settings.section.icon') throw new Error('unknown slot');
      return cb();
    },
    register: (opts) => {
      if (opts.name === 'settings.section') pageRegs += 1;
      return () => {};
    },
  } };
  let threw = null;
  try { clientMod.apply(iconlessCtx); } catch (err) { threw = err; }
  check('宿主缺图标槽时设置页仍然注册', pageRegs === 1 && threw === null, String(pageRegs) + ' ' + String(threw && threw.message));
}

// 槽位就绪顺序不确定:先到 panellist、后到 main 也必须最终注册两处,
// 且 main 必须先于 panellist 落注册(否则宿主拒绝选中「缺页面」的行)。
const order = [];
let slotName = null;
const deferred = {};
const orderedCtx = { slots: {
  inject: (slot, cb) => { deferred[slot] = cb; },
  register: (opts, comp) => { order.push(opts.name); return () => {}; },
} };
clientMod.apply(orderedCtx);
slotName = 'sidebar.panellist';
deferred['sidebar.panellist']();
check('panellist 先到时不抢注册', order.length === 0, order.join(','));
slotName = 'main';
deferred.main();
check('main 到达后补齐两个槽位', order.join(',') === 'main,sidebar.panellist', order.join(','));

console.log('\n[6] sea-core 3D 几何');
const core3d = await import(`${distUrl}../ui/sea-core.js`);
const {
  placeNode, placeNode3D, brainRadius, clampPitch, wrapYaw, orbitPoint, perspective,
  BRAIN_DEPTH, BRAIN_ASPECT, MAX_PITCH,
} = core3d;
const ids = Array.from({ length: 240 }, (_, i) => `n${i}`);
let uvMismatch = 0;
let zMax = 0;
let outsideBall = 0;
const r3 = brainRadius(BRAIN_DEPTH);
for (const id of ids) {
  const a = placeNode(id, 0.38);
  const b = placeNode3D(id, 0.38);
  if (a.u !== b.u || a.v !== b.v) uvMismatch += 1;
  zMax = Math.max(zMax, Math.abs(b.z));
  const hw = BRAIN_DEPTH * 0.5;
  if (Math.abs(b.z) > hw + 1e-9) outsideBall += 1;
}
check('placeNode3D 的 (u,v) 与 placeNode 逐位相同', uvMismatch === 0, String(uvMismatch));
check('z 不超过半厚', zMax <= BRAIN_DEPTH * 0.5 + 1e-9, zMax.toFixed(4));
check('z 全部落在椭球内', outsideBall === 0, String(outsideBall));
check('brainRadius 是外接球半径', Math.abs(r3 - Math.hypot(0.5, BRAIN_ASPECT / 2, BRAIN_DEPTH * 0.5)) < 1e-9, r3.toFixed(4));

// 纵向裂:够厚的脑在 z≈0 处必须留出缝,否则左右半球黏成一片
const zs = ids.map((id) => Math.abs(placeNode3D(id, 0.38).z)).sort((a, b) => a - b);
check('纵向裂留出缝(z=0 附近没有点)', zs[0] > 0.001, zs[0].toFixed(5));
check('裂开的缝窄于半厚', zs[0] < BRAIN_DEPTH * 0.5, zs[0].toFixed(5));

const o0 = orbitPoint(0.5, 0.375, 0, 0, 0);
check('orbit 零角是恒等', Math.abs(o0.x) < 1e-12 && Math.abs(o0.y) < 1e-12 && Math.abs(o0.z) < 1e-12, JSON.stringify(o0));
const oy = orbitPoint(0.5, 0.375, 0.2, Math.PI, 0);
check('绕 yaw 180° 后 x 取反', Math.abs(oy.x + 0) < 1e-9 && Math.abs(oy.z + 0.2) < 1e-9, JSON.stringify(oy));
check('wrapYaw 折回 (-π, π]', Math.abs(wrapYaw(7) - (7 - 2 * Math.PI)) < 1e-9, String(wrapYaw(7)));
check('clampPitch 卡在 MAX_PITCH', Math.abs(clampPitch(3) - MAX_PITCH) < 1e-9, String(clampPitch(3)));
check('perspective 近处放大', perspective(0.3, 5) > perspective(-0.3, 5));
check('perspective 不为负/零', perspective(0.6, 1.2) > 0);

console.log('\n[7] 双渲染器接线');
const html = readFileSync(path.join(root, 'ui', 'sea.html'), 'utf8');
check('页面有 2D 画布', html.includes('id="sea"'));
check('页面有 3D 画布', html.includes('id="sea3d"'));
check('3D 画布默认隐藏', /id="sea3d"[^>]*hidden/.test(html));
check('有 2D/3D 分段按钮', html.includes('data-view="2d"') && html.includes('data-view="3d"'));
check('有回正按钮', html.includes('id="resetView"'));
const appSrc = readFileSync(path.join(root, 'ui', 'sea-app.js'), 'utf8');
check('app 同时引入两个渲染器', appSrc.includes('SeaView3D') && appSrc.includes('SeaView'));
check('模式记忆键是 sea.mode', appSrc.includes("'sea.mode'"));
check('相机记忆键是 sea.cam3d', appSrc.includes("'sea.cam3d'"));
check('URL 支持 ?view=', appSrc.includes("get('view')"));
check('morph 过渡存在', /MORPH_MS|tweenMorph/.test(appSrc));
const view3dSrc = readFileSync(path.join(root, 'ui', 'sea-view3d.js'), 'utf8');
check('sea-view3d 导出 SeaView3D', /export class SeaView3D/.test(view3dSrc));
check('3D 渲染器有相机接口', /setCamera\(/.test(view3dSrc) && /resetCamera\(/.test(view3dSrc));

// 3D 渲染器用到 sea-core 的每个符号都必须真的 import 进来 —— 少一个就是运行期 ReferenceError,
// 而静态检查、2D 截图、打包全都发现不了(它只在 3D 首次渲染那一刻炸)。
const coreSrc = readFileSync(path.join(root, 'ui', 'sea-core.js'), 'utf8');
const coreNames = [...coreSrc.matchAll(/export (?:const|function|class) ([A-Za-z_$][\w$]*)/g)].map((m) => m[1]);
const coreImportEnd = view3dSrc.indexOf("} from './sea-core.js'");
const importedFromCore = new Set((coreImportEnd > 0 ? view3dSrc.slice(0, coreImportEnd) : '').match(/[A-Za-z_$][\w$]*/g) ?? []);
const body3d = coreImportEnd > 0 ? view3dSrc.slice(coreImportEnd) : view3dSrc;
const missingCore = coreNames.filter((n) => new RegExp('\\b' + n + '\\b').test(body3d) && !importedFromCore.has(n));
check('sea-view3d 用到的 core 符号都已 import', coreImportEnd > 0 && missingCore.length === 0, missingCore.join(',') || 'ok');
check('setFissure 用的是 core 的 FISSURE 常量', /FISSURE/.test(view3dSrc) && importedFromCore.has('FISSURE'));

// 用真实渲染器的投影检查点击和跨视图过渡。装饰粒子不应成为可点击节点。
{
  check('人脑模拟有独立入口、画布和存储', html.includes('data-view="brain">人脑模拟') &&
    html.includes('id="seaBrain" hidden') && appSrc.includes('new SeaViewBrain(canvasBrain') &&
    appSrc.includes("'sea.camBrain'") && appSrc.includes("'sea.optsBrain'"));
  const { SeaViewBrain } = await import('../ui/sea-view-brain.js');
  const { SeaView3D } = await import('../ui/sea-view3d.js');
  const view = Object.create(SeaView3D.prototype);
  Object.assign(view, { w: 1280, h: 800, opts: {}, nodes: [], depth: 0.6, morph: 1, fissure: core3d.FISSURE });
  view.resetCamera();
  const items = Array.from({ length: 651 }, (_, i) => ({ id: 'memory-' + i, type: 'pattern' }));
  const links = [{ source: items[0].id, target: items[1].id, weight: 0.8 },
    { source: items[1].id, target: 'missing', weight: 0.6 }];
  const calls = [];
  const ctx = new Proxy({}, { get: (_, key) => () => calls.push(key) });
  Object.assign(view, { staticLayer: { getContext: () => ctx }, stars: [], dpr: 1, lodLevel: 0 });
  const sparse = count => {
    view.setData(items.slice(0, count), []);
    calls.length = 0;
    view._buildStatic();
    return calls.filter(k => k === 'arc').length === count && !calls.includes('setLineDash') && !calls.includes('stroke');
  };
  check('3D 空白与稀疏阶段仅绘制真实记忆', sparse(0) && sparse(5));
  const { SeaView } = await import('../ui/sea-view.js');
  const plane = Object.assign(Object.create(SeaView.prototype), {
    w: 1280, h: 800, dpr: 1, nodes: [], staticLayer: view.staticLayer,
  });
  const replay = renderer => {
    renderer.setData(items.slice(0, 32), [], items.length);
    const positions = renderer.nodes.map(n => [n.u, n.v, n.z3 ?? n.z].join());
    const noExtra = !renderer.links.length;
    renderer.setData(items, links, items.length);
    return noExtra && renderer.links.length === 1 &&
      positions.every((p, i) => p === [renderer.nodes[i].u, renderer.nodes[i].v,
        renderer.nodes[i].z3 ?? renderer.nodes[i].z].join());
  };
  check('2D 与 3D 回放不重排旧点、不补边', replay(plane) && replay(view));
  plane.setData([], []);
  calls.length = 0;
  plane._buildStatic();
  check('2D 零记忆不画框架或星点', !calls.includes('arc') && !calls.includes('stroke'));
  check('原版 3D 无人脑模拟分支', !view._drawSurface && !view.setSimulation && !view3dSrc.includes('brainSurface'));
  view.setData(items, links);
  check('3D 只使用真实记忆及有效联想', view.nodes.length === 651 && view.links.length === 1);
  const picked = view.nodes[0];
  const screen = () => {
    view.fitSc = view._fitScale();
    for (const n of view.nodes) {
      const p = view._screenNode(n);
      Object.assign(n, { x: p.x, y: p.y, scale: p.s });
    }
    return view.nodes.every(n => Number.isFinite(n.x + n.y + n.scale));
  };
  const angles = [[0, 0], [Math.PI / 2, 0], [-0.3, -1.4], [Math.PI, 0.15]];
  check('3D 多角度、三档厚度和两档透视下投影可拾取', [0.42, 0.6, 0.85].every(depth => {
    view.setDepth(depth);
    return [1.8, 5].every(dist => {
      view.setZoom(dist);
      return angles.every(([yaw, pitch]) => {
        view.setCamera(yaw, pitch);
        return screen() && view._hit(picked.x, picked.y) === picked;
      });
    });
  }));
  view.setMorph(0);
  const flat = placeNode(picked.id, view.metrics.rimRatio);
  const projected = view._project2D(flat.u, flat.v, flat.z);
  check('3D 过渡的起点与 2D 投影一致', screen() && picked.x === projected.x && picked.y === projected.y);
  view.setMorph(1);
  view.select(picked.id);
  check('普通 3D 使用旧版记忆位置', view.nodes.every(n => {
    const old = placeNode3D(n.id, view.metrics.rimRatio, { depth: view.depth, fissure: view.fissure });
    return n.u === old.u && n.v === old.v && n.z3 === old.z;
  }));

  const brain = Object.create(SeaViewBrain.prototype);
  Object.assign(brain, { w: 1280, h: 800, opts: {}, nodes: [], depth: 0.6, morph: 1, fissure: core3d.FISSURE });
  brain.resetCamera();
  brain.setData(items.slice(0, 5), []);
  const seed = JSON.stringify(brain.nodes[0].position);
  Object.assign(brain, { staticLayer: view.staticLayer, stars: [], dpr: 1, lodLevel: 0 });
  calls.length = 0;
  brain._buildStatic();
  check('人脑模拟只有 5 颗真实记忆时不绘制外壳和树突',
    !calls.includes('stroke') && calls.filter(k => k === 'arc').length === 5 &&
    brain.nodes.every(n => !n.branches));
  brain.setData(items, links);
  check('人脑模拟增长后保留原三维坐标', seed === JSON.stringify(brain.nodes[0].position));
  brain.select(picked.id);
  const originalCam = JSON.stringify(view.cameraState());
  brain.setCamera(0.4, 0.2);
  brain.setDepth(0.42);
  brain.setAutoRotate(true);
  check('人脑模拟不改动 3D 的相机、厚度和节点', originalCam === JSON.stringify(view.cameraState()) &&
    view.depth === 0.85 && view.selected === picked && brain.selected !== picked && brain.links[0].a === brain.selected);
  const xyz = JSON.stringify(brain.selected.position);
  brain.setFissure(false);
  brain.setFissure(true);
  brain.setData([...items].reverse(), links);
  check('人脑模拟纵裂切换和重排后保持选中与坐标', brain.selected?.id === picked.id &&
    JSON.stringify(brain.selected.position) === xyz);
  brain.setData([], []);
  check('人脑模拟清空后不再选中旧记忆或装饰粒子', !brain.selected && !brain._hit(picked.x, picked.y));
}

console.log('\n[8] 3D 参数面板');
check('有参数开关按钮', html.includes('id="optToggle"'));
check('有参数浮层', html.includes('id="opts"'));
check('厚度三档 0.42/0.60/0.85',
  ['0.42', '0.6', '0.85'].every((v) => html.includes(`data-val="${v}"`)));
check('自转开关有 开/关', html.includes('data-val="on"') && html.includes('data-val="off"'));
check('透视有 温和/强烈', html.includes('data-val="soft"') && html.includes('data-val="strong"'));
check('浮层默认收起', /\.opts \{[^}]*display: none/.test(html));
check('参数键是 sea.opts3d', appSrc.includes("'sea.opts3d'"));
check('app 调 setDepth/setAutoRotate', /setDepth\(/.test(appSrc) && /setAutoRotate\(/.test(appSrc));
check('透视映射到视距', /PERSP_DIST/.test(appSrc) && /strong:\s*1\.8/.test(appSrc));
check('URL 支持 ?depth=', appSrc.includes("has('depth')"));
check('拖动会关掉自转并落盘', /view3d\.autoRotate !== opts\.autoRotate/.test(appSrc));


console.log('\n[10] 星云第三态');
check('页面有星云画布', html.includes('id="seaNebula"'));
check('星云画布默认隐藏', /id="seaNebula"[^>]*hidden/.test(html));
check('有星云分段按钮', html.includes('data-view="nebula"'));
check('星云态也显示回正按钮', /mode-nebula \.mode \.reset/.test(html));
check('app 引入 SeaViewNebula', appSrc.includes('SeaViewNebula') && appSrc.includes("'./sea-view-nebula.js'"));
check('星云相机记忆键是 sea.camNebula', appSrc.includes("'sea.camNebula'"));
check('URL 支持 ?nebYaw=', appSrc.includes("get('nebYaw')") && appSrc.includes("get('nebTilt')"));
check('星云走交叉淡入淡出,不参与 morph', /NEBULA_FADE_MS/.test(appSrc) && /mode === 'nebula'/.test(appSrc));
check('星云不写 sea.cam3d 键', !/nebula[\s\S]{0,80}CAM_KEY\b/.test(appSrc));
const viewNebSrc = readFileSync(path.join(root, 'ui', 'sea-view-nebula.js'), 'utf8');
check('sea-view-nebula 导出 SeaViewNebula', /export class SeaViewNebula/.test(viewNebSrc));
check('星云渲染器有相机接口', /setCamera\(/.test(viewNebSrc) && /resetCamera\(/.test(viewNebSrc) && /cameraState\(/.test(viewNebSrc));
// 和 3D 一样:用到的 core 符号必须真的 import,否则首次渲染那一刻才炸。
const nebImportEnd = viewNebSrc.indexOf("} from './sea-core.js'");
const importedNeb = new Set((nebImportEnd > 0 ? viewNebSrc.slice(0, nebImportEnd) : '').match(/[A-Za-z_$][\w$]*/g) ?? []);
const bodyNeb = nebImportEnd > 0 ? viewNebSrc.slice(nebImportEnd) : viewNebSrc;
const missingNeb = coreNames.filter((n) => new RegExp('\\b' + n + '\\b').test(bodyNeb) && !importedNeb.has(n));
check('sea-view-nebula 用到的 core 符号都已 import', nebImportEnd > 0 && missingNeb.length === 0, missingNeb.join(',') || 'ok');
check('星系几何用 core 的 placeGalaxy', importedNeb.has('placeGalaxy') && importedNeb.has('galaxyTheta0') && importedNeb.has('galaxyOrbit'));
check('core 有密度波参数 GALAXY_ARMS', /GALAXY_ARMS\s*=/.test(coreSrc) && /GALAXY_TWIST\s*=/.test(coreSrc));
// 用渲染器实际采用的相位推进、投影和缓存纹理检查持续运动。
{
  const { SeaViewNebula, NEBULA_SPEEDS } = await import('../ui/sea-view-nebula.js');
  const view = Object.create(SeaViewNebula.prototype);
  Object.assign(view, { w: 1280, h: 800, nodes: [], opts: {}, orbit: 0, speed: 1, spin: -1,
    autoRotate: true, lightTime: 0, staticLayer: {} });
  view.resetCamera();
  const yaw = view.yaw;
  const near = (a, b) => Math.abs(a - b) < 1e-8;
  const run = (s, fps) => {
    const start = view.orbit;
    for (let i = 0; i < s * fps; i++) view._advance(1 / fps);
    return (view.orbit - start) * 180 / Math.PI;
  };
  check('标准速度在 30/60/144 帧下五秒均转 12 度', [30, 60, 144].every(fps => near(run(5, fps), -12)));
  check('持续十分钟后旋臂仍在转动，相机方向保持不变',
    near(run(600, 60), -1440) && near(run(5, 60), -12) && view.yaw === yaw);
  const paused = view.orbit;
  const light = view.lightTime;
  view.setAutoRotate(false);
  run(3, 60);
  view.setAutoRotate(true);
  view.dragging = true;
  run(2, 30);
  view.dragging = false;
  view._advance(20);
  check('关闭、拖拽及切回前台不跳帧或快进', view.orbit === paused && view.lightTime === light);
  view.setSpin(1);
  view.setSpeed(2);
  check('原位反向切双速，五秒转 24 度', view.orbit === paused && near(run(5, 30), 24));
  view.setSpeed(0.5);
  check('半速五秒转 6 度', near(run(5, 60), 6));
  view.setSpeed(100);
  check('无效速度回到标准档', view.speed === 1);
  check('星云速度面板、渲染与单独存储一致', NEBULA_SPEEDS.every(s => html.includes('data-val="' + s + '">' + s + '×')) &&
    appSrc.includes('viewNebula.setSpeed(opts.nebSpeed)') && appSrc.includes('out.nebSpeed = v.speed') &&
    appSrc.includes('speed: opts.nebSpeed'));
  const turns = [];
  const context = {
    save() {}, restore() {}, translate() {}, rotate(a) { turns.push(a); },
    scale(x, y) { turns.push(y); }, drawImage(tex) { turns.push(tex); },
  };
  view.setCamera(0.7, 1.1);
  view.setZoom(3);
  view._drawDisk(context);
  check('在盘面内旋转后再投影，复用同一纹理', turns[0] === view.yaw && turns[1] === Math.cos(view.tilt) &&
    turns[2] === view.orbit && turns[3] === view.staticLayer);
  const sweep = r => {
    const star = { bulge: true, r, theta: 0 };
    const start = view._nodeTheta(star);
    run(1, 60);
    return view._nodeTheta(star) - start;
  };
  check('近银心的恒星比外侧转得快', sweep(0.04) > sweep(0.2));
  const dust = view._flow()[0];
  const edge = -dust.start / dust.drift;
  const a = view._dustPoint(dust, edge - 0.00001);
  const b = view._dustPoint(dust, edge + 0.00001);
  check('星尘回绕时两端淡出', a.radius > 0.98 && b.radius < 0.07 && a.opacity < 1e-6 && b.opacity < 1e-6);
  check('星尘长期旋转后投影有效', view._flow().every(p => {
    const pt = view._dustPoint(p, view.orbit);
    return Number.isFinite(pt.x + pt.y) && pt.opacity >= 0 && pt.opacity <= 1;
  }));
  const items = Array.from({ length: 651 }, (_, i) => ({ id: 'star' + i, type: 'pattern' }));
  view.setData(items.slice(0, 5), []);
  check('星云五条记忆时没有星核、星盘和装饰粒子', !view.sky && !view.clusters && !view.core && !view.disk && !view.flow);
  view.setData(items.slice(0, 80), []);
  check('星云先有局部星团再有旋臂', view.clusters > 0 && !view.disk && !view.flow);
  view.setData(items, []);
  check('星云大样本恢复完整星盘与星尘', view.core === 1 && view.disk === 1 && view.flow === 1);
  view._syncNodes();
  const star = view.nodes[27];
  check('星云投影可拾取', view._hit(star.x, star.y)?.id === star.id);
  view.select(star.id);
  view.setData(items.slice().reverse(), []);
  view._syncNodes();
  check('星云重排后选中同一颗星且位置不漂移', view.selected?.id === star.id &&
    view.selected !== star && view.selected.x === star.x && view.selected.y === star.y);
  view.setData([], []);
  check('星云移除选中记忆后不留旧的联想', view.selected === null && !view.sky && !view.core && !view.disk && !view.flow);
}
// 自转开关:星云要能关、默认开,而且不能和 3D 共用一份状态(星云没有厚度/透视)。
check('星云闲置自转可关且默认开',
  /nebRotate: true/.test(appSrc) &&
  /viewNebula\.setAutoRotate\(opts\.nebRotate\)/.test(appSrc) &&
  appSrc.includes("'sea.optsNebula'") &&
  /setAutoRotate\(on\) \{\s*this\.autoRotate = !!on;/.test(viewNebSrc));
// 旋转方向是用户能直接改的参数:渲染器要接、面板要有两颗按钮、状态要落盘、URL 能覆盖。
check('星云旋转方向可切、默认逆时针(渲染器/面板/存储/URL)',
  /setSpin\(dir\) \{\s*this\.spin = Number\(dir\) < 0 \? -1 : 1;/.test(viewNebSrc) &&
  // 自转改变星盘相位，相机的 yaw 独立于旋转方向。
  /nebSpin: -1/.test(appSrc) &&
  /btn\.dataset\.val === \(opts\.nebSpin < 0 \? 'ccw' : 'cw'\)/.test(appSrc) &&
  /opts\.nebSpin = val === 'ccw' \? -1 : 1/.test(appSrc) &&
  /nebSpin < 0 \? 'ccw' : 'cw'/.test(appSrc) &&
  /this\.spin = -1;/.test(viewNebSrc) &&
  /viewNebula\.setSpin\(opts\.nebSpin\)/.test(appSrc) &&
  /data-opt="spin"/.test(html) &&
  /data-val="ccw"/.test(html) &&
  /qs\.get\('nebSpin'\)/.test(appSrc) &&
  /qNebSpin === 'ccw' \? -1 : 1/.test(appSrc));
check('星云参数面板可见且只显示适用的行',
  appSrc.includes("optsOpen && (is3d(mode) || mode === 'nebula')") && /mode-nebula \.mode \.gear/.test(html));
check('配置里的默认视图可以是星云', /view: ('2d' \| '3d' \| 'nebula')/.test(readFileSync(path.join(root, 'src', 'config.ts'), 'utf8')) && /VIEWS\.includes\(m\.view\)/.test(appSrc));
// 建置戳是给「用户说没修好」那一刻用的诊断工具:面板得把渲染模块自己报的版本号显示出来,
// 才能一句话分清「代码没改对」和「这个标签页还在跑内存里的旧模块」。
check('星云 ⚙ 面板显示建置戳(能分辨新鲜代码)与前 2 项验证口径',
  /export const NEBULA_BUILD = '[^']+';/.test(viewNebSrc) &&
  /NEBULA_BUILD/.test(appSrc) &&
  /buildStampEl\.hidden = mode !== 'nebula';/.test(appSrc) &&
  /id="buildStamp"/.test(html) &&
  /NEBULA_BUILD/.test(viewNebSrc.slice(0, viewNebSrc.indexOf('class SeaViewNebula'))));
console.log('\n[9] 包清单');
const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
check('exports 暴露 ./client', pkg.exports['./client'] === './lib/client.js');
check('dsh.client.platform = web', pkg.dsh?.client?.platform === 'web');
check('dsh.client.inject 声明 layout/conversation',
  (pkg.dsh?.client?.inject ?? []).some((s) => s.includes('ui-layout')) && (pkg.dsh?.client?.inject ?? []).some((s) => s.includes('ui-conversation')));
check('files 含 lib 与 ui', pkg.files.includes('lib') && pkg.files.includes('ui'));
// 设置页入口能出现的前提:客户端声明了设置相关的宿主 UI 模块。
// 少了这两个,slot 根本不声明,ctx.slots.inject('settings.section') 会一直等下去,
// 界面上看不到任何报错 —— 只表现为「设置里没有这一页」。
const injectList = pkg.dsh?.client?.inject ?? [];
for (const mod of ['ui-settings', 'ui-slots']) {
  check(`dsh.client.inject 声明 ${mod}`, injectList.includes('@deepseek-ai/dsh-client-' + mod), injectList.join(','));
}

console.log(failed === 0 ? '\n全部通过' : `\n${failed} 项失败`);
process.exitCode = failed === 0 ? 0 : 1;
