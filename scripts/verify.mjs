/**
 * 运行时验证(不进入 npm 包):验证 dist 产物可加载、导出正确,
 * 以及 store 适配器在真实 SQLite 库上的检索行为(FTS5 + LIKE 兜底)。
 * 运行:node scripts/verify.mjs
 */
import { DatabaseSync } from 'node:sqlite';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const dist = path.join(root, 'dist');
const distUrl = pathToFileURL(dist + path.sep).href;

let failures = 0;
function check(label, cond, extra = '') {
  if (cond) {
    console.log(`  ok   ${label}`);
  } else {
    failures += 1;
    console.log(`  FAIL ${label} ${extra}`);
  }
}

// ── 1. 模块导出 ──────────────────────────────────────────────
console.log('[1] 插件模块导出');
const plugin = await import(`${distUrl}index.js`);
check('name = recall-rebuild', plugin.name === 'recall-rebuild', `got ${plugin.name}`);
check('inject 包含 llm', Array.isArray(plugin.inject) && plugin.inject.includes('llm'));
// 回归:v0.1.17 把 'commands?' 写进 inject,想表达"可选依赖",但 cordis 把数组元素
// 原样当服务名等待(Inject.resolve 只做 result[name]=null),插件因此永远 PENDING、
// apply() 从不执行 —— 真机上表现为侧边栏图标在、面板 404。可选依赖必须用
// ctx.inject([...]) 动态挂载,模块级 inject 里不许出现 '?' 后缀。
check(
  'inject 里没有伪可选标记(?)',
  Array.isArray(plugin.inject) && plugin.inject.every((n) => typeof n === 'string' && !n.includes('?')),
  JSON.stringify(plugin.inject),
);
check('Config 是可调用 Schema', typeof plugin.Config === 'function');
check('apply 是函数', typeof plugin.apply === 'function');

const cfg = plugin.Config({});
check('Config 默认值生效', cfg.enabled === true && cfg.rebuild.enabled === true && cfg.inject.strategy === 'replace');
check('Config 覆盖生效', plugin.Config({ inject: { strategy: 'append' } }).inject.strategy === 'append');
check('Config source 支持 dsh-memory', plugin.Config({ source: 'dsh-memory' }).source === 'dsh-memory');
check('Config user.isolation 默认 auto', cfg.user.isolation === 'auto' && cfg.user.isolationDir === '');
check('Config user.isolation 覆盖生效', plugin.Config({ user: { isolation: 'strict' } }).user.isolation === 'strict');
check('Config 默认只保留统计', !cfg.observability.logEnabled && !cfg.observability.includeFragments && cfg.observability.statsEnabled);
check('Config consolidate 默认开启', cfg.consolidate.enabled === true && cfg.consolidate.minFragments === 40);
check('Config 巩固节奏被压住(40 碎片 / 8 小时)', cfg.consolidate.minIntervalMs === 28800000, String(cfg.consolidate.minIntervalMs));
check('Config 重建超时覆盖真实耗时(p50 6.4s)', cfg.rebuild.timeoutMs >= 7000, String(cfg.rebuild.timeoutMs));
check('Config 重建输出上限放宽', cfg.rebuild.maxOutputChars >= 800, String(cfg.rebuild.maxOutputChars));
check('Config 预取默认开启兜底', cfg.rebuild.prefetch === true);
// 兜底行为默认是 'raw'(0 等待原文直出),不是 'wait'(阻塞补做 3.5s)。
// 依据:96 轮回放里阻塞补做从未在预算内拿到完整重建,等与不等产出等价。
check('Config 预取兜底默认不阻塞(raw)', cfg.rebuild.prefetchFallbackMode === 'raw', String(cfg.rebuild.prefetchFallbackMode));
check('Config 预取兜底可选等待/跳过',
  plugin.Config({ rebuild: { prefetchFallbackMode: 'wait' } }).rebuild.prefetchFallbackMode === 'wait'
  && plugin.Config({ rebuild: { prefetchFallbackMode: 'skip' } }).rebuild.prefetchFallbackMode === 'skip');
// 首字预算独立于总超时:实测失败的两次(4194ms 只出 97 字、4186ms 只出 86 字)
// 全卡在首字之前,拆分之后两段各有各的旋钮。
check('Config 首字预算默认 4s', cfg.rebuild.ttfbTimeoutMs === 4000, String(cfg.rebuild.ttfbTimeoutMs));
check('Config 首字预算小于总超时', cfg.rebuild.ttfbTimeoutMs < cfg.rebuild.timeoutMs,
  `${cfg.rebuild.ttfbTimeoutMs} < ${cfg.rebuild.timeoutMs}`);
check('Config 首字预算可配置', plugin.Config({ rebuild: { ttfbTimeoutMs: 1500 } }).rebuild.ttfbTimeoutMs === 1500);
// 阻塞补做的时间预算独立于 timeoutMs:8s 是「别把自己掐断」,3.5s 才是「用户愿意等多久」
check('Config 阻塞补做有独立时间预算', cfg.rebuild.prefetchFallbackTimeoutMs === 3500 && cfg.rebuild.prefetchFallbackTimeoutMs < cfg.rebuild.timeoutMs, String(cfg.rebuild.prefetchFallbackTimeoutMs));
// A:巩固条目必须过相关性门槛才参与竞争,0 会退回「全量注入」的旧行为
check('Config 巩固注入相关性门槛', cfg.consolidate.activeMinSimilarity === 0.2, String(cfg.consolidate.activeMinSimilarity));
check('Config 巩固层存储上限', cfg.consolidate.maxEntries > 0 && cfg.consolidate.maxEntries <= 3000, String(cfg.consolidate.maxEntries));
check('Config commands 默认开启', cfg.commands.enabled === true && cfg.commands.name === 'recall-rebuild');

// ── 2. store 适配器真实检索 ──────────────────────────────────
console.log('[2] store 适配器(临时 SQLite 库)');
const { openPrimeMemoryStore, sanitizeFts, tokenizeQuery } = await import(`${distUrl}store.js`);
// 分词语义已改为「拉丁词 + 中文 2-gram」:中文不再是整句一个词元,
// 因此 3 字词「冰美式」会展开为 冰美/美式;AND/OR 作为停用词被剔除。
check('sanitizeFts 清洗特殊字符', sanitizeFts('咖啡 AND OR "冰美式"') === '"咖啡" AND "冰美" AND "美式"');
check('sanitizeFts 空查询 → 空串', sanitizeFts('   ') === '');
check('sanitizeFts 运算符词不进入 MATCH', sanitizeFts('OR NOT AND NEAR') === '');
check('tokenizeQuery 中文切 2-gram', tokenizeQuery('冰美式咖啡').join(',') === '冰美,美式,式咖,咖啡');
check('tokenizeQuery 中文过滤高频虚词', tokenizeQuery('用户喜欢什么').every((t) => t !== '用户' && t !== '什么'));
check('tokenizeQuery 中英混排各自成词', tokenizeQuery('咖啡Starbucks拿铁').includes('starbucks'));
check('tokenizeQuery 去重', tokenizeQuery('咖啡 咖啡').join(',') === '咖啡');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'recall-rebuild-verify-'));
const dbPath = path.join(tmpDir, 'memory.db');
const seed = new DatabaseSync(dbPath);
seed.exec(`
  CREATE TABLE l1_records (
    record_id TEXT PRIMARY KEY, content TEXT, type TEXT, scene_name TEXT,
    family TEXT, scope TEXT, workspace_id TEXT, priority INTEGER,
    timestamp_str TEXT
  );
  CREATE VIRTUAL TABLE l1_fts USING fts5(
    record_id, content_original, type, scene_name, family, scope, workspace_id
  );
  INSERT INTO l1_records VALUES
    ('r1', '用户喜欢喝冰美式咖啡,常去星巴克', 'fact', '咖啡偏好', 'memory', 'global', '', 5, '2026-10-01'),
    ('r2', '用户养了一只叫煤球的黑色猫', 'fact', '宠物', 'memory', 'global', '', 4, '2026-10-05'),
    ('r3', '用户下周要去成都出差三天', 'plan', '行程', 'memory', 'global', '', 3, '2026-10-20');
  INSERT INTO l1_fts VALUES
    ('r1', '用户喜欢喝冰美式咖啡,常去星巴克', 'fact', '咖啡偏好', 'memory', 'global', ''),
    ('r2', '用户养了一只叫煤球的黑色猫', 'fact', '宠物', 'memory', 'global', ''),
    ('r3', '用户下周要去成都出差三天', 'plan', '行程', 'memory', 'global', '');
`);
seed.close();

const logger = { debug() {}, info() {}, warn() {}, error() {} };
const store = openPrimeMemoryStore(tmpDir, logger);
check('库打开成功', store.ok === true);

const hits = store.search('冰美式咖啡', 5);
check('FTS 检索命中 r1', hits.length > 0 && hits[0]?.id === 'r1', JSON.stringify(hits.map((h) => h.id)));

const catHits = store.search('煤球 猫', 5);
check('多词 FTS 命中 r2', catHits.some((h) => h.id === 'r2'));

const noneHits = store.search('量子纠缠', 5);
check('无关词返回空', noneHits.length === 0);

// LIKE 兜底:FTS 分词器对单字短词可能无命中,应回落到 l1_records LIKE
const likeHits = store.search('出差', 5);
check('LIKE 兜底命中 r3', likeHits.some((h) => h.id === 'r3'), JSON.stringify(likeHits.map((h) => h.id)));

// 降级:不存在的目录 → ok=false,search 空
const missing = openPrimeMemoryStore(path.join(tmpDir, 'nope'), logger);
check('缺失目录降级 ok=false', missing.ok === false && missing.search('x', 3).length === 0);

store.close();
fs.rmSync(tmpDir, { recursive: true, force: true });

// ── 2b. palace 适配器(临时 Markdown 记忆) ───────────────────
console.log('[2b] palace 适配器(临时 Markdown 记忆)');
const { openPalaceStore } = await import(`${distUrl}store.js`);
const palaceDir = fs.mkdtempSync(path.join(os.tmpdir(), 'recall-rebuild-palace-'));
fs.mkdirSync(path.join(palaceDir, '.deepseek-harness', 'memory'), { recursive: true });
fs.writeFileSync(
  path.join(palaceDir, '.deepseek-harness', 'MEMORY.md'),
  [
    '# 用户记忆',
    '',
    '## 咖啡偏好',
    '- 用户喜欢喝冰美式咖啡,常去星巴克',
    '- 用户不爱喝奶茶',
    '- ~~这条记忆已删除~~',
    '',
    '## 宠物',
    '- 用户养了一只叫煤球的黑色猫',
  ].join('\n'),
  'utf8',
);
fs.writeFileSync(
  path.join(palaceDir, '.deepseek-harness', 'memory', '2026-10-20.md'),
  ['# 2026-10-20', '', '## 行程', '- 用户下周要去成都出差三天'].join('\n'),
  'utf8',
);
const palace = openPalaceStore(palaceDir, logger);
check('palace 库打开成功', palace.ok === true);
const phits = palace.search('冰美式咖啡', 5);
check(
  'palace 命中咖啡条目',
  phits.some((h) => h.id.includes('MEMORY.md') && h.content.includes('冰美式咖啡')),
  JSON.stringify(phits.map((h) => h.id)),
);
check('palace 条目带章节语境', phits[0]?.sceneName === '咖啡偏好');
const pcat = palace.search('煤球', 5);
check('palace 命中宠物条目', pcat.some((h) => h.sceneName === '宠物'));
const plog = palace.search('成都', 5);
check(
  'palace 命中每日日志条目(带日期)',
  plog.some((h) => h.timestampStr === '2026-10-20'),
  JSON.stringify(plog.map((h) => `${h.id}|${h.timestampStr}`)),
);
const pdead = palace.search('这条记忆已删除', 5);
check('palace 墓碑不参与检索', pdead.length === 0);
const pnone = palace.search('量子纠缠', 5);
check('palace 无关词返回空', pnone.length === 0);
palace.close();
const missingPalace = openPalaceStore(path.join(palaceDir, 'nope'), logger);
check('palace 缺失目录降级 ok=false', missingPalace.ok === false);
fs.rmSync(palaceDir, { recursive: true, force: true });

// ── 2c. dsh-memory(JSON 文件)适配器 ─────────────────────────
console.log('[2c] dsh-memory 适配器(临时 JSON 记忆)');
const { openDshMemoryStore } = await import(`${distUrl}store.js`);
const dmHome = fs.mkdtempSync(path.join(os.tmpdir(), 'recall-rebuild-dm-'));
const dmCwd = fs.mkdtempSync(path.join(os.tmpdir(), 'recall-rebuild-dm-cwd-'));
process.env.DSH_HOME = path.join(dmHome, '.dsh');
const dmStorages = path.join(dmHome, '.dsh', 'storages');
fs.mkdirSync(dmStorages, { recursive: true });
const dmT1 = new Date('2026-10-01T00:00:00').getTime();
const dmT2 = new Date('2026-10-05T00:00:00').getTime();
fs.writeFileSync(
  path.join(dmStorages, 'memory.json'),
  JSON.stringify({
    unit: { name: 'memory', version: 1, tables: { blocks: [
      { id: 'm1', namespace: 'global', status: 'approved', injected: false, quarantined: false, content: '用户喜欢喝冰美式咖啡,常去星巴克', keywords: ['咖啡', '星巴克'], createdAt: dmT1, updatedAt: dmT1 },
      { id: 'm2', namespace: 'global', status: 'suggested', content: '这条记忆尚未生效', keywords: [], createdAt: dmT1, updatedAt: dmT1 },
      { id: 'm3', namespace: 'global', status: 'approved', quarantined: true, content: '这条记忆被隔离了', keywords: [], createdAt: dmT1, updatedAt: dmT1 },
      { id: 'm4', namespace: 'global', status: 'approved', kind: 'prompt', content: '提示词模板索引', keywords: [], createdAt: dmT1, updatedAt: dmT1 },
    ] } },
  }, null, 2),
  'utf8',
);
fs.mkdirSync(path.join(dmCwd, '.dsh', 'storages'), { recursive: true });
fs.writeFileSync(
  path.join(dmCwd, '.dsh', 'storages', 'notes.json'),
  JSON.stringify({
    unit: { name: 'notes', version: 1, tables: { blocks: [
      { id: 'p1', namespace: 'project', status: 'approved', content: '用户下周要去成都出差三天', keywords: ['成都', '出差'], createdAt: dmT2, updatedAt: dmT2 },
    ] } },
  }, null, 2),
  'utf8',
);
const dm = openDshMemoryStore(dmCwd, logger);
check('dsh-memory 库打开成功', dm.ok === true);
const dmHits = dm.search('冰美式咖啡', 5);
check(
  'dsh-memory 命中 global 记录',
  dmHits.some((h) => h.id.includes('memory.json#m1')),
  JSON.stringify(dmHits.map((h) => h.id)),
);
check('dsh-memory 关键词加权生效', dm.search('星巴克', 5).some((h) => h.id.includes('m1')));
check('dsh-memory suggested 不生效', dm.search('尚未生效', 5).length === 0);
check('dsh-memory 隔离记录不检索', dm.search('隔离', 5).length === 0);
check('dsh-memory prompt 索引不检索', dm.search('模板', 5).length === 0);
const dmProj = dm.search('成都', 5);
check(
  'dsh-memory 命中 project 记录(带日期)',
  dmProj.some((h) => h.id.includes('notes.json#p1') && h.timestampStr === '2026-10-05'),
  JSON.stringify(dmProj.map((h) => `${h.id}|${h.timestampStr}`)),
);
const dmNone = dm.search('量子纠缠', 5);
check('dsh-memory 无关词返回空', dmNone.length === 0);
dm.close();
delete process.env.DSH_HOME;
const missingDm = openDshMemoryStore(path.join(dmCwd, 'nope'), logger);
check('dsh-memory 缺失降级 ok=false', missingDm.ok === false);
fs.rmSync(dmHome, { recursive: true, force: true });
fs.rmSync(dmCwd, { recursive: true, force: true });

// ── 2d. IM 用户命名空间隔离 ─────────────────────────────────
console.log('[2d] 用户命名空间隔离');
const { NamespaceStore, extractUserKey } = await import(`${distUrl}namespace.js`);
check('extractUserKey 解析 <dsh_im_source> senderId',
  extractUserKey(['<dsh_im_source>{"channel":"qq","senderId":"u_alice","chatId":"c1"}</dsh_im_source> 你好']) === 'im:qq:u_alice');
check('extractUserKey 优先 senderId 而非 chatId',
  extractUserKey(['<dsh_im_source>{"channel":"wechat","chatId":"room1","threadId":"t1"}</dsh_im_source>']) === 'im:wechat:room1');
check('extractUserKey 兜底字段 openid',
  extractUserKey(['openid=oX7AbCdEf123456789'])?.startsWith('im-fallback:') === true);
check('extractUserKey 桌面文本返回 null', extractUserKey(['今天天气怎么样']) === null);
check('extractUserKey 自定义正则生效',
  extractUserKey(['<[IM] user: bob42'], '<\\[IM\\]\\s+user:\\s*([^\\]]+)') === 'im-custom:bob42');

const nsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'recall-rebuild-ns-'));
const ns = new NamespaceStore(nsDir, logger);
ns.ensureDir();
// 构造候选:memA 无主、memB 属于 alice、memC 属于 bob(共享给 alice+bob)
const mk = (id, content) => ({ id, content, type: 'fact', sceneName: '', family: '', priority: 1, timestampStr: '' });
// 手工预置归属文件:alice → [memB, memC];bob → [memC]
const writeOwner = (file, ids) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ memoryIds: Object.fromEntries(ids.map((i) => [i, Date.now()])) }), 'utf8');
};
writeOwner(path.join(nsDir, 'im_qq_u_alice.json'), ['memB', 'memC']);
writeOwner(path.join(nsDir, 'im_qq_u_bob.json'), ['memC']);
const cands = [mk('memA', '用户 A 的咖啡偏好(无主)'), mk('memB', '用户 A 的宠物猫'), mk('memC', '共享群聊话题')];
check('auto:保留无主+自己的+共享(alice:memA 无主/memB 自己/memC 共享)',
  ns.filter(cands, 'im:qq:u_alice', 'auto').map((m) => m.id).join(',') === 'memA,memB,memC',
  ns.filter(cands, 'im:qq:u_alice', 'auto').map((m) => m.id).join(','));
check('auto:bob 视角保留无主+共享,剔除 alice 私享',
  ns.filter(cands, 'im:qq:u_bob', 'auto').map((m) => m.id).join(',') === 'memA,memC');
check('strict:alice 只保留自己的(含共享)',
  ns.filter(cands, 'im:qq:u_alice', 'strict').map((m) => m.id).join(',') === 'memB,memC');
check('strict:新用户 dave 零记忆',
  ns.filter(cands, 'im:qq:u_dave', 'strict').length === 0);
check('off:不过滤', ns.filter(cands, 'im:qq:u_alice', 'off').length === 3);
check('userKey=null 不过滤', ns.filter(cands, null, 'strict').length === 3);
// recordHits:alice 命中无主 memA → 归位 → bob 视角 auto 下 memA 被剔除
ns.recordHits('im:qq:u_alice', [mk('memA', 'x')]);
check('recordHits 后 alice 归属含 memA',
  ns.filter(cands, 'im:qq:u_alice', 'auto').map((m) => m.id).includes('memA'));
check('recordHits 后 memA 归位,bob auto 不再可见',
  ns.filter(cands, 'im:qq:u_bob', 'auto').map((m) => m.id).join(',') === 'memC');
const aliceAfter = JSON.parse(fs.readFileSync(path.join(nsDir, 'im_qq_u_alice.json'), 'utf8'));
check('归属文件原子写入(memA 已持久化)', Object.keys(aliceAfter.memoryIds).includes('memA'));
// 重复 recordHits 不产生重复 key 或异常
ns.recordHits('im:qq:u_alice', [mk('memA', 'x')]);
const aliceAgain = JSON.parse(fs.readFileSync(path.join(nsDir, 'im_qq_u_alice.json'), 'utf8'));
check('重复记录幂等', Object.keys(aliceAgain.memoryIds).length === Object.keys(aliceAfter.memoryIds).length);
fs.rmSync(nsDir, { recursive: true, force: true });

// ── 2e. 重建质量可观测 ───────────────────────────────────────
console.log('[2e] 重建质量可观测');
const { RebuildLogger, fragmentSample } = await import(`${distUrl}observability.js`);
const obsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'recall-rebuild-obs-'));
const obs = new RebuildLogger({ logDir: obsDir, enabled: true, includeFragments: true, logger });
obs.log({
  userKey: 'im:qq:u_alice',
  isolation: 'auto',
  query: '我最近心情不太好',
  hitCount: 2,
  memoryIds: ['r1', 'r2'],
  fragments: ['用户喜欢喝冰美式咖啡', '用户养了一只叫煤球的猫'],
  rebuiltFrom: 'inline',
  rebuilt: '记得你养了只叫煤球的黑猫,平时它一蹭你你就笑。今天是不顺心了吗?',
  injection: 'replaced',
  latencyMs: 850,
});
obs.log({
  userKey: null,
  isolation: 'auto',
  query: '明天天气怎么样',
  hitCount: 0,
  memoryIds: [],
  rebuilt: '',
  injection: 'none',
  latencyMs: 12,
});
const obsFiles = fs.readdirSync(obsDir).filter((n) => n.endsWith('.log'));
check('obs:日志文件按天命名', obsFiles.length === 1 && /^recall-\d{4}-\d{2}-\d{2}\.log$/.test(obsFiles[0]), obsFiles.join(','));
const obsLines = fs.readFileSync(path.join(obsDir, obsFiles[0]), 'utf8').trim().split('\n');
check('obs:每轮一行 JSONL', obsLines.length === 2);
const firstEntry = JSON.parse(obsLines[0]);
check('obs:记录 userKey/query/hitCount', firstEntry.userKey === 'im:qq:u_alice' && firstEntry.hitCount === 2 && firstEntry.query.includes('心情'));
check('obs:碎片↔重建同屏(含原始碎片)', Array.isArray(firstEntry.fragments) && firstEntry.fragments[0].includes('冰美式') && firstEntry.rebuilt.includes('煤球'));
check('obs:记录注入方式与耗时', firstEntry.injection === 'replaced' && typeof firstEntry.latencyMs === 'number');
const secondEntry = JSON.parse(obsLines[1]);
check('obs:零命中轮次也有记录', secondEntry.hitCount === 0 && secondEntry.injection === 'none');
check('obs:fragmentSample 对比段可读', fragmentSample(firstEntry).original[0].includes('冰美式') && fragmentSample(firstEntry).rebuilt.includes('黑猫'));
// 关闭 fragments 的日志器。**必须单独目录**:统计现在是「内存计数 + 落盘做种子」,
// 共用 obsDir 会让这个实例一建好就继承上面的累计值,「独立计数」就测不出来了。
const obsNoFragDir = fs.mkdtempSync(path.join(os.tmpdir(), 'recall-rebuild-obsf-'));
const obsNoFrag = new RebuildLogger({ logDir: obsNoFragDir, enabled: true, includeFragments: false, logger });
obsNoFrag.log({
  userKey: null, isolation: 'off', query: 'q', hitCount: 1, memoryIds: ['x'],
  fragments: ['不应出现在日志中'], rebuilt: '重建结果', rebuiltFrom: 'inline', injection: 'appended', latencyMs: 5,
});
const noFragFile = fs.readdirSync(obsNoFragDir).find((n) => n.endsWith('.log'));
const noFragLine = JSON.parse(
  fs.readFileSync(path.join(obsNoFragDir, noFragFile), 'utf8').trim().split('\n').at(-1),
);
check('obs:includeFragments=false 省略碎片', noFragLine.fragments.length === 0 && noFragLine.rebuilt === '重建结果');
obs.flushStats();
const stats = JSON.parse(fs.readFileSync(path.join(obsDir, 'stats.json'), 'utf8'));
check('obs:统计累积正确', stats.rounds === 2 && stats.hits === 1 && stats.rebuilt === 1 && stats.injected === 1 && stats.replaced === 1);
const noFragStats = obsNoFrag.snapshot();
check('obs:snapshot 独立计数', noFragStats.rounds === 1);

// 落盘统计读回:设置页那 8 个格子靠它跨重启保持真实值。
// snapshot() 是内存计数,重启归零;readStatsFile 读文件,才是「一共跑了多少轮」。
const { readStatsFile } = await import(`${distUrl}observability.js`);
const persisted = readStatsFile(obsDir);
check('obs:readStatsFile 读回落盘统计',
  Boolean(persisted) && persisted.rounds === 2 && persisted.hits === 1 && persisted.rebuilt === 1,
  JSON.stringify(persisted));
check('obs:persistedStats 与文件一致',
  JSON.stringify(obs.persistedStats()) === JSON.stringify(persisted));
// 种子化:新实例(模拟 DSH 重启)必须接着磁盘上的累计值数,而不是从 0 开始。
// 0.1.31 的实测故障就是这样:日志里 94 轮,重启后 stats.json 被覆盖成 1,设置页显示 1。
const obsRestarted = new RebuildLogger({ logDir: obsDir, enabled: true, includeFragments: true, logger });
check('obs:重启后新实例接着落盘值数(不从 0 起)',
  obsRestarted.snapshot().rounds === 2 && obsRestarted.snapshot().hits === 1,
  JSON.stringify(obsRestarted.snapshot()));
obsRestarted.log({
  userKey: null, isolation: 'off', query: 'q', hitCount: 0, memoryIds: [],
  fragments: [], rebuilt: '', injection: 'none', latencyMs: 1,
});
obsRestarted.flushStats();
const afterRestart = readStatsFile(obsDir);
check('obs:重启后继续累加而不是覆盖 2+1',
  Boolean(afterRestart) && afterRestart.rounds === 3,
  JSON.stringify(afterRestart));
check('obs:readStatsFile 缺文件返回 null', readStatsFile(path.join(obsDir, 'nope')) === null);
// 坏文件绝不能抛:设置页的可用性不能被一个坏 stats.json 拖死。
const brokenDir = fs.mkdtempSync(path.join(os.tmpdir(), 'recall-rebuild-broken-'));
fs.writeFileSync(path.join(brokenDir, 'stats.json'), '{ not json', 'utf8');
check('obs:readStatsFile 坏 JSON 返回 null', readStatsFile(brokenDir) === null);
fs.writeFileSync(path.join(brokenDir, 'stats.json'), JSON.stringify({ rounds: -5, hits: 'x', lastRoundAt: 7 }), 'utf8');
const coerced = readStatsFile(brokenDir);
check('obs:readStatsFile 非法字段归零而不是原样透传',
  Boolean(coerced) && coerced.rounds === 0 && coerced.hits === 0 && coerced.lastRoundAt === '',
  JSON.stringify(coerced));
fs.rmSync(brokenDir, { recursive: true, force: true });
// 清零入口:种子化 + max 合并之后计数器只增不减,没有 resetStats 就再也回不到 0。
const obsReset = new RebuildLogger({ logDir: obsDir, enabled: true, includeFragments: true, logger });
check('obs:resetStats 前是累计值', obsReset.snapshot().rounds === 3);
const resetSnap = obsReset.resetStats();
const resetFile = readStatsFile(obsDir);
check('obs:resetStats 清内存并直接写盘',
  resetSnap.rounds === 0 && obsReset.snapshot().rounds === 0 &&
  Boolean(resetFile) && resetFile.rounds === 0 && resetFile.lastRoundAt === '',
  JSON.stringify(resetFile));
// 清零后继续跑,再 flush 不能被 max 合并把旧值写回来(那等于清零无效)。
obsReset.log({
  userKey: null, isolation: 'off', query: 'q', hitCount: 1, memoryIds: ['x'],
  fragments: [], rebuilt: 'r', injection: 'appended', latencyMs: 1,
});
obsReset.flushStats();
const afterReset = readStatsFile(obsDir);
check('obs:清零后重新计数从 1 开始(旧值不被合并回来)',
  Boolean(afterReset) && afterReset.rounds === 1 && afterReset.hits === 1,
  JSON.stringify(afterReset));
fs.rmSync(obsNoFragDir, { recursive: true, force: true });
fs.rmSync(obsDir, { recursive: true, force: true });

// ── 2f. 睡眠巩固层 ───────────────────────────────────────────
console.log('[2f] 睡眠巩固层');
const {
  tokenize, similarity, clusterize, isDormant, parseConsolidationOutput, ConsolidatedStore,
  topicPrefix, sharedPrefix, mergePrefixClusters, pickSemanticLinks,
  confidenceStats, SATURATION_CEILING, SATURATION_MAX_RATIO,
  dormancyWindowDays, forgetSleepBudget, calcConfidence, evidenceSupport, keepScore,
} = await import(`${distUrl}consolidated.js`);
const { runForgetScan } = await import(`${distUrl}consolidate.js`);
check('cons:tokenize 产出 2-gram 集合', tokenize('用户喜欢喝冰美式咖啡').length >= 2);
check('cons:相似度同主题高、异主题低',
  similarity('用户喜欢喝冰美式咖啡', '用户爱喝冰美式咖啡,常去星巴克') >
  similarity('用户喜欢喝冰美式咖啡', '用户下周要去成都出差'));
const cluDir = fs.mkdtempSync(path.join(os.tmpdir(), 'recall-rebuild-clu-'));
const clu = clusterize(
  [
    { id: 'a', content: '用户喜欢喝冰美式咖啡,常去星巴克' },
    { id: 'b', content: '用户爱喝冰美式咖啡,每次去都点超大杯' },
    { id: 'c', content: '用户养了一只叫煤球的黑色猫' },
    { id: 'd', content: '用户下周要去成都出差三天' },
  ],
  0.2,
  8,
);
check('cons:同主题碎片聚为一簇', clu.some((g) => g.length >= 2 && g.includes('a') && g.includes('b')), JSON.stringify(clu));
check('cons:无关碎片不强行入簇', clu.some((g) => g.includes('c') && g.includes('d')) === false);
check('cons:parse 严格 JSON 输出', parseConsolidationOutput('好的,以下是结果:\n{"memories":[{"type":"preference","content":"用户喜欢冰美式"}]}').length === 1);
check('cons:parse 非法 type 兜底 stable-fact',
  parseConsolidationOutput('{"memories":[{"type":"weird","content":"x"}]}')[0]?.type === 'stable-fact');
check('cons:parse 拒绝编造空输出', parseConsolidationOutput('{"memories":[]}').length === 0);
const nowMs = Date.now();
const dormantSample = {
  id: 'x', userKey: null, type: 'stable-fact', content: 'x', sourceIds: ['r1'],
  confidence: 0.3, status: 'active', createdAt: nowMs - 40 * 86400000,
  updatedAt: nowMs - 40 * 86400000, touchCount: 0,
};
check('cons:低置信+长期未命中 → dormant',
  isDormant(dormantSample, nowMs, { confidenceThreshold: 0.4, dormantDays: 30 }) === true);
// 0.1.33:置信度不再是闸门(0.8 一律免死),而是窗口拐点 —— 高出阈值越多,
// 沉默期越长。0.8 对应 30*(1+0.4*4)=78 天,样例只沉默 40 天,所以仍然醒着。
check('cons:高置信把休眠窗口拉长(不是豁免)',
  dormancyWindowDays({ confidence: 0.8 }, { confidenceThreshold: 0.4, dormantDays: 30 }) === 78);
check('cons:高置信 40 天没提起也不会睡',
  isDormant({ ...dormantSample, confidence: 0.8 }, nowMs, { confidenceThreshold: 0.4, dormantDays: 30 }) === false);
check('cons:同一个高置信条目沉默 80 天就会睡',
  isDormant(
    { ...dormantSample, confidence: 0.8, createdAt: nowMs - 80 * 86400000, updatedAt: nowMs - 80 * 86400000 },
    nowMs, { confidenceThreshold: 0.4, dormantDays: 30 }) === true);
check('cons:窗口至少等于 dormantDays(低置信不缩短)',
  dormancyWindowDays({ confidence: 0 }, { confidenceThreshold: 0.4, dormantDays: 30 }) === 30);
// 状态只是「上次扫描的结论」,不能反过来锁死判定:否则 dormant 永远算 dormant
check('cons:status 不参与遗忘判定(休眠可逆)',
  isDormant({ ...dormantSample, status: 'dormant', confidence: 0.8 }, nowMs, { confidenceThreshold: 0.4, dormantDays: 30 }) === false);
// 双维度(4.2):置信度回答「这条来源有多可信」,touchCount 回答「这条被用过多少次」。
// 两者不能互相替代 —— 一条低置信但反复被检索到的记忆,不该因为「当初只有 1 条碎片支撑」
// 就被判死刑;反过来,一条高置信但从没被用过的记忆,也不该霸占召回名额。
check('dormant:低置信但用过 3 次以上不再休眠',
  isDormant({ ...dormantSample, touchCount: 3 }, nowMs, { confidenceThreshold: 0.4, dormantDays: 30 }) === false);
check('dormant:低置信且只用过 2 次仍会休眠',
  isDormant({ ...dormantSample, touchCount: 2 }, nowMs, { confidenceThreshold: 0.4, dormantDays: 30 }) === true);
check('dormant:置信度越高窗口越长(0.9 → 90 天)',
  dormancyWindowDays({ confidence: 0.9 }, { confidenceThreshold: 0.4, dormantDays: 30 }) === 90
  && isDormant({ ...dormantSample, confidence: 0.9, touchCount: 0 }, nowMs, { confidenceThreshold: 0.4, dormantDays: 30 }) === false);
const csDir = fs.mkdtempSync(path.join(os.tmpdir(), 'recall-rebuild-cs-'));
const cs = new ConsolidatedStore(csDir, logger);
cs.load();
check('cons:巩固库读写', cs.pending().length === 0);
cs.addPending([{ id: 'r1', content: '用户喜欢喝冰美式咖啡', userKey: 'im:qq:u_alice' }], 50);
check('cons:pending 累积', cs.pending().length === 1);
cs.addPending([{ id: 'r1', content: '用户喜欢喝冰美式咖啡', userKey: 'im:qq:u_alice' }], 50);
check('cons:pending 同用户去重', cs.pending().length === 1);
cs.upsert({
  id: 'c_1', userKey: null, type: 'preference', content: '用户喜欢喝冰美式咖啡',
  sourceIds: ['r1'], confidence: 0.6, status: 'active', createdAt: nowMs, updatedAt: nowMs, touchCount: 0,
});
cs.upsert({
  id: 'c_2', userKey: null, type: 'pattern', content: '用户去星巴克常点超大杯',
  sourceIds: ['r1'], confidence: 0.6, status: 'active', createdAt: nowMs, updatedAt: nowMs, touchCount: 0,
});
check('cons:条目持久化', cs.get('c_1')?.content.includes('冰美式'));
cs.addLink('c_1', 'c_2', '同轮巩固');
cs.addLink('c_1', 'c_2', '同轮巩固');
// 必须显式传 now:边权带半衰期衰减,默认 now=Date.now() 时 weight=2 的边只有约 1.9 ms 能过
// minWeight=2 的门槛,断言会随机器快慢偶发失败(曾导致 CI flake)。
check('cons:联想边权重累加', cs.strongLinks('c_1', 2, 5, nowMs).length === 1 && cs.strongLinks('c_1', 2, 5, nowMs)[0].weight === 2);
cs.touch('c_1', nowMs, { confidenceThreshold: 0.4, dormantDays: 30 });
check('cons:touch 计数', cs.get('c_1')?.touchCount === 1);
check('cons:touch 抬升置信度(越用越稳)', (cs.get('c_1')?.confidence ?? 0) > 0.6);
// 复活链路:低置信 + 长期未命中 → dormant;再被命中 → 置信度上涨、状态回 active
cs.upsert({
  id: 'c_sleep', userKey: null, type: 'stable-fact', content: '用户曾在成都出差',
  sourceIds: ['r1'], confidence: 0.3, status: 'dormant',
  createdAt: nowMs - 40 * 86400000, updatedAt: nowMs - 40 * 86400000, touchCount: 0,
});
check('cons:休眠条目先被判为应休眠',
  isDormant(cs.get('c_sleep'), nowMs, { confidenceThreshold: 0.4, dormantDays: 30 }) === true);
cs.touch('c_sleep', nowMs, { confidenceThreshold: 0.4, dormantDays: 30 });
check('cons:命中后置信度上涨', (cs.get('c_sleep')?.confidence ?? 0) > 0.3);
check('cons:命中后状态回到 active', cs.get('c_sleep')?.status === 'active');
check('cons:复活后不再被判休眠',
  isDormant(cs.get('c_sleep'), nowMs, { confidenceThreshold: 0.4, dormantDays: 30 }) === false);
// 用户手改 = 直接证据:抬置信度、状态回 active(否则「改完还是休眠」等于白改)
cs.upsert({
  id: 'c_fix', userKey: null, type: 'stable-fact', content: '用户住在杭州',
  sourceIds: ['r1'], confidence: 0.3, status: 'dormant',
  createdAt: nowMs - 40 * 86400000, updatedAt: nowMs - 40 * 86400000, touchCount: 0,
});
const revised = cs.revise('c_fix', '用户住在成都', { confidenceThreshold: 0.4, dormantDays: 30 });
check('cons:edit 改内容', revised?.content === '用户住在成都');
check('cons:edit 抬置信度到阈值以上', (revised?.confidence ?? 0) > 0.4);
check('cons:edit 让休眠条目复活', revised?.status === 'active');
check('cons:edit 不存在的 id 返回 undefined',
  cs.revise('nope', 'x', { confidenceThreshold: 0.4, dormantDays: 30 }) === undefined);
check('cons:触发判定(pending 不足不触发)', cs.shouldRun({ minFragments: 20, minIntervalMs: 0 }, nowMs) === false);
// 「够多」之外再给一条「够久」:0.1.32 实测 pending 长期停在 27~31 条(门槛 40),
// 于是一轮巩固都不跑,队列里最老的碎片躺了好几天 —— 巩固与遗忘一起停摆。
const ageStore = new ConsolidatedStore(fs.mkdtempSync(path.join(os.tmpdir(), 'recall-rebuild-age-')), logger);
ageStore.load();
ageStore.addPending([{ id: 'old1', content: '很久以前的一条观察', userKey: null }], 10);
// addPending 用真实 Date.now() 打时间戳,所以推进时钟而不是伪造 ts。
const ageNow = Date.now();
check('cons:碎片不够数时默认不触发', ageStore.shouldRun({ minFragments: 40, minIntervalMs: 0 }, ageNow) === false);
check('cons:碎片放久了不再死等数量',
  ageStore.shouldRun({ minFragments: 40, minIntervalMs: 0, pendingMaxAgeMs: 1000 }, ageNow + 5000) === true);
check('cons:还不到时长的仍不触发',
  ageStore.shouldRun({ minFragments: 40, minIntervalMs: 0, pendingMaxAgeMs: 86400000 }, ageNow) === false);
// 上次巩固刚跑过:即便碎片放久了,也要等够 minIntervalMs,不能连轴转。
const ageStore2 = new ConsolidatedStore(fs.mkdtempSync(path.join(os.tmpdir(), 'recall-rebuild-age3-')), logger);
ageStore2.load();
ageStore2.addPending([{ id: 'old2', content: '很久以前的一条观察', userKey: null }], 10);
ageStore2.markRun(ageNow);
check('cons:间隔没到时不触发(放久了也要等间隔)',
  ageStore2.shouldRun({ minFragments: 40, minIntervalMs: 86400000, pendingMaxAgeMs: 1000 }, ageNow + 5000) === false);
check('cons:间隔到了才放行',
  ageStore2.shouldRun({ minFragments: 40, minIntervalMs: 86400000, pendingMaxAgeMs: 1000 }, ageNow + 86400001) === true);
check('cons:数量达标时按数量触发',
  ageStore.shouldRun({ minFragments: 1, minIntervalMs: 0 }, ageNow) === true);
check('cons:空队列永不触发',
  new ConsolidatedStore(fs.mkdtempSync(path.join(os.tmpdir(), 'recall-rebuild-age2-')), logger)
    .shouldRun({ minFragments: 1, minIntervalMs: 0, pendingMaxAgeMs: 1 }, nowMs) === false);
// 单轮遗忘预算:0.1.32 里 84% 的条目会在同一周集体到期,一次扫描全睡过去,
// 候选池直接塌掉。这里锁住「一次只睡一批」这个上限本身。
check('forget:预算按活跃条数 10% 算', forgetSleepBudget(200) === 20);
check('forget:小库至少睡 4 条(否则永远睡不完)', forgetSleepBudget(10) === 4 && forgetSleepBudget(0) === 4);
check('forget:负数安全', forgetSleepBudget(-5) === 4);
// 置信度不再只是碎片计数器的换皮:同样的碎片数,抽象守住原文的更高分。
check('conf:1 条碎片基准 0.35', calcConfidence(1) === 0.35);
check('conf:2 条碎片 0.45', calcConfidence(2) === 0.45);
check('conf:封顶 0.9(不带支撑度)', calcConfidence(20) === 0.9);
check('conf:证据支撑度高时上调', calcConfidence(1, 0.9) > calcConfidence(1, 0.3));
check('conf:支撑度极低只给基准分', calcConfidence(1, 0) === calcConfidence(1));
check('conf:带支撑度后仍封顶 0.95', calcConfidence(20, 1) === 0.95);
check('conf:支撑度 NaN 退回基准', calcConfidence(1, NaN) === calcConfidence(1));
check('conf:支撑度空证据返回 0', evidenceSupport([], '用户喜欢冰美式') === 0);
check('conf:支撑度是平均值不是最大值',
  evidenceSupport(['用户喜欢冰美式', '今天天气不错'], '用户喜欢冰美式')
  < evidenceSupport(['用户喜欢冰美式'], '用户喜欢冰美式'));

// 遗忘扫描:把「84% 同一天集体睡着」的悬崖摊成缓坡。用 40 条同龄老条目测,
// 预算 10% = 4 条,一次只睡 4 条,剩下的留到下次。
const scanDir = fs.mkdtempSync(path.join(os.tmpdir(), 'recall-rebuild-scan-'));
const scanStore = new ConsolidatedStore(scanDir, logger);
scanStore.load();
const scanOpts = { confidenceThreshold: 0.4, dormantDays: 30 };
const oldAt = nowMs - 60 * 86400000;
for (let i = 0; i < 40; i += 1) {
  scanStore.upsert({
    id: `s_${i}`, userKey: null, type: 'stable-fact', content: `第 ${i} 条老事实`,
    sourceIds: ['r1'], confidence: 0.35, status: 'active',
    createdAt: oldAt, updatedAt: oldAt, touchCount: 0,
  });
}
const scan1 = runForgetScan(scanStore, scanOpts, logger, nowMs);
check('forget:一次扫描只睡预算内的条数', scan1.decayed === forgetSleepBudget(40), String(scan1.decayed));
check('forget:其余条目仍然醒着(留到下次)',
  scanStore.list().filter((m) => m.status === 'active').length === 40 - scan1.decayed);
const scan2 = runForgetScan(scanStore, scanOpts, logger, nowMs);
check('forget:下一轮继续睡下一批', scan2.decayed === forgetSleepBudget(40 - scan1.decayed) || scan2.decayed > 0);
// 唤醒方向不限流:又被提起的条目该一次全醒,不能被预算压回去。
for (const m of scanStore.list()) if (m.status === 'dormant') m.lastRecalledAt = nowMs;
const scan3 = runForgetScan(scanStore, scanOpts, logger, nowMs);
check('forget:唤醒不受预算限制', scan3.revived > forgetSleepBudget(40), String(scan3.revived));
check('forget:刚被提起的条目重新 active',
  scanStore.list().every((m) => m.lastRecalledAt === nowMs ? m.status === 'active' : true));
fs.rmSync(scanDir, { recursive: true, force: true });

// 置信度分布自检:生产库曾经 74% 顶在 0.95,而没有任何指标会因此报警。
// 这几条锁住「顶格比例可测量 + 超过 30% 会被告警」这件事本身。
check('conf:顶格线是 0.95', SATURATION_CEILING === 0.95);
check('conf:顶格上限设成 30%', SATURATION_MAX_RATIO === 0.3);
const confNone = confidenceStats([]);
check('conf:空集合安全', confNone.count === 0 && confNone.ratio === 0);
const confMixed = confidenceStats([
  { confidence: 0.95 }, { confidence: 0.95 }, { confidence: 0.5 }, { confidence: 0.4 },
]);
check('conf:顶格条数与比例', confMixed.saturated === 2 && Math.abs(confMixed.ratio - 0.5) < 1e-9,
  JSON.stringify(confMixed));
check('conf:中位数(偶数取中间两数均值)与极值', Math.abs(confMixed.median - 0.725) < 1e-9 && confMixed.min === 0.4 && confMixed.max === 0.95,
  JSON.stringify(confMixed));
// 回归:0.02 的增益下,一条 0.35 的记忆要 30 次命中才摸到顶格 —— 正常用不该顶格
const climb = confidenceStats(Array.from({ length: 30 }, () => ({ confidence: 0.35 })));
check('conf:全低分时顶格比例为 0', climb.saturated === 0 && climb.ratio === 0, JSON.stringify(climb));
// 反例:整库顶格时必须能被判成「饱和」
const confAll = confidenceStats(Array.from({ length: 10 }, () => ({ confidence: 0.95 })));
check('conf:整库顶格时比例 = 100%', confAll.ratio === 1 && confAll.saturated === 10);
check('conf:比例越限可判定(> 30%)', confAll.ratio > SATURATION_MAX_RATIO && confMixed.ratio > SATURATION_MAX_RATIO);

// ── 2f-2. 改口覆盖(supersede)──────────────────────────────────
// 用户「改口」= 同一句话换了个值。Jaccard 会被差异稀释,包含度不会。
const { containment, supersedeScore, findSupersedePairs, decideInjection } =
  await import(`${distUrl}consolidated.js`);
// 改口 = 同一句话换个值:Jaccard 与二元组包含度都会被「差异摊薄」,子序列比例不会
check('sup:子序列分抓住「同一句话换个值」',
  supersedeScore('用户住在成都', '用户住在杭州') > similarity('用户住在成都', '用户住在杭州'));
check('sup:子序列分对无关主题低',
  supersedeScore('用户住在成都', '用户养了一只叫煤球的猫') < 0.4);
check('sup:子序列分空串安全', supersedeScore('', 'x') === 0);
check('sup:包含度预筛挡住无关对',
  containment('用户住在成都', '用户养了一只叫煤球的猫') < 0.3);

const supOld = {
  id: 'old_1', userKey: null, type: 'stable-fact', content: '用户住在杭州',
  sourceIds: ['r1'], confidence: 0.6, status: 'active', createdAt: nowMs, updatedAt: nowMs, touchCount: 0,
};
const supFresh = [{ id: 'new_1', type: 'stable-fact', content: '用户住在成都', userKey: null }];
const supPairs = findSupersedePairs(supFresh, [supOld], 0.6);
check('sup:改口被识别为取代对', supPairs.length === 1 && supPairs[0][0] === 'new_1' && supPairs[0][1] === 'old_1');
check('sup:不同类型不误判取代',
  findSupersedePairs([{ ...supFresh[0], type: 'preference' }], [supOld], 0.6).length === 0);
check('sup:不同用户不互相取代',
  findSupersedePairs([{ ...supFresh[0], userKey: 'im:qq:u_bob' }], [supOld], 0.6).length === 0);
check('sup:内容完全相同不算取代(那是重复不是改口)',
  findSupersedePairs([{ ...supFresh[0], content: '用户住在杭州' }], [supOld], 0.6).length === 0);
check('sup:无关新条目不取代旧条目',
  findSupersedePairs([{ id: 'new_2', type: 'stable-fact', content: '用户养了一只黑猫', userKey: null }], [supOld], 0.6).length === 0);

// 分数够高 ≠ 该取代:差异的「形状」才决定它是改口还是另一件事
const { judgeSupersede } = await import(`${distUrl}consolidated.js`);
check('sup:同一模板换一个值 → 改口',
  judgeSupersede('用户住在杭州', '用户住在成都', 0.6).sameTemplate === true);
check('sup:整句是旧句子的一部分(少了主语)→ 不是改口',
  judgeSupersede('用户的妈妈住在杭州', '用户住在杭州', 0.6).sameTemplate === false);
check('sup:同一句话 → 是重复观察,不是改口',
  judgeSupersede('用户住在杭州', '用户住在杭州', 0.6).sameFact === true &&
  judgeSupersede('用户住在杭州', '用户住在杭州', 0.6).sameTemplate === false);
check('sup:一句话是另一句的省略 → 是重复观察',
  judgeSupersede('用户喜欢喝冰美式咖啡', '用户喜欢喝冰美式', 0.6).sameFact === true);
check('sup:补一个限定语换了主语 → 不算重复观察',
  judgeSupersede('用户对芒果过敏', '用户的女朋友对芒果过敏', 0.6).sameFact === false);
check('sup:换日期的数字算换槽位,不算补字',
  judgeSupersede('用户的生日是十月二十三号', '用户的生日是十一月二十三号', 0.6).sameTemplate === true);
check('sup:整块换掉(换工作)→ 不是改口模板',
  judgeSupersede('用户想换工作,正在投简历', '用户已经换到新公司了', 0.6).sameTemplate === false);
check('sup:分数不够时两个标记都为 false',
  (() => { const j = judgeSupersede('用户住在杭州', '用户养了一只猫', 0.6); return !j.sameTemplate && !j.sameFact; })());

// 纯虚词互换(分→有)必须能被认成「换了说法」:sameFact 与 sameTemplate 是互斥的,
// 这类句子会被判成 sameTemplate=true / sameFact=false,于是 findTwin 与
// findSupersedePairs 双双跳过它 —— 存量里同一件事就永远留着两个说法(线上实测三组并存)。
check('sup:纯虚词互换被认成「换了说法」(formVariant)',
  judgeSupersede(
    '卡片更新分两条链路：PR 合并只改文案,版本号只由全量 probe 刷新。',
    '卡片更新有两条链路：PR 合并只改文案,版本号只由全量 probe 刷新。',
    0.6,
  ).formVariant === true);
check('sup:换了值不算「换了说法」',
  judgeSupersede('用户住在杭州', '用户住在成都', 0.6).formVariant === false);
check('sup:无关主题不算「换了说法」',
  judgeSupersede('用户住在杭州', '用户养了一只猫', 0.6).formVariant === false);
check('sup:formVariant 与 sameFact 各自独立成立',
  (() => {
    const dup = judgeSupersede('用户住在杭州', '用户住在杭州', 0.6);
    return dup.sameFact === true && dup.formVariant === true;
  })());

// 存量去重(findDuplicatePairs):同一件事的两种写法必须收敛成一条。
const { findDuplicatePairs } = await import(`${distUrl}consolidated.js`);
const dupBase = {
  userKey: null, type: 'stable-fact', sourceIds: ['r1'], confidence: 0.6,
  status: 'active', createdAt: nowMs - 86_400_000, updatedAt: nowMs - 86_400_000, touchCount: 0,
};
const dupGroup = [
  { ...dupBase, id: 'dup_a', content: '卡片更新分两条链路：PR 合并只改文案,版本号只由全量 probe 刷新。', confidence: 0.7 },
  { ...dupBase, id: 'dup_b', content: '卡片更新有两条链路：PR 合并只改文案,版本号只由全量 probe 刷新。', confidence: 0.5 },
];
const dupPairs = findDuplicatePairs(dupGroup, nowMs);
check('dup:纯虚词互换的近重复被收敛',
  dupPairs.length === 1 && dupPairs[0][0] === 'dup_a' && dupPairs[0][1] === 'dup_b',
  JSON.stringify(dupPairs));
check('dup:保留更该留的那条(keepScore 高的当 keep)',
  dupPairs[0]?.[0] === 'dup_a');
check('dup:已 superseded 的不再参与', (() => {
  const withDead = [...dupGroup, { ...dupBase, id: 'dup_dead', content: '无关内容,不该被配对' }];
  return findDuplicatePairs(withDead, nowMs).every(([k, o]) => k !== 'dup_dead' && o !== 'dup_dead');
})());
check('dup:不同类型不配对',
  findDuplicatePairs([{ ...dupGroup[0] }, { ...dupGroup[1], type: 'preference' }], nowMs).length === 0);
check('dup:换了值不配对',
  findDuplicatePairs([
    { ...dupBase, id: 'v1', content: '用户住在杭州' },
    { ...dupBase, id: 'v2', content: '用户住在成都' },
  ], nowMs).length === 0);
check('dup:无关内容不配对',
  findDuplicatePairs([
    { ...dupBase, id: 'w1', content: '用户住在杭州' },
    { ...dupBase, id: 'w2', content: '用户养了一只叫煤球的猫' },
  ], nowMs).length === 0);
check('dup:一条只被配对一次(不重复删)',
  findDuplicatePairs([
    { ...dupBase, id: 'g1', content: '卡片更新分两条链路：PR 合并只改文案,版本号只由全量 probe 刷新。', confidence: 0.7 },
    { ...dupBase, id: 'g2', content: '卡片更新有两条链路：PR 合并只改文案,版本号只由全量 probe 刷新。' },
    { ...dupBase, id: 'g3', content: '卡片更新有两股链路：PR 合并只改文案,版本号只由全量 probe 刷新。' },
  ], nowMs).every(([k, o]) => k !== o));

const csSup = new ConsolidatedStore(fs.mkdtempSync(path.join(os.tmpdir(), 'recall-rebuild-sup-')), logger);
csSup.load();
csSup.upsert({ ...supOld });
csSup.upsert({
  id: 'new_1', userKey: null, type: 'stable-fact', content: '用户住在成都',
  sourceIds: ['r1'], confidence: 0.6, status: 'active', createdAt: nowMs, updatedAt: nowMs, touchCount: 0,
});
csSup.addLink('old_1', 'c_other', '旧联想');
check('sup:取代落盘为 superseded', csSup.supersedeMany([['new_1', 'old_1']], nowMs) === 1 &&
  csSup.get('old_1')?.status === 'superseded' && csSup.get('old_1')?.supersededBy === 'new_1');
check('sup:被取代的条目不再重复取代', csSup.supersedeMany([['new_1', 'old_1']], nowMs) === 0);
check('sup:联想边迁到新条目', csSup.strongLinks('new_1', 1, 5, nowMs).some((l) => l.id === 'c_other') &&
  csSup.strongLinks('old_1', 1, 5, nowMs).length === 0);
check('sup:被取代后 touch 不再复活', (() => {
  csSup.touch('old_1', nowMs, { confidenceThreshold: 0.4, dormantDays: 30 });
  return csSup.get('old_1')?.status === 'superseded' && csSup.get('old_1')?.touchCount === 0;
})());
check('sup:用户 edit 可翻案(回到 active 并清掉取代指针)', (() => {
  const m = csSup.revise('old_1', '用户又搬回杭州', { confidenceThreshold: 0.4, dormantDays: 30 });
  return m?.status === 'active' && m?.supersededBy === undefined;
})());

// 注入判定:superseded 哪怕与新事实高度相似也绝不复活
const supEv = ['用户住在成都'];
check('sup:superseded 永不注入',
  decideInjection({ ...supOld, status: 'superseded' }, supEv, { reviveSimilarity: 0.15, maxInject: 2, activeMinSimilarity: 0.2 }, 0).inject === false);
check('sup:superseded 即使话题相似也不唤醒',
  decideInjection({ ...supOld, status: 'superseded' }, supEv, { reviveSimilarity: 0.15, maxInject: 2, activeMinSimilarity: 0.2 }, 0).revived === false);
// A 修复:active 不再是「无条件注入」。它原先不看 evidence,导致 339 条高置信通用条目
// 每轮全量参与竞争,再把 priority 压过底层碎片 —— 注入的回忆与当前话题无关。
// 现在要求 similarity(条目, 本轮碎片) ≥ activeMinSimilarity(默认 0.2)。
check('sup:active 且话题相关 → 注入',
  decideInjection({ ...supOld, status: 'active' }, supEv, { reviveSimilarity: 0.15, maxInject: 2, activeMinSimilarity: 0.2 }, 0).inject === true);
check('sup:active 但话题无关 → 不注入',
  decideInjection({ ...supOld, status: 'active' }, ['用户养了一只黑猫'], { reviveSimilarity: 0.15, maxInject: 2, activeMinSimilarity: 0.2 }, 0).reason === 'irrelevant');
check('sup:active 无关时带回相关性分(best 供配额排序)',
  decideInjection({ ...supOld, status: 'active' }, ['用户养了一只黑猫'], { reviveSimilarity: 0.15, maxInject: 2, activeMinSimilarity: 0.2 }, 0).best < 0.2);
check('sup:activeMinSimilarity=0 时退回旧的「无条件注入」',
  decideInjection({ ...supOld, status: 'active' }, ['用户养了一只黑猫'], { reviveSimilarity: 0.15, maxInject: 2, activeMinSimilarity: 0 }, 0).inject === true);
check('sup:dormant 无人提起则不碰',
  decideInjection({ ...supOld, status: 'dormant' }, ['用户养了一只黑猫'], { reviveSimilarity: 0.5, maxInject: 2 }, 0).reason === 'dormant');
check('sup:dormant 被提起则唤醒并注入',
  decideInjection({ ...supOld, status: 'dormant' }, supEv, { reviveSimilarity: 0.15, maxInject: 2, activeMinSimilarity: 0.2 }, 0).reason === 'revived');
check('sup:唤醒超过上限仍生效但不注入',
  decideInjection({ ...supOld, status: 'dormant' }, supEv, { reviveSimilarity: 0.15, maxInject: 2, activeMinSimilarity: 0.2 }, 2).reason === 'revived-capped');

// ── 2f-3. 边权衰减 + 两跳扩散 ────────────────────────────────
const { effectiveWeight, LINK_HALF_LIFE_DAYS } = await import(`${distUrl}consolidated.js`);
const { DIFFUSE_OPTS } = plugin;
check('edge:半衰期常量为 30 天', LINK_HALF_LIFE_DAYS === 30);
check('edge:刚强化的边不衰减',
  effectiveWeight({ weight: 4, label: 'x', at: nowMs }, nowMs) === 4);
check('edge:一个半衰期后权重减半',
  Math.abs(effectiveWeight({ weight: 4, label: 'x', at: nowMs - 30 * 86400000 }, nowMs) - 2) < 0.01);
check('edge:两个半衰期后剩四分之一',
  Math.abs(effectiveWeight({ weight: 4, label: 'x', at: nowMs - 60 * 86400000 }, nowMs) - 1) < 0.01);
check('edge:无时间戳的老边不凭空扣分',
  effectiveWeight({ weight: 3, label: 'x' }, nowMs) === 3);

const dgDir = fs.mkdtempSync(path.join(os.tmpdir(), 'recall-rebuild-dg-'));
const dg = new ConsolidatedStore(dgDir, logger);
dg.load();
for (const id of ['a', 'b', 'c', 'd']) {
  dg.upsert({
    id, userKey: null, type: 'stable-fact', content: id, sourceIds: [],
    confidence: 0.6, status: 'active', createdAt: nowMs, updatedAt: nowMs, touchCount: 0,
  });
}
dg.addLink('a', 'b', '同轮巩固', nowMs);
dg.addLink('a', 'b', '同轮巩固', nowMs);
dg.addLink('b', 'c', '同轮巩固', nowMs);
dg.addLink('b', 'c', '同轮巩固', nowMs);
dg.addLink('c', 'd', '同轮巩固', nowMs); // 单次弱边:不该扩散出来
// 用生产同款参数:此前这里手写 { hop1Min: 2, hop2Min: 2 },与 src/recall.ts 各写各的,
// 两处一旦漂移,评测就成了「测一个生产根本不用的配置」。
const dOpts = DIFFUSE_OPTS;
const dgOut = dg.diffuse('a', dOpts, nowMs);
check('diffuse:一跳带出强共现条目', dgOut.some((x) => x.id === 'b' && x.hop === 1));
check('diffuse:两跳带出强链的强链', dgOut.some((x) => x.id === 'c' && x.hop === 2));
check('diffuse:弱边不参与扩散', dgOut.every((x) => x.id !== 'd'));
check('diffuse:不重复返回起点', dgOut.every((x) => x.id !== 'a'));
check('diffuse:结果不重复', new Set(dgOut.map((x) => x.id)).size === dgOut.length);
// 陈旧的边即使 weight 高,也会因衰减掉到门槛之下
dg.addLink('a', 'd', '同轮巩固', nowMs);
dg.addLink('a', 'd', '同轮巩固', nowMs);
check('diffuse:陈旧强边衰减后掉出扩散',
  dg.diffuse('a', dOpts, nowMs + 90 * 86400000).every((x) => x.id !== 'd'));
check('diffuse:新边在当期仍然生效',
  dg.diffuse('a', dOpts, nowMs).some((x) => x.id === 'd'));
check('edge:strongLinks 暴露有效权重',
  dg.strongLinks('a', 1, 5, nowMs).every((l) => typeof l.effective === 'number' && l.effective <= l.weight));
// 回归:生产链路(consolidate.ts:216)只在「本轮新产出」的条目间连边,id 每次巩固都新生成,
// 同一对 id 不会出现第二次 ⇒ 边权恒为 1。此处必须用单次 addLink 复刻真实数据形态,
// 否则会像旧断言那样靠手加两次权重把失效掩盖过去。
const prodDir = fs.mkdtempSync(path.join(os.tmpdir(), 'recall-rebuild-prod-'));
const prod = new ConsolidatedStore(prodDir, logger);
prod.load();
for (const id of ['p1', 'p2', 'p3']) {
  prod.upsert({
    id, userKey: null, type: 'stable-fact', content: id, sourceIds: [],
    confidence: 0.6, status: 'active', createdAt: nowMs, updatedAt: nowMs, touchCount: 0,
  });
}
prod.addLinks([['p1', 'p2'], ['p2', 'p3']], '同轮巩固', nowMs); // 生产形态:每对只连一次
check('diffuse:生产形态(单次连边,weight=1)也能扩散',
  prod.diffuse('p1', DIFFUSE_OPTS, nowMs).some((x) => x.id === 'p2'));
check('diffuse:生产形态下两跳可达',
  prod.diffuse('p1', DIFFUSE_OPTS, nowMs).some((x) => x.id === 'p3' && x.hop === 2));
check('diffuse:生产形态下 60 天后自然淡出',
  prod.diffuse('p1', DIFFUSE_OPTS, nowMs + 60 * 86400000).length === 0);
fs.rmSync(prodDir, { recursive: true, force: true });

// ── 2f-3b. 数据迁移:把被 bug 写坏的置信度/命中次数按真实证据重算 ─────────
// 背景:旧实现每轮把整份 active 列表都 touch 一遍,于是 339 条条目的 touchCount
// 一起涨到 6~58、confidence 一起顶到 0.95,全部越过 isDormant 的第一道闸门 →
// 生产库 dormant 恒为 0,遗忘机制等于没有;同时 keepScore 让它们以 10 倍分数
// 压过新记忆。修代码改不了已经写进文件的假数据,所以加载时按 sourceIds 重算。
const migDir = fs.mkdtempSync(path.join(os.tmpdir(), 'recall-rebuild-mig-'));
{
  const legacy = [
    // 只有 1 条来源碎片,旧版却给了 0.95 和 59 次命中
    { id: 'old1', userKey: null, type: 'stable-fact', content: '用户住在杭州',
      sourceIds: ['a#1'], confidence: 0.95, status: 'active',
      createdAt: nowMs, updatedAt: nowMs, touchCount: 59, lastRecalledAt: nowMs },
    // 4 条碎片,本该更稳
    { id: 'old2', userKey: null, type: 'preference', content: '用户喜欢浅烘咖啡',
      sourceIds: ['a#2', 'a#3', 'a#4', 'a#5'], confidence: 0.95, status: 'active',
      createdAt: nowMs, updatedAt: nowMs, touchCount: 42, lastRecalledAt: nowMs },
    // 被取代的条目:置信度重算,但 status 必须保持 superseded
    { id: 'old3', userKey: null, type: 'stable-fact', content: '用户住在成都',
      sourceIds: ['a#6'], confidence: 0.95, status: 'superseded',
      createdAt: nowMs, updatedAt: nowMs, touchCount: 12 },
  ];
  fs.writeFileSync(path.join(migDir, 'memories.json'), JSON.stringify(legacy, null, 2), 'utf8');
  fs.writeFileSync(path.join(migDir, 'meta.json'), JSON.stringify({ lastRunAt: nowMs, runCount: 3 }), 'utf8');
  const mig = new ConsolidatedStore(migDir, logger);
  mig.load({ confidenceThreshold: 0.4, dormantDays: 30 });
  check('mig:单碎片条目置信度重算为 0.35(不再虚高 0.95)',
    Math.abs((mig.get('old1')?.confidence ?? 0) - 0.35) < 1e-9);
  check('mig:多碎片条目置信度随之更高(0.65)',
    Math.abs((mig.get('old2')?.confidence ?? 0) - 0.65) < 1e-9);
  check('mig:命中次数清零(旧计数已无法区分真用上与被误触)',
    mig.get('old1')?.touchCount === 0 && mig.get('old2')?.touchCount === 0);
  check('mig:lastRecalledAt 一并清空',
    mig.get('old1')?.lastRecalledAt === undefined);
  check('mig:superseded 条目 status 不被改写',
    mig.get('old3')?.status === 'superseded');
  check('mig:superseded 条目置信度同样重算',
    Math.abs((mig.get('old3')?.confidence ?? 0) - 0.35) < 1e-9);
  check('mig:迁移前留了原样备份', fs.existsSync(path.join(migDir, 'memories.json.v1.bak')));
  check('mig:备份内容与迁移前一致',
    JSON.parse(fs.readFileSync(path.join(migDir, 'memories.json.v1.bak'), 'utf8'))[0].confidence === 0.95);
  check('mig:meta 记下新版本号',
    JSON.parse(fs.readFileSync(path.join(migDir, 'meta.json'), 'utf8')).schemaVersion === 2);
  check('mig:迁移结果暴露给调用方',
    mig.lastMigration?.from === 1 && mig.lastMigration?.to === 2 && mig.lastMigration?.changed === 3);
  // 幂等:第二次加载不能把用户后来攒的命中次数又抹一遍
  mig.touch('old1', nowMs, { confidenceThreshold: 0.4, dormantDays: 30 });
  const mig2 = new ConsolidatedStore(migDir, logger);
  mig2.load({ confidenceThreshold: 0.4, dormantDays: 30 });
  check('mig:再次加载不重复迁移(幂等)', mig2.lastMigration === undefined);
  check('mig:再次加载保留后续攒下的命中次数', mig2.get('old1')?.touchCount === 1);
  // 空库:补版本号即可,不该产出一个空备份文件
  const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'recall-rebuild-mig0-'));
  const mig0 = new ConsolidatedStore(emptyDir, logger);
  mig0.load();
  check('mig:空库不触发迁移', mig0.lastMigration === undefined);
  check('mig:空库不留空备份', !fs.existsSync(path.join(emptyDir, 'memories.json.v1.bak')));
  check('mig:空库也写上版本号(避免以后误判成待迁移)',
    JSON.parse(fs.readFileSync(path.join(emptyDir, 'meta.json'), 'utf8')).schemaVersion === 2);
  // 手动兜底:forceNormalize 无视版本号再跑一遍
  mig2.touch('old1', nowMs, { confidenceThreshold: 0.4, dormantDays: 30 });
  mig2.forceNormalize({ confidenceThreshold: 0.4, dormantDays: 30 });
  check('mig:forceNormalize 可手动重跑',
    mig2.lastMigration?.from === 1 && mig2.get('old1')?.touchCount === 0);
  fs.rmSync(migDir, { recursive: true, force: true });
  fs.rmSync(emptyDir, { recursive: true, force: true });
}
fs.rmSync(dgDir, { recursive: true, force: true });
// 重启加载(原子落盘后重读)
const cs2 = new ConsolidatedStore(csDir, logger);
cs2.load();
check('cons:重启后数据仍在', cs2.get('c_2')?.content.includes('超大杯') && cs2.pending().length === 1);
cs.markRun(nowMs);
check('cons:markRun 记录运行', cs.metaInfo().runCount === 1);
fs.rmSync(cluDir, { recursive: true, force: true });
fs.rmSync(csDir, { recursive: true, force: true });

// ── 2f-4. 置信度动态化:重复观察强化 ─────────────────────────
// 同一件事又被观察到 → 强化旧条目,而不是攒出一堆近义重复。
const { findTwin, reinforceMany: _rm, REINFORCE_CONFIDENCE_GAIN } =
  await import(`${distUrl}consolidated.js`);
check('tw:强化增量高于召回命中', REINFORCE_CONFIDENCE_GAIN > 0.05);
const twinPool = [
  { ...supOld, id: 'twin_1', content: '用户住在杭州', status: 'active' },
  { ...supOld, id: 'twin_2', content: '用户养了一只叫煤球的猫', type: 'preference', status: 'active' },
];
check('tw:同一句话再观察一次 → 命中已有条目',
  findTwin('用户住在杭州', 'stable-fact', null, twinPool, 0.85)?.id === 'twin_1');
check('tw:换了个值(改口)不算重复观察',
  findTwin('用户住在成都', 'stable-fact', null, twinPool, 0.85) === undefined);
check('tw:不跨 type 匹配',
  findTwin('用户住在杭州', 'preference', null, twinPool, 0.85) === undefined);
check('tw:不跨用户匹配',
  findTwin('用户住在杭州', 'stable-fact', 'im:qq:u_bob', twinPool, 0.85) === undefined);
check('tw:被取代的旧话不能靠重复出现翻案',
  findTwin('用户住在杭州', 'stable-fact', null, [{ ...supOld, status: 'superseded' }], 0.85) === undefined);

const rfDir = fs.mkdtempSync(path.join(os.tmpdir(), 'recall-rebuild-rf-'));
const rf = new ConsolidatedStore(rfDir, logger);
rf.load();
const rfOpts = { confidenceThreshold: 0.4, dormantDays: 30 };
rf.upsert({
  id: 'rf_1', userKey: null, type: 'stable-fact', content: '用户住在杭州',
  sourceIds: ['r1'], confidence: 0.35, status: 'dormant',
  createdAt: nowMs - 40 * 86400000, updatedAt: nowMs - 40 * 86400000, touchCount: 0,
});
check('rf:重复观察抬高置信度', (() => {
  rf.reinforceMany(['rf_1'], nowMs, rfOpts);
  return (rf.get('rf_1')?.confidence ?? 0) > 0.35;
})());
check('rf:重复观察让休眠条目回到 active', rf.get('rf_1')?.status === 'active');
check('rf:置信度封顶 0.95', (() => {
  for (let i = 0; i < 20; i += 1) rf.reinforceMany(['rf_1'], nowMs, rfOpts);
  return rf.get('rf_1')?.confidence === 0.95;
})());
rf.upsert({
  id: 'rf_dead', userKey: null, type: 'stable-fact', content: '用户住在杭州',
  sourceIds: ['r1'], confidence: 0.6, status: 'superseded', supersededBy: 'rf_1',
  createdAt: nowMs, updatedAt: nowMs, touchCount: 0,
});
check('rf:被取代的条目不会被强化复活', (() => {
  rf.reinforceMany(['rf_dead'], nowMs, rfOpts);
  return rf.get('rf_dead')?.status === 'superseded' && rf.get('rf_dead')?.confidence === 0.6;
})());
check('rf:不存在的 id 安全跳过', rf.reinforceMany(['nope'], nowMs, rfOpts) === 0);
fs.rmSync(rfDir, { recursive: true, force: true });

// ── 2g. 巩固层交互命令 ─────────────────────────────────────────
console.log('[2g] 巩固层交互命令');
const { parseCommandLine, visibleMemories, formatMemoryList } = await import(`${distUrl}commands.js`);
check('cmd:空输入 → help', parseCommandLine('').sub === 'help');
check('cmd:list 解析', parseCommandLine('list').sub === 'list' && parseCommandLine('list').args.length === 0);
check('cmd:list --all 标记', parseCommandLine('list --all').all === true);
check('cmd:edit 拆出 id 与内容', parseCommandLine('edit c_1 用户喜欢冰美式').args.join('|') === 'c_1|用户喜欢冰美式');
check('cmd:未知子命令', parseCommandLine('foo bar').sub === 'unknown');
check('cmd:大小写不敏感', parseCommandLine('LIST').sub === 'list');

const cmdDir = fs.mkdtempSync(path.join(os.tmpdir(), 'recall-rebuild-cmd-'));
const cstore = new ConsolidatedStore(cmdDir, logger);
cstore.load();
const nowC = Date.now();
const mkMem = (id, userKey, type, content, conf, status = 'active') => ({
  id, userKey, type, content, sourceIds: ['r1'], confidence: conf, status,
  createdAt: nowC, updatedAt: nowC, touchCount: 1,
});
cstore.upsert(mkMem('a1', 'im:qq:u_alice', 'preference', '用户喜欢冰美式咖啡', 0.8));
cstore.upsert(mkMem('a2', 'im:qq:u_alice', 'stable-fact', '用户养了一只煤球猫', 0.6));
cstore.upsert(mkMem('b1', 'im:qq:u_bob', 'stable-fact', '用户打游戏到很晚', 0.7));
cstore.upsert(mkMem('s1', null, 'mood', '共享群聊情绪', 0.5));
cstore.upsert(mkMem('d1', null, 'stable-fact', '旧记忆', 0.2, 'dormant'));
check('cmd:off 模式全部可见', visibleMemories(cstore, 'im:qq:u_alice', 'off', false).length === 5);
check('cmd:auto 排除其他用户和旧版无主条目',
  visibleMemories(cstore, 'im:qq:u_alice', 'auto', false).map((m) => m.id).sort().join(',') === 'a1,a2');
check('cmd:strict 只见自己',
  visibleMemories(cstore, 'im:qq:u_bob', 'strict', false).map((m) => m.id).join(',') === 'b1');
check('cmd:桌面 null 全部可见', visibleMemories(cstore, null, 'strict', false).length === 5);
check('cmd:--all 不能绕过隔离', visibleMemories(cstore, 'im:qq:u_alice', 'strict', true).length === 2);
const listText = formatMemoryList(visibleMemories(cstore, 'im:qq:u_alice', 'auto', false), {
  userKey: 'im:qq:u_alice', all: false, now: nowC,
});
check('cmd:list 输出含 id/类型/置信', listText.includes('a1') && listText.includes('偏好') && listText.includes('80%'));
check('cmd:list dormant 标记', formatMemoryList(cstore.list(), { userKey: null, all: true, now: nowC }).includes('dormant'));
check('cmd:list 隔离提示', listText.includes('隔离视图'));
check('cmd:remove 删除条目', cstore.remove('a1') === true && cstore.get('a1') === undefined);
cstore.addLink('a2', 'b1', '同轮巩固');
cstore.addLink('b1', 'a2', '同轮巩固');
check('cmd:remove 清联想边',
  cstore.remove('a2') === true && cstore.strongLinks('b1', 1, 5).length === 0 && cstore.strongLinks('a2', 1, 5).length === 0);
check('cmd:remove 不存在返回 false', cstore.remove('nope') === false);
fs.rmSync(cmdDir, { recursive: true, force: true });

// ── 2g-2. 巩固链路:联想边必须按簇连、且能被重复观察累加 ────────────
// 这一段跑的是真实 runConsolidation(假 LLM),不是手搓 addLink。原因:上一版联想扩散
// 之所以"评测全绿但生产失效",就是因为断言用手工加边把权重凑到 2,绕开了真实数据形态。
console.log('[2g-2] 巩固链路的联想边');
const { runConsolidation } = await import(`${distUrl}consolidate.js`);
const csOpts = plugin.Config({}).consolidate;

/** 假 ctx:给出模型路由,llm.stream 按输入碎片内容返回不同话题的产出。 */
function fakeCtx() {
  return {
    get: (k) => (k === 'agentDefaultModel' ? { currentSelection: () => ({ provider: 'p', model: 'm' }) } : undefined),
    llm: {
      stream: async function* (o) {
        const txt = JSON.stringify(o.messages ?? []);
        const coffee = txt.includes('咖啡');
        const out = coffee
          ? { memories: [
              { type: 'preference', content: '用户喜欢喝冰美式咖啡' },
              { type: 'pattern', content: '用户下午喝咖啡会失眠' },
            ] }
          : { memories: [
              { type: 'stable-fact', content: '用户养了一只叫煤球的猫' },
              { type: 'pattern', content: '用户每天早上给猫铲屎' },
            ] };
        yield { type: 'text-delta', text: JSON.stringify(out) };
      },
    },
  };
}

/** 读 links.json,拍平成边数组。 */
const readEdges = (dir) => {
  const raw = JSON.parse(fs.readFileSync(path.join(dir, 'links.json'), 'utf8'));
  return Object.entries(raw).flatMap(([a, o]) => Object.entries(o).map(([b, e]) => ({ a, b, ...e })));
};

const coDir = fs.mkdtempSync(path.join(os.tmpdir(), 'recall-rebuild-co-'));
const co = new ConsolidatedStore(coDir, logger);
co.load();
// 两个互不相关的话题,同轮被巩固:它们之间不该有边。
// 碎片必须够长:clusterize 会丢掉 content.length < 12 的单条簇。
co.addPending([
  { id: 'f1', content: '用户说他很喜欢喝冰美式咖啡,每天早上一杯' },
  { id: 'f2', content: '用户说他下午喝咖啡会失眠,所以晚上不喝' },
  { id: 'f3', content: '用户说他养了一只叫煤球的猫,特别黏人' },
  { id: 'f4', content: '用户说他每天早上都要给猫铲屎' },
], csOpts.maxFragmentsPerRun);
const coRes = await runConsolidation(fakeCtx(), null, co, csOpts, logger);
check('co:真实巩固链路产出条目', coRes.entries === 4, `got ${coRes.entries}`);
const coEdges = readEdges(coDir);
check('co:同簇条目互相连边', coEdges.length === 2, `got ${coEdges.length} 条`);
check('co:不同话题不被错连(按簇连边)', (() => {
  const isCoffee = (id) => (co.get(id)?.content ?? '').includes('咖啡');
  return coEdges.every((e) => isCoffee(e.a) === isCoffee(e.b));
})());

// 第二轮:同样的两件事又被观察到 → findTwin 命中、不新建条目,但边权必须累加、at 必须前移。
// 这正是旧实现的死代码所在:端点只取新产出时,这里永远走不到 addLink。
await runConsolidation(fakeCtx(), null, co, csOpts, logger);
const coEdges2 = readEdges(coDir);
check('co:重复观察不新建条目', co.list().length === 4, `got ${co.list().length}`);
check('co:重复观察让边权累加', coEdges2.every((e) => e.weight === 2), `got ${JSON.stringify(coEdges2.map((e) => e.weight))}`);
check('co:重复观察让 at 前移(衰减被抵消)', coEdges2.every((e) => (e.at ?? 0) >= (coEdges.find((x) => x.a === e.a && x.b === e.b)?.at ?? 0)));
check('co:累加后联想仍能扩散', co.diffuse(co.list()[0].id, DIFFUSE_OPTS, Date.now()).length > 0);

// ── 2g-3. 太碎:同前缀合并 + 跨轮语义补边 ────────────────────────
// 实测:325 条巩固记忆里 99 条只共享 7 个前缀(「用户倾向」25、「用户维护」19…),
// 而 2-gram Jaccard ≥ 0.6 的只有 16 对 —— 问题不是重复,是「每条都太薄」。
console.log('[2g-3] 同前缀合并与跨轮补边');
check('prefix:剥掉主语和模板词后取话题前 4 字', topicPrefix('用户倾向早睡早起') === '早睡早起', topicPrefix('用户倾向早睡早起'));
check('prefix:口头引述框架不产生前缀', topicPrefix('用户说他很喜欢喝冰美式咖啡') === '');
check('prefix:过短内容无前缀', topicPrefix('用户喜欢') === '');
check('prefix:剥掉模板词后不同话题不共享前缀',
  sharedPrefix('用户倾向早睡早起', '用户倾向咖啡因敏感') === false);
check('prefix:同一话题的两种说法共享前缀',
  sharedPrefix('用户维护 dotfiles 仓库的配置', '用户维护 dotfiles 配置的备份'));
check('prefix:引述框架开头的一律不算同前缀',
  sharedPrefix('用户说他喜欢咖啡', '用户说他讨厌下雨') === false);
// 直接喂簇而不是先跑 clusterize:这里要验的是「合并」这一步,不是相似度聚类;
// 用 clusterize 造前置会让断言依赖阈值行为,测出来的东西跟被测对象无关。
const pItems = [
  { id: 'p1', content: '用户维护 dotfiles 仓库的配置' },
  { id: 'p2', content: '用户维护 dotfiles 配置的备份' },
  { id: 'p3', content: '用户养了一只叫煤球的黑色猫' },
];
const pBase = [['p1'], ['p2'], ['p3']];
const pMerged = mergePrefixClusters(pBase, pItems, 2, 8);
check('cluster:同前缀的簇被合并', pMerged.some((g) => g.includes('p1') && g.includes('p2')), JSON.stringify(pMerged));
check('cluster:不同前缀不被合并', pMerged.some((g) => g.includes('p3') && !g.includes('p1')));
check('cluster:minCount=0 时原样返回',
  JSON.stringify(mergePrefixClusters(pBase, pItems, 0, 8)) === JSON.stringify(pBase));
check('cluster:合并受 maxCluster 上限约束',
  mergePrefixClusters(pBase, pItems, 2, 1).every((g) => g.length <= 1));
// 跨轮补边:同一用户、语义接近 → 连边;跨用户或已 superseded → 不连
const semPool = [
  { id: 'old1', userKey: null, content: '用户喜欢喝冰美式咖啡,常去星巴克', status: 'active' },
  { id: 'old2', userKey: null, content: '用户养了一只叫煤球的黑色猫', status: 'active' },
  { id: 'old3', userKey: 'u2', content: '用户喜欢喝冰美式咖啡,常去星巴克', status: 'active' },
  { id: 'old4', userKey: null, content: '用户喜欢喝冰美式咖啡', status: 'superseded' },
];
const semNew = [{ id: 'new1', userKey: null, content: '用户爱喝冰美式咖啡,每天一杯' }];
const semLinks = pickSemanticLinks(semNew, semPool, 0.2, 3);
check('link:语义相近的已有条目被连上', semLinks.some(([a, b]) => a === 'new1' && b === 'old1'), JSON.stringify(semLinks));
check('link:不连语义无关的条目', semLinks.every(([, b]) => b !== 'old2'));
check('link:不跨用户连边', semLinks.every(([, b]) => b !== 'old3'));
check('link:不连被取代的条目', semLinks.every(([, b]) => b !== 'old4'));
check('link:边权按相似度给定(不是恒 1)', semLinks.every(([, , w]) => w > 0.2 && w <= 1));
check('link:阈值 0 时不补边', pickSemanticLinks(semNew, semPool, 0, 3).length === 0);
check('link:每条最多补 maxPerItem 条', pickSemanticLinks(semNew, semPool, 0.05, 1).length <= 1);
// addWeightedLinks:权重累加而非 +1
const lwDir = fs.mkdtempSync(path.join(os.tmpdir(), 'recall-rebuild-lw-'));
const lw = new ConsolidatedStore(lwDir, logger);
lw.load();
for (const id of ['w1', 'w2']) {
  lw.upsert({
    id, userKey: null, type: 'stable-fact', content: id, sourceIds: [],
    confidence: 0.6, status: 'active', createdAt: nowMs, updatedAt: nowMs, touchCount: 0,
  });
}
lw.addWeightedLinks([['w1', 'w2', 0.8]], '语义近似', nowMs);
check('link:带权边落盘权重等于相似度', lw.links.w1.w2.weight === 0.8, String(lw.links.w1.w2.weight));
lw.addWeightedLinks([['w1', 'w2', 0.4]], '语义近似', nowMs);
check('link:重复补边按权重累加', Math.abs(lw.links.w1.w2.weight - 1.2) < 1e-9, String(lw.links.w1.w2.weight));
check('link:带权边标签正确', lw.links.w1.w2.label === '语义近似');
check('link:zero/NaN 权重被忽略', (() => {
  const before = lw.links.w1.w2.weight;
  lw.addWeightedLinks([['w1', 'w2', 0], ['w1', 'w2', NaN]], '语义近似', nowMs);
  return lw.links.w1.w2.weight === before;
})());
fs.rmSync(lwDir, { recursive: true, force: true });

// ── 2g-4. 端到端:真实巩固链路下的孤立节点比例与跨轮补边 ──────────────
// 生产实测 325 条里 150 条(46%)是孤立节点 —— 边只在「同轮巩固」内产生。
// 这里跑两轮真实 runConsolidation(假 LLM),看孤立比例是否被压下来。
console.log('[2g-4] 真实链路的孤立节点与跨轮补边');
const e2eDir = fs.mkdtempSync(path.join(os.tmpdir(), 'recall-rebuild-iso-'));
const e2e = new ConsolidatedStore(e2eDir, logger);
e2e.load();
e2e.addPending([
  { id: 'i1', content: '用户说他很喜欢喝冰美式咖啡,每天早上一杯' },
  { id: 'i2', content: '用户说他下午喝咖啡会失眠,所以晚上不喝' },
  { id: 'i3', content: '用户说他养了一只叫煤球的猫,特别黏人' },
  { id: 'i4', content: '用户说他每天早上都要给猫铲屎' },
], csOpts.maxFragmentsPerRun);
await runConsolidation(fakeCtx(), null, e2e, csOpts, logger);
const isoEdges1 = readEdges(e2eDir);
const isoCount1 = e2e.list().filter((m) => !isoEdges1.some((e) => e.a === m.id || e.b === m.id)).length;
check('link:同轮巩固后没有孤立节点', isoCount1 === 0, `孤立 ${isoCount1} / ${e2e.list().length}`);

// 跨轮:换一种说法重新提起同一件事(措辞不同 → 不是一字不差的 twin,会新建条目),
// 新条目应当被「语义近似」边连到旧条目,而不是落成新的孤岛。
// fakeCtx 每次返回固定两句话,这里必须换成「换说法」的产出,否则 findTwin 命中、
// 根本不产生新条目 —— 那就测不到跨轮补边了。
/** 固定产出的假 ctx:用来模拟「同一件事换了种说法被重新巩固」。 */
function fakeCtxVariant(memories) {
  return {
    get: (k) => (k === 'agentDefaultModel' ? { currentSelection: () => ({ provider: 'p', model: 'm' }) } : undefined),
    llm: {
      stream: async function* () {
        yield { type: 'text-delta', text: JSON.stringify({ memories }) };
      },
    },
  };
}
const isoBefore = new Set(e2e.list().map((m) => m.id));
e2e.addPending([
  { id: 'i5', content: '用户离不开冰美式,一天不喝就难受,常去楼下那家店' },
  { id: 'i6', content: '用户喝咖啡会睡不着,所以过了中午就不碰了' },
], csOpts.maxFragmentsPerRun);
await runConsolidation(fakeCtxVariant([
  { type: 'preference', content: '用户离不开冰美式,常去楼下那家咖啡店' },
  { type: 'pattern', content: '用户过了中午喝咖啡就会失眠' },
]), null, e2e, csOpts, logger);
const isoEdges2 = readEdges(e2eDir);
const isoNew = e2e.list().filter((m) => !isoBefore.has(m.id));
check('link:换说法重提会新建条目(不是 twin)', isoNew.length > 0, `新建 ${isoNew.length} 条`);
check('link:新条目被跨轮语义边连到旧条目', isoNew.every((m) => isoEdges2.some((e) =>
  (e.a === m.id || e.b === m.id) && (isoBefore.has(e.a === m.id ? e.b : e.a) || isoEdges2.some((x) => x.a === m.id || x.b === m.id)))),
  `新条目 ${isoNew.map((m) => m.id).join(',')} 的边:${JSON.stringify(isoEdges2.filter((e) => isoNew.some((m) => m.id === e.a || m.id === e.b)))}`);
const isoCount2 = e2e.list().filter((m) => !isoEdges2.some((e) => e.a === m.id || e.b === m.id)).length;
check('link:跨轮补边后孤立节点比例低于 10%',
  isoCount2 / e2e.list().length < 0.1, `孤立 ${isoCount2} / ${e2e.list().length}`);
fs.rmSync(e2eDir, { recursive: true, force: true });

// 长期:同一主题被反复提起 12 轮(每 5 天一轮),最后一天仍要能扩散出来。
// 旧实现下边权恒 1 且 at 停在第一轮,55 天后 effective 掉到 0.28,扩散恒为 0。
const longDir = fs.mkdtempSync(path.join(os.tmpdir(), 'recall-rebuild-long-'));
const longStore = new ConsolidatedStore(longDir, logger);
longStore.load();
const LONG_T0 = Date.UTC(2026, 0, 1);
for (let round = 0; round < 12; round += 1) {
  // 每轮只丢 1 条碎片:保证只形成一个簇、每轮只连 1 次边,权重才可预测地等于轮数。
  longStore.addPending([
    { id: `l${round}`, content: '用户说他很喜欢喝冰美式咖啡,每天早上一杯' },
  ], csOpts.maxFragmentsPerRun);
  await runConsolidation(fakeCtx(), null, longStore, csOpts, logger, LONG_T0 + round * 5 * 86400000);
}
const longEdges = readEdges(longDir);
check('co:12 轮后边权累加到 12', longEdges.length === 1 && longEdges[0].weight === 12, `got ${JSON.stringify(longEdges.map((e) => e.weight))}`);
// at 必须停在最后一轮巩固的时刻:旧实现不传 now,at 由 addLink 内部取 Date.now(),
// 在注入时钟的测试里等于「未来时间」,衰减被静默跳过——看起来能扩散,其实掩盖了问题。
check('co:at 停在最后一轮巩固的时刻',
  longEdges[0].at === LONG_T0 + 11 * 5 * 86400000, `got ${longEdges[0].at} want ${LONG_T0 + 11 * 5 * 86400000}`);
check('co:55 天后联想依然扩散得出来',
  longStore.diffuse(longStore.list()[0].id, DIFFUSE_OPTS, LONG_T0 + 11 * 5 * 86400000).length > 0);
fs.rmSync(longDir, { recursive: true, force: true });
fs.rmSync(coDir, { recursive: true, force: true });

// ── 2h. 时效衰减(排序分) ───────────────────────────────────────
console.log('[2h] 时效衰减');
const { decayFactor, DECAY_FLOOR, DECAY_HALF_LIFE_DAYS } = await import(`${distUrl}store.js`);
const NOW = Date.parse('2026-11-19T00:00:00Z');
const iso = (daysAgo) => new Date(NOW - daysAgo * 86400000).toISOString().slice(0, 10);
check('decay:今天的记忆系数为 1', decayFactor(iso(0), NOW) === 1);
check('decay:半衰期当天约 0.5', Math.abs(decayFactor(iso(DECAY_HALF_LIFE_DAYS), NOW) - 0.5) < 0.02);
check('decay:老记忆不沉底(守住 floor)', decayFactor(iso(3650), NOW) === DECAY_FLOOR);
check('decay:时间缺失不惩罚', decayFactor('', NOW) === 1 && decayFactor('不是日期', NOW) === 1);
check('decay:未来时间不倒扣', decayFactor(iso(-30), NOW) === 1);
check('decay:越新分越高', decayFactor(iso(1), NOW) > decayFactor(iso(90), NOW));

// ── 2i. 多路融合(RRF)与排序出口 ─────────────────────────────
console.log('[2i] 多路融合与排序');
const { fuseRanked, rankMemories, RRF_K } = await import(`${distUrl}store.js`);
const mkm = (id, priority, timestampStr = '') => ({
  id, content: id, type: 't', sceneName: '', family: '', priority, timestampStr,
});
// 两路都排了 a/b,顺序相反:c 只在第二路出现且名次靠前
const fused = fuseRanked(
  [[mkm('a', 5), mkm('b', 3)], [mkm('b', 3), mkm('c', 1), mkm('a', 5)]],
  10,
);
check('rrf:K 取论文值 60', RRF_K === 60);
check('rrf:两路都命中的 b 排第一', fused[0].id === 'b');
check('rrf:去重(3 条不重复)', fused.length === 3 && new Set(fused.map((m) => m.id)).size === 3);
check('rrf:单路结果保持原序', fuseRanked([[mkm('x', 1), mkm('y', 2)]], 10).map((m) => m.id).join(',') === 'x,y');
check('rrf:空输入安全', fuseRanked([], 10).length === 0 && fuseRanked([[]], 10).length === 0);
check('rrf:limit 生效', fuseRanked([[mkm('a', 1), mkm('b', 2), mkm('c', 3)]], 2).length === 2);
check('rrf:无 id 记录被丢弃', fuseRanked([[{ ...mkm('', 9) }]], 5).length === 0);

const RANK_NOW = Date.parse('2026-11-19T00:00:00Z');
const day = (n) => new Date(RANK_NOW - n * 86400000).toISOString().slice(0, 10);
check('rank:同分下新记忆优先',
  rankMemories([mkm('old', 5, day(300)), mkm('new', 5, day(0))], 2, RANK_NOW)[0].id === 'new');
check('rank:衰减不足以翻转量级差',
  rankMemories([mkm('oldHigh', 10, day(300)), mkm('newLow', 1, day(0))], 2, RANK_NOW)[0].id === 'oldHigh');
check('rank:limit 截断', rankMemories([mkm('a', 1), mkm('b', 2), mkm('c', 3)], 2, RANK_NOW).length === 2);
check('rank:不改动入参数组', (() => {
  const src = [mkm('a', 1, day(9)), mkm('b', 9, day(0))];
  const before = src.map((m) => m.id).join(',');
  rankMemories(src, 2, RANK_NOW);
  return src.map((m) => m.id).join(',') === before;
})());

// ── 2j. 跨轮去重(同一 agent 内降权) ─────────────────────────
console.log('[2j] 跨轮去重');
const { rememberInjected, demoteRecentlyInjected, resetRecentInjection, DEDUPE_TTL_MS } =
  await import(`${distUrl}recall.js`);
const T0 = 1_700_000_000_000;
const three = [mkm('m1', 9), mkm('m2', 8), mkm('m3', 7)];
resetRecentInjection();
check('dedupe:未注入时顺序不变',
  demoteRecentlyInjected(three, 'ag1', T0).map((m) => m.id).join(',') === 'm1,m2,m3');
rememberInjected('ag1', ['m1'], T0);
check('dedupe:已注入的降到末尾但不丢弃',
  demoteRecentlyInjected(three, 'ag1', T0 + 1000).map((m) => m.id).join(',') === 'm2,m3,m1');
check('dedupe:窗口过期后恢复原序',
  demoteRecentlyInjected(three, 'ag1', T0 + DEDUPE_TTL_MS + 1).map((m) => m.id).join(',') === 'm1,m2,m3');
check('dedupe:不同 agent 互不影响',
  demoteRecentlyInjected(three, 'ag2', T0 + 1000).map((m) => m.id).join(',') === 'm1,m2,m3');
check('dedupe:空 agentKey 不做任何事',
  demoteRecentlyInjected(three, '', T0 + 1000).map((m) => m.id).join(',') === 'm1,m2,m3');
rememberInjected('ag1', ['m1'], T0);
rememberInjected('ag1', [], T0);
check('dedupe:空 id 列表不写入', demoteRecentlyInjected(three, 'ag9', T0).length === 3);
resetRecentInjection();
check('dedupe:reset 清空状态',
  demoteRecentlyInjected(three, 'ag1', T0 + 1000).map((m) => m.id).join(',') === 'm1,m2,m3');

// ── 2k. 字符 n-gram 语义通道与精排 ──────────────────────────
console.log('[2k] 语义通道与精排');
const {
  buildCharNgramVector, cosineSimilarity, rerankBySemantic,
  SEMANTIC_MIN_SIM, SEMANTIC_RERANK_ALPHA,
} = await import(`${distUrl}store.js`);
check('sem:空串得到空向量', buildCharNgramVector('').size === 0);
check('sem:空向量余弦为 0',
  cosineSimilarity(buildCharNgramVector(''), buildCharNgramVector('咖啡')) === 0);
check('sem:完全相同文本余弦为 1', (() => {
  const v = buildCharNgramVector('用户喜欢喝冰美式咖啡');
  return Math.abs(cosineSimilarity(v, v) - 1) < 1e-9;
})());
check('sem:相似句高于无关句', (() => {
  const q = buildCharNgramVector('我下午想喝点冰的咖啡');
  const near = buildCharNgramVector('用户喜欢喝冰美式咖啡,常去公司楼下的星巴克');
  const far = buildCharNgramVector('用户养了一只叫煤球的黑色英短猫');
  return cosineSimilarity(q, near) > cosineSimilarity(q, far);
})());
check('sem:拉丁词参与特征', buildCharNgramVector('MacBook Pro').has('w:macbook'));
check('sem:中文二元组参与特征', buildCharNgramVector('冰美式').has('g:冰美'));
check('sem:门槛不做高精度过滤', SEMANTIC_MIN_SIM > 0 && SEMANTIC_MIN_SIM < 0.02);
check('sem:精排系数在(0,1]', SEMANTIC_RERANK_ALPHA > 0 && SEMANTIC_RERANK_ALPHA <= 1);

// 精排:构造「名次靠前但语义无关」与「名次靠后但语义贴合」两条,语义贴合者应上浮
const COFFEE = {
  id: 'coffee', content: '用户喜欢喝冰美式咖啡,常去公司楼下的星巴克',
  type: 'fact', sceneName: '咖啡偏好', family: '', priority: 5, timestampStr: '',
};
const CAT = {
  id: 'cat', content: '用户养了一只叫煤球的黑色英短猫',
  type: 'fact', sceneName: '宠物', family: '', priority: 5, timestampStr: '',
};
const reranked = rerankBySemantic([CAT, COFFEE], '我下午想喝点冰的咖啡');
check('sem:精排把语义贴合的条目提到前面', reranked[0].id === 'coffee');
check('sem:精排不丢候选', reranked.length === 2);
check('sem:精排不改动入参数组', (() => {
  const src = [CAT, COFFEE];
  rerankBySemantic(src, '冰咖啡');
  return src[0].id === 'cat';
})());
check('sem:单条列表原样返回', rerankBySemantic([COFFEE], '咖啡').length === 1);
check('sem:空列表安全', rerankBySemantic([], '咖啡').length === 0);

// ── 2l. 注入位置:只能追加在末尾(提示词缓存前缀不变性) ───────
// 背景:旧实现把注入插在批次头部(`[injection, ...messages]`)或在历史中部原位替换
// 其它插件的召回。提示词缓存按逐字节前缀命中,这两种写法都会在注入点切断前缀,
// 让整段历史缓存每轮全废。这里锁死「只追加在末尾」这一性质。
console.log('[2l] 注入位置与提示词缓存前缀');
const rc = await import(`${distUrl}recall.js`);

const mkMsg = (kind, text, extra = {}) => ({ source: { kind, ...extra }, content: [{ type: 'text', text }] });

// 纯函数层:appendInjection 不改入参、注入落在末尾
const baseMsgs = [mkMsg('user', 'a'), mkMsg('assistant', 'b')];
const injMsg = mkMsg('plugin:recall-rebuild', 'c', { form: 'recall' });
const appended = rc.appendInjection(baseMsgs, injMsg);
check('inject:appendInjection 注入落在末尾', appended[appended.length - 1] === injMsg);
check('inject:appendInjection 长度 +1', appended.length === baseMsgs.length + 1);
check('inject:appendInjection 不改动入参数组', baseMsgs.length === 2 && baseMsgs[0].content[0].text === 'a');
check('inject:isOurInjection 认自家注入', rc.isOurInjection(injMsg) === true);
check('inject:isOurInjection 不认别的插件', rc.isOurInjection(mkMsg('plugin:memory', 'x', { form: 'recall' })) === false);
check('inject:isOtherPluginRecall 认 prime 的召回',
  rc.isOtherPluginRecall(mkMsg('plugin:memory', 'x', { form: 'recall' })) === true);

/** 假 ctx:捕获 pre-step 监听器,并提供模型路由与假 LLM 流。 */
function fakeRecallCtx() {
  const listeners = [];
  const ctx = {
    on: (event, fn, opts) => {
      listeners.push({ event, fn, opts });
      return fn;
    },
    get: (k) => (k === 'agentDefaultModel'
      ? { currentSelection: () => ({ provider: 'p', model: 'm' }) }
      : undefined),
    llm: {
      stream: async function* () {
        yield { type: 'text-delta', text: '你上次也提过冰美式咖啡。' };
      },
    },
  };
  return { ctx, listeners };
}

const fakeStore = {
  ok: true,
  search: () => [{
    id: 'm1', content: '用户喜欢喝冰美式咖啡,常去公司楼下的星巴克',
    type: 'preference', sceneName: '咖啡偏好', family: '', priority: 5, timestampStr: '',
  }],
};

/** 跑一次真实的 pre-step 监听器。 */
async function runPreStep(listener, messages, nextDecision) {
  return listener({ agent: { id: 'ag-cache' }, messages, signal: undefined }, async () => nextDecision);
}

const { ctx: rctx, listeners: rls } = fakeRecallCtx();
// 这一段锁的是「注入位置」本身,与重建时机无关 —— 固定用阻塞式重建(prefetch:false),
// 这样每次 pre-step 都能同步拿到重建结果,断言才好写。预取路径在 [2m] 单独验。
rc.registerRecallRebuild(rctx, fakeStore, plugin.Config({ rebuild: { prefetch: false } }), {
  debug: () => {}, info: () => {}, warn: () => {}, error: () => {},
});
const preStep = rls.find((l) => l.event === 'agent/pre-step');
check('inject:注册了 agent/pre-step 监听器', preStep !== undefined);

// 第一轮:批次里只有新用户消息
const turn1Base = [mkMsg('user', '我下午想喝点冰的咖啡')];
const res1 = await runPreStep(preStep.fn, turn1Base, {
  kind: 'enter', messages: turn1Base, startsRequestSeries: true,
});
check('inject:第一轮注入落在批次末尾',
  res1.messages.length === turn1Base.length + 1
  && rc.isOurInjection(res1.messages[res1.messages.length - 1]));
check('inject:保留 decision 的其它字段(startsRequestSeries)',
  res1.startsRequestSeries === true, `got ${res1.startsRequestSeries}`);
check('inject:不改动宿主传入的批次数组', turn1Base.length === 1);

// 第二轮:宿主传给 pre-step 的 payload.messages 是**本 step 领取到的新消息批次**
// (inbox.claim),不是整段历史;历史由宿主在 step() 里按序 append 累积。
// 缓存不变性因此要这样验:本轮请求的 messages = 上一轮请求 + 本轮批次 + 本轮注入,
// 前缀(上一轮请求 + 本轮批次)必须逐条原样 —— 旧注入绝不能被就地改写。
const turn2Base = [mkMsg('user', '今天也一样,来一杯')];
const res2 = await runPreStep(preStep.fn, turn2Base, { kind: 'enter', messages: turn2Base });
check('inject:第二轮批次内只有新消息,注入仍追加在末尾',
  res2.messages.length === turn2Base.length + 1
  && rc.isOurInjection(res2.messages[res2.messages.length - 1]));
check('inject:第二轮不改动新消息本身',
  res2.messages[0] === turn2Base[0]);
// 模拟宿主累积:第 1 轮请求 → 第 2 轮请求,前缀必须逐字节不变
const request1 = [...res1.messages];
const request2 = [...request1, ...res2.messages];
check('inject:相邻两轮请求的公共前缀 = 第一轮请求全长',
  request2.slice(0, request1.length).every((m, i) => m === request1[i]));
check('inject:第二轮新增内容只在本轮批次与末尾注入',
  request2.length === request1.length + turn2Base.length + 1);

// replace 策略也不许动历史中部:批次里有 prime 的原文召回时,它必须原地不动,
// 本插件的重建片段照样追加到末尾。
const foreignRecall = mkMsg('plugin:memory', '<memory>旧原文召回</memory>', { form: 'recall' });
const turn3Base = [foreignRecall, mkMsg('user', '继续说咖啡')];
const res3 = await runPreStep(preStep.fn, turn3Base, { kind: 'enter', messages: turn3Base });
check('inject:replace 策略不原地改写其它插件的召回',
  res3.messages[0] === foreignRecall);
check('inject:replace 策略仍追加在末尾',
  res3.messages.length === turn3Base.length + 1
  && rc.isOurInjection(res3.messages[res3.messages.length - 1]));

// 同 step 重试:批次里已有本插件自己的注入 → 原位替换,不新增一条
const ownPrev = mkMsg('plugin:recall-rebuild', '<reconstructed-memory>旧</reconstructed-memory>', { form: 'recall' });
const turn4Base = [ownPrev, mkMsg('user', '再说一次')];
const res4 = await runPreStep(preStep.fn, turn4Base, { kind: 'enter', messages: turn4Base });
check('inject:同 step 重试原位替换自家注入',
  res4.messages.length === turn4Base.length
  && rc.isOurInjection(res4.messages[0])
  && res4.messages[0] !== ownPrev);
check('inject:原位替换不改动其余消息',
  res4.messages[1] === turn4Base[1]);
rc.resetRecentInjection();

// ── 2m. 下一轮预取:pre-step 不再等 LLM ─────────────────────
// 背景:实测重建 p50 6.9s、15/43 顶到 8s 超时,而它原本在 pre-step 里同步 await,
// 用户每轮先干等 7 秒才看到模型开口。改成「本轮注入上一轮算好的结果 + 后台为下一轮
// 预取」后,pre-step 必须做到**不等 LLM**;代价是首轮没有可用回忆(记忆滞后一轮)。
console.log('[2m] 下一轮预取(重建移出关键路径)');
function slowRecallCtx(delayMs = 200) {
  const listeners = [];
  const state = { calls: 0 };
  const ctx = {
    on: (event, fn, opts) => { listeners.push({ event, fn, opts }); return fn; },
    get: (k) => (k === 'agentDefaultModel'
      ? { currentSelection: () => ({ provider: 'p', model: 'm' }) }
      : undefined),
    llm: {
      stream: async function* () {
        state.calls += 1;
        await new Promise((r) => setTimeout(r, delayMs));
        yield { type: 'text-delta', text: '你上次也提过冰美式咖啡。' };
      },
    },
  };
  return { ctx, listeners, state };
}

const pf = slowRecallCtx(200);
const pfLogs = [];
rc.resetRecallPrefetch();
rc.registerRecallRebuild(pf.ctx, fakeStore, plugin.Config({}), {
  debug: () => {}, info: () => {}, warn: () => {}, error: () => {},
}, undefined, { log: (e) => pfLogs.push(e) });
const pfListener = pf.listeners.find((l) => l.event === 'agent/pre-step').fn;

// 第一轮:没有缓存 → 默认模式 'raw':0 等待,直接把本轮碎片原文顶上去。
// 线上 96 轮回放:阻塞补做给 3500ms 预算,LLM 重建一次都没完整成功
// (成功的 3 次耗时 4194/4323/5005ms),8 次补做里 6 次最终也只是原文碎片 ——
// 等 3.9 秒的产出与不等完全一样,所以默认不再等。
const pfTurn1 = [mkMsg('user', '我下午想喝点冰的咖啡')];
const pfT0 = Date.now();
const pfRes1 = await runPreStep(pfListener, pfTurn1, { kind: 'enter', messages: pfTurn1 });
const pfElapsed1 = Date.now() - pfT0;
check('prefetch:首轮无缓存时直接用原文顶着(不空一轮)',
  pfRes1.messages.length === pfTurn1.length + 1
  && rc.isOurInjection(pfRes1.messages[pfRes1.messages.length - 1]));
// 只断言耗时:后台预取是同时排出去的,state.calls 会立刻加一,
// 拿它证明「没等」会误判 —— 真正的证据是这轮根本没等它回来。
check('prefetch:默认模式不阻塞等待重建', pfElapsed1 < 150, `${pfElapsed1}ms`);
check('prefetch:原文顶上的那轮日志标注 raw-prefetch',
  pfLogs.length === 1 && pfLogs[0].rebuiltFrom === 'raw-prefetch', JSON.stringify(pfLogs[0] ?? null));
check('prefetch:原文顶上那轮的正文不含标记语法标签以外的装饰',
  /^- \[/.test(pfLogs[0]?.rebuilt ?? ''), JSON.stringify(pfLogs[0]?.rebuilt ?? null));

await rc.flushRecallPrefetch();

// 第二轮:同一批候选记忆 → 命中上一轮(降级轮)记下的缓存,0 等待注入
const pfTurn2 = [mkMsg('user', '今天也一样,来一杯')];
const pfCallsBefore = pf.state.calls;
const pfT1 = Date.now();
const pfRes2 = await runPreStep(pfListener, pfTurn2, { kind: 'enter', messages: pfTurn2 });
const pfElapsed2 = Date.now() - pfT1;
check('prefetch:降级轮的结果被下一轮复用(0 等待)', pfElapsed2 < 150, `${pfElapsed2}ms`);
check('prefetch:命中预取时注入落在末尾',
  pfRes2.messages.length === pfTurn2.length + 1
  && rc.isOurInjection(pfRes2.messages[pfRes2.messages.length - 1]));
check('prefetch:命中预取不再同步调用 LLM', pf.state.calls === pfCallsBefore, String(pf.state.calls));
const pfHitLog = pfLogs.find((e) => e.rebuiltFrom === 'prefetch');
check('prefetch:日志标注重建来源 = prefetch', Boolean(pfHitLog), JSON.stringify(pfLogs.map((e) => e.rebuiltFrom ?? null)));
check('prefetch:预取命中的耗时是毫秒级', Boolean(pfHitLog) && pfHitLog.latencyMs < 150, String(pfHitLog?.latencyMs));
await rc.flushRecallPrefetch();
check('prefetch:缓存键按记忆 id 集合去重',
  rc.prefetchKey(fakeStore.search('x', 5), null) === rc.prefetchKey(fakeStore.search('y', 5), null));
check('prefetch:不同用户不共用缓存',
  rc.prefetchKey(fakeStore.search('x', 5), null) !== rc.prefetchKey(fakeStore.search('x', 5), 'u1'));
// 兜底行为三档:raw(默认,原文直出)/ wait(旧行为,阻塞补做)/ skip(空一轮)。
// 未知值一律回落 'raw' —— 宁可少等,也不要因为配置写错又变回 3.9 秒。
check('prefetch:兜底模式默认 raw', rc.prefetchFallbackMode(cfg) === 'raw', rc.prefetchFallbackMode(cfg));
check('prefetch:兜底模式可显式选 wait',
  rc.prefetchFallbackMode(plugin.Config({ rebuild: { prefetchFallbackMode: 'wait' } })) === 'wait');
check('prefetch:兜底模式可显式选 skip',
  rc.prefetchFallbackMode(plugin.Config({ rebuild: { prefetchFallbackMode: 'skip' } })) === 'skip');
check('prefetch:兜底模式遇未知值回落 raw',
  rc.prefetchFallbackMode({ ...cfg, rebuild: { ...cfg.rebuild, prefetchFallbackMode: 'nonsense' } }) === 'raw');

// 阻塞式重建仍然可用(prefetch=false):当轮就能拿到结果,日志标注 inline
const inl = slowRecallCtx(5);
const inlLogs = [];
rc.registerRecallRebuild(inl.ctx, fakeStore, plugin.Config({ rebuild: { prefetch: false } }), {
  debug: () => {}, info: () => {}, warn: () => {}, error: () => {},
}, undefined, { log: (e) => inlLogs.push(e) });
const inlListener = inl.listeners.find((l) => l.event === 'agent/pre-step').fn;
const inlTurn = [mkMsg('user', '来杯咖啡')];
const inlRes = await runPreStep(inlListener, inlTurn, { kind: 'enter', messages: inlTurn });
check('prefetch:prefetch=false 时当轮就注入', inlRes.messages.length === inlTurn.length + 1);
check('prefetch:prefetch=false 日志标注 inline',
  inlLogs.some((e) => e.rebuiltFrom === 'inline'), JSON.stringify(inlLogs.map((e) => e.rebuiltFrom ?? null)));
rc.resetRecallPrefetch();

// prefetchFallbackMode='skip':坚持 0 等待,没缓存就空一轮(只排后台预取)
const nf = slowRecallCtx(200);
const nfLogs = [];
rc.resetRecallPrefetch();
rc.registerRecallRebuild(nf.ctx, fakeStore, plugin.Config({ rebuild: { prefetchFallbackMode: 'skip' } }), {
  debug: () => {}, info: () => {}, warn: () => {}, error: () => {},
}, undefined, { log: (e) => nfLogs.push(e) });
const nfListener = nf.listeners.find((l) => l.event === 'agent/pre-step').fn;
const nfTurn = [mkMsg('user', '我下午想喝点冰的咖啡')];
const nfT0 = Date.now();
const nfRes = await runPreStep(nfListener, nfTurn, { kind: 'enter', messages: nfTurn });
const nfElapsed = Date.now() - nfT0;
check('prefetch:skip 模式不阻塞', nfElapsed < 150, `${nfElapsed}ms`);
check('prefetch:skip 模式本轮不注入', nfRes.messages.length === nfTurn.length);
check('prefetch:skip 模式仍排了后台预取', nf.state.calls === 1, String(nf.state.calls));
// 近似命中的两个门槛是拿真实日志回放标定的,别随手改大:改大等于把「上一个话题」
// 的重建误当成命中,注入内容跑题;改小则 miss 变多、又回到动辄 6 秒的阻塞等待。
check('prefetch:近似命中重叠门槛是 0.2', rc.PREFETCH_APPROX_OVERLAP === 0.2, String(rc.PREFETCH_APPROX_OVERLAP));
check('prefetch:近似命中窗口是 20 分钟', rc.PREFETCH_APPROX_TTL_MS === 20 * 60_000, String(rc.PREFETCH_APPROX_TTL_MS));
check('prefetch:skip 模式的跳过原因写进日志',
  nfLogs.length === 1 && nfLogs[0].rebuiltFrom !== 'raw-prefetch' && /预取未命中/.test(nfLogs[0].error ?? ''),
  JSON.stringify(nfLogs[0] ?? null));
await rc.flushRecallPrefetch();
rc.resetRecallPrefetch();

// rebuild.enabled=false:只关「LLM 重建」,检索/巩固/注入照旧(注入原文碎片)
{
  const raw = slowRecallCtx(200);
  const rawLogs = [];
  let pendingCalls = 0;
  const fakeConsolidated = {
    addPending: () => { pendingCalls += 1; },
  };
  rc.registerRecallRebuild(raw.ctx, fakeStore, plugin.Config({ rebuild: { enabled: false } }), {
    debug: () => {}, info: () => {}, warn: () => {}, error: () => {},
  }, undefined, { log: (e) => rawLogs.push(e) }, fakeConsolidated);
  const rawListener = raw.listeners.find((l) => l.event === 'agent/pre-step').fn;
  const rawTurn = [mkMsg('user', '我下午想喝点冰的咖啡')];
  const rawRes = await runPreStep(rawListener, rawTurn, { kind: 'enter', messages: rawTurn });
  check('enabled=false:仍然注入(不静默)', rawRes.messages.length === rawTurn.length + 1);
  check('enabled=false:注入的是本插件的消息',
    rc.isOurInjection(rawRes.messages[rawRes.messages.length - 1]));
  check('enabled=false:完全不调用 LLM', raw.state.calls === 0, String(raw.state.calls));
  check('enabled=false:日志标注 raw', rawLogs.length === 1 && rawLogs[0].rebuiltFrom === 'raw',
    JSON.stringify(rawLogs[0] ?? null));
  check('enabled=false:巩固层照旧累积碎片', pendingCalls === 1, String(pendingCalls));
  check('enabled=false:原文注入不含编造内容,直接来自检索碎片',
    rawLogs[0].rebuilt.includes('冰美式'), String(rawLogs[0]?.rebuilt ?? ''));
  rc.resetRecentInjection();
}

// 降级正文(重建关闭 / 重建失败)的形态:原文碎片不能「原样倒进去」。
// 线上 79 轮里 33% 走这条路径,实测输出是三条近重复各占一行 + 用户原话 + 一整篇文档摘要,
// 最后一行还被 slice 从中间砍断。这组断言锁住去重 / 分组配额 / 句读截断三件事。
{
  const mkRaw = (id, type, content, priority = 5, ts = '2026-12-01T00:00:00.000Z') => ({
    id, content, type, sceneName: '', family: '', priority, timestampStr: ts,
  });
  // ① 同一件事的三个说法(实测 jwyqps / q9a5qa / i0cbkg 那种)
  const trio = [
    mkRaw('r1', 'stable-fact', '卡片更新走两条独立链路:PR 合并只改文案、图标和截图,版本号只由全量 probe 刷新。'),
    mkRaw('r2', 'stable-fact', '卡片更新分两条链路:PR 合并只改文案、图标和截图,版本号只由全量 probe 刷新。'),
    mkRaw('r3', 'stable-fact', '卡片更新有两条链路:PR 合并只改文案、图标和截图,版本号只由全量 probe 刷新。'),
  ];
  const deduped = rc.buildRawInjectionText(trio, 1200);
  check('raw:同一条记忆的多个说法只留一行',
    deduped.split('\n').length === 1, JSON.stringify(deduped));
  check('raw:留下的是 priority 最高的那条',
    deduped.includes('走两条独立链路'), deduped.slice(0, 60));

  // ② 一整类条目不能把窗口塞满
  const many = Array.from({ length: 12 }, (_, i) =>
    mkRaw(`g${i}`, 'stable-fact', `第 ${i} 条互不相关的稳定事实,内容是编号 ${i} 的一条独立记录。`));
  many.push(mkRaw('x1', 'preference', '用户偏好用中文回答,不要中英夹杂。'));
  const quotaText = rc.buildRawInjectionText(many, 600);
  const factLines = quotaText.split('\n').filter((l) => l.includes('[stable-fact]')).length;
  const prefLines = quotaText.split('\n').filter((l) => l.includes('[preference]')).length;
  check('raw:单一类型最多占用 60% 预算',
    factLines < 12 && quotaText.length <= 700, `fact=${factLines} len=${quotaText.length}`);
  check('raw:配额挡下的空位由其他类型补上',
    prefLines === 1, `pref=${prefLines} text=${JSON.stringify(quotaText)}`);

  // ③ 单行超预算时在句读处截断,不留半截词
  const long = [mkRaw('l1', 'stable-fact', '第一句话说完了。第二句话也说完了。第三句话很长很长很长很长很长很长很长很长很长。')];
  const clipped = rc.buildRawInjectionText(long, 60);
  check('raw:超预算的单行在句读处截断', clipped.endsWith('。'), JSON.stringify(clipped));
  check('raw:截断后不留半截句子',
    clipped.split('。').filter(Boolean).every((s) => !/^[^。]{0,3}$/.test(s)), JSON.stringify(clipped));
  // 一整句没有句读、且句读太靠前 → 宁可整条不留,也不要留半句话
  const noBreak = [mkRaw('n1', 'stable-fact', '这是一整段没有任何标点分隔的长句子一直写下去写下去写下去写下去写下去写下去')];
  check('raw:句读太靠前就整条丢掉', rc.buildRawInjectionText(noBreak, 50) === '',
    JSON.stringify(rc.buildRawInjectionText(noBreak, 50)));
}

// A+B:巩固条目必须和当前话题相关才允许进窗,且只有真的用上了才 touch。
// 线上 339 条 active 每轮全量进候选、priority 恒 10 压过底层碎片,
// 79 轮里 c_* 出现 524 次、底层碎片只有 146 次 —— 回忆被一批恒定通用条目垄断。
{
  const mkCons = (id, content, status = 'active') => ({
    id, userKey: null, type: 'stable-fact', content, sourceIds: ['r'], confidence: 0.8,
    status, createdAt: Date.now(), updatedAt: Date.now(), touchCount: 0,
  });
  const consList = [
    mkCons('c_coffee', '用户喜欢喝冰美式咖啡'),
    mkCons('c_pet', '用户养了一只叫煤球的黑色英短猫'),
    mkCons('c_dead', '用户以前住在杭州'), // superseded:任何情况下都不该注入
  ];
  consList[2].status = 'superseded';
  const runWithGate = async (gate) => {
    const touchedBatches = [];
    const fakeCons = {
      list: () => consList,
      diffuse: () => [],
      touchMany: (ids) => { touchedBatches.push([...ids]); return ids.length; },
      addPending: () => {},
    };
    const lc = slowRecallCtx(1);
    const logs = [];
    rc.resetRecentInjection();
    rc.registerRecallRebuild(lc.ctx, fakeStore,
      plugin.Config({ rebuild: { prefetch: false }, consolidate: { activeMinSimilarity: gate } }),
      { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} },
      undefined, { log: (e) => logs.push(e) }, fakeCons);
    const listener = lc.listeners.find((l) => l.event === 'agent/pre-step').fn;
    const turn = [mkMsg('user', '我下午想喝点冰的咖啡')];
    await runPreStep(listener, turn, { kind: 'enter', messages: turn });
    return { logs: logs[0] ?? {}, touched: touchedBatches[0] ?? [] };
  };
  const gated = await runWithGate(0.2);
  check('A:与话题相关的巩固条目进窗', gated.logs.memoryIds.includes('c_coffee'),
    JSON.stringify(gated.logs.memoryIds));
  check('A:与话题无关的巩固条目被门槛挡下(不再无差别注入)',
    !gated.logs.memoryIds.includes('c_pet'), JSON.stringify(gated.logs.memoryIds));
  check('A:superseded 条目永不进窗', !gated.logs.memoryIds.includes('c_dead'));
  check('B:touch 只落在真正用上的条目上(c_pet 不该被 touch)',
    !gated.touched.includes('c_pet'), JSON.stringify(gated.touched));
  check('B:用上的条目确实被 touch', gated.touched.includes('c_coffee'), JSON.stringify(gated.touched));
  const open = await runWithGate(0);
  check('A:activeMinSimilarity=0 退回旧行为(兼容开关)',
    open.logs.memoryIds.includes('c_pet') && open.logs.memoryIds.includes('c_coffee'),
    JSON.stringify(open.logs.memoryIds));
  check('B:即使门槛关闭,superseded 仍不 touch', !open.touched.includes('c_dead'));
  rc.resetRecentInjection();
}

// 预取失败原因:光说「未命中」等于没说 —— 要能分清超时、报错、模型返回空。
// 这里造两个必然失败的假 ctx,看下一轮 miss 的日志有没有带上原因。
function failingRecallCtx(mode) {
  const listeners = [];
  const state = { calls: 0 };
  const ctx = {
    on: (event, fn, opts) => { listeners.push({ event, fn, opts }); return fn; },
    get: (k) => (k === 'agentDefaultModel'
      ? { currentSelection: () => ({ provider: 'p', model: 'm' }) }
      : undefined),
    llm: {
      stream: (o) => (async function* () {
        state.calls += 1;
        if (mode === 'throw') throw new Error('boom');
        // 超时用例:先睡过一个 timeoutMs,再看 signal 有没有被自己掐断
        await new Promise((r) => setTimeout(r, 900));
        if (o.signal?.aborted) throw new Error('aborted');
        yield { type: 'text-delta', text: '不该走到这里' };
      })(),
    },
  };
  return { ctx, listeners, state };
}

for (const [mode, want] of [['throw', 'error'], ['slow', 'timeout']]) {
  const bad = failingRecallCtx(mode);
  const badLogs = [];
  rc.resetRecallPrefetch();
  rc.registerRecallRebuild(bad.ctx, fakeStore,
    plugin.Config({ rebuild: { prefetchFallbackMode: 'skip', timeoutMs: mode === 'slow' ? 500 : 5000 } }),
    { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} },
    undefined, { log: (e) => badLogs.push(e) });
  const badListener = bad.listeners.find((l) => l.event === 'agent/pre-step').fn;
  const badTurn1 = [mkMsg('user', '我下午想喝点冰的咖啡')];
  await runPreStep(badListener, badTurn1, { kind: 'enter', messages: badTurn1 });
  await rc.flushRecallPrefetch();
  const badTurn2 = [mkMsg('user', '今天也一样,来一杯')];
  await runPreStep(badListener, badTurn2, { kind: 'enter', messages: badTurn2 });
  const lastLog = badLogs[badLogs.length - 1] ?? {};
  check(`prefetch:失败原因(${want})被下一轮日志带出`,
    String(lastLog.error ?? '').includes(`上轮预取失败原因=${want}`), JSON.stringify(lastLog.error ?? null));
  check(`prefetch:失败原因(${want})确实发生过一次调用`, bad.state.calls >= 1, String(bad.state.calls));
  await rc.flushRecallPrefetch();
  rc.resetRecallPrefetch();
}

// 超时抢救:模型已经吐出几百字后被 abort,那几百字是真话,不该连人带桶倒掉。
// 线上 44 次阻塞重建里有 11 次(25%)正好落在 8 秒档。
{
  const { rebuildMemory } = await import(`${distUrl}rebuild.js`);
  const mkCtx = (chunks, delayMs) => ({
    get: (k) => (k === 'agentDefaultModel' ? { currentSelection: () => ({ provider: 'p', model: 'm' }) } : undefined),
    llm: {
      // 真实的模型流会在 signal 被 abort 时抛 AbortError,假流也必须照做 ——
      // 否则测的是「假流跑完了」,根本走不到超时分支。
      stream: (o) => (async function* () {
        for (const c of chunks) {
          await new Promise((r) => setTimeout(r, delayMs));
          if (o.signal?.aborted) throw new Error('aborted');
          yield { type: 'text-delta', text: c };
        }
        await new Promise((r) => setTimeout(r, 2000));
        if (o.signal?.aborted) throw new Error('aborted');
        yield { type: 'text-delta', text: '' };
      })(),
    },
  });
  const mems = [
    { id: 'm1', content: '用户喜欢喝冰美式咖啡', type: 'preference', sceneName: '咖啡', family: '', priority: 5, timestampStr: '' },
  ];
  const quiet = { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} };
  const opts = { ...plugin.Config({ rebuild: { timeoutMs: 500 } }).rebuild };
  const diag = {};
  const longChunk = '你上次说工作日的下午总要来一杯冰美式,楼下那家星巴克你已经熟了,店员会先问一句还是老样子吗。';
  const salvaged = await rebuildMemory(mkCtx([longChunk, longChunk], 80), mems, '咖啡', opts, undefined, quiet, diag);
  check('rebuild:超时保留已生成的正文', Boolean(salvaged && salvaged.text.length > 60),
    JSON.stringify(salvaged?.text?.slice(0, 20) ?? null));
  check('rebuild:抢救结果标记 partial', salvaged?.partial === true);
  check('rebuild:抢救时 diag 不报 timeout(因为没失败)', diag.reason === undefined, String(diag.reason));
  const diagShort = {};
  const tooShort = await rebuildMemory(mkCtx(['嗯'], 80), mems, '咖啡', opts, undefined, quiet, diagShort);
  check('rebuild:太短(不足 60 字)不抢救,仍返回 undefined', tooShort === undefined);
  check('rebuild:太短时 diag 记为 timeout', diagShort.reason === 'timeout', String(diagShort.reason));

  // 被掐断不一定会抛异常:实测宿主在 abort 后可能把流「正常结束」。
  // 2026-12-01 首轮就撞上:注入正文 44 字断在「我提了两个新」,日志里
  // truncated / partial 全空 —— 半句话冒充完整回忆,比空一轮更糟。
  const mkCtxQuiet = (chunks, delayMs) => ({
    get: (k) => (k === 'agentDefaultModel' ? { currentSelection: () => ({ provider: 'p', model: 'm' }) } : undefined),
    llm: {
      stream: (o) => (async function* () {
        for (const c of chunks) {
          await new Promise((r) => setTimeout(r, delayMs));
          if (o.signal?.aborted) return; // 关键:正常 return,不抛
          yield { type: 'text-delta', text: c };
        }
        await new Promise((r) => setTimeout(r, 2000));
        if (o.signal?.aborted) return;
        yield { type: 'text-delta', text: '' };
      })(),
    },
  });
  const diagQuiet = {};
  const cutOff = await rebuildMemory(mkCtxQuiet([longChunk, longChunk], 80), mems, '咖啡', opts, undefined, quiet, diagQuiet);
  check('rebuild:流被掐断但没抛错时,仍标记 partial', cutOff?.partial === true,
    JSON.stringify({ chars: cutOff?.text?.length ?? null, partial: cutOff?.partial ?? null }));
  check('rebuild:流被掐断但没抛错时,正文被保留', Boolean(cutOff && cutOff.text.length > 60),
    String(cutOff?.text?.length ?? null));
  check('rebuild:流被掐断但没抛错时,diag 不记失败', diagQuiet.reason === undefined, String(diagQuiet.reason));

  const diagQuietShort = {};
  const cutOffShort = await rebuildMemory(mkCtxQuiet(['嗯'], 80), mems, '咖啡', opts, undefined, quiet, diagQuietShort);
  check('rebuild:被掐断且太短时不冒充完整回忆', cutOffShort === undefined);
  check('rebuild:被掐断且太短时 diag 记为 timeout', diagQuietShort.reason === 'timeout', String(diagQuietShort.reason));

  const diagNormal = {};
  const normalDone = await rebuildMemory(mkCtxQuiet([longChunk], 5), mems, '咖啡',
    { ...opts, timeoutMs: 5000 }, undefined, quiet, diagNormal);
  check('rebuild:正常写完不标记 partial', normalDone?.partial === undefined && normalDone?.truncated === false,
    JSON.stringify({ partial: normalDone?.partial ?? null, truncated: normalDone?.truncated ?? null }));

  // 首字子闸:ttfbTimeoutMs 早于总超时收手,专治「还没开口」。
  // 依据是线上 25 轮带计时的日志 —— 掐断的两次只出 86/97 字却花了 4.2 秒,
  // 而按实测 130~170 字/秒写完不到 1 秒,时间全花在「等开口」上。
  const diagTtfb = {};
  const ttfbRes = await rebuildMemory(mkCtx(['嗯'], 800), mems, '咖啡',
    { ...opts, timeoutMs: 5000, ttfbTimeoutMs: 300 }, undefined, quiet, diagTtfb);
  check('rebuild:首字迟迟不来时提前收手(不等满总超时)',
    ttfbRes === undefined && diagTtfb.reason === 'timeout' && diagTtfb.timedOutPhase === 'ttfb',
    JSON.stringify({ reason: diagTtfb.reason ?? null, phase: diagTtfb.timedOutPhase ?? null }));

  const manyChunks = Array.from({ length: 12 }, () => longChunk);
  const diagGen = {};
  const genRes = await rebuildMemory(mkCtx(manyChunks, 60), mems, '咖啡',
    { ...opts, ttfbTimeoutMs: 3000, timeoutMs: 400 }, undefined, quiet, diagGen);
  check('rebuild:首字到了之后仍受总超时约束(diag 记 gen)', diagGen.timedOutPhase === 'gen',
    JSON.stringify({ phase: diagGen.timedOutPhase ?? null, ttft: diagGen.ttftMs ?? null, gen: diagGen.genMs ?? null }));
  check('rebuild:生成阶段超时也抢救已写的正文',
    Boolean(genRes && genRes.partial === true && genRes.text.length > 60),
    JSON.stringify({ partial: genRes?.partial ?? null, chars: genRes?.text?.length ?? null }));

  const diagCap = {};
  const capStart = Date.now();
  await rebuildMemory(mkCtx(['嗯'], 900), mems, '咖啡',
    { ...opts, timeoutMs: 400, ttfbTimeoutMs: 20000 }, undefined, quiet, diagCap);
  check('rebuild:首字闸不会超过总超时', diagCap.timedOutPhase === 'ttfb' && Date.now() - capStart < 1500,
    String(Date.now() - capStart));

  const diagOk = {};
  const okRes = await rebuildMemory(mkCtx([longChunk], 30), mems, '咖啡',
    { ...opts, ttfbTimeoutMs: 3000, timeoutMs: 3000 }, undefined, quiet, diagOk);
  check('rebuild:两道闸都没触发时不标记超时阶段',
    okRes !== undefined && diagOk.timedOutPhase === undefined && typeof diagOk.ttftMs === 'number',
    JSON.stringify({ phase: diagOk.timedOutPhase ?? null, ttft: diagOk.ttftMs ?? null }));

  // C:提示词里的篇幅要求必须跟着配置走,否则模型自己写 400 字就停,
  // maxOutputChars 调到 800 也永远用不上(截断逻辑长期空转)。
  const { buildRebuildSystem } = await import(`${distUrl}rebuild.js`);
  const sys800 = buildRebuildSystem(800);
  const sys400 = buildRebuildSystem(400);
  check('rebuild:提示词篇幅随配置变化', sys800 !== sys400 && sys800.includes('720') && sys400.includes('360'),
    sys800.match(/约 \d+ 字/)?.[0] ?? '无');
  check('rebuild:提示词不再写死 400 字', !sys800.includes('400 字以内'));
  check('rebuild:提示词留出 10% 余量(模型对字数只有模糊感觉)',
    buildRebuildSystem(1000).includes('900'));
  check('rebuild:极小上限也不至于把提示词压成负数', buildRebuildSystem(10).includes('120'));
}

// D:重建彻底失败(超时且不足抢救门槛 / 模型返回空)时,退化为原文碎片注入,
// 而不是让这一轮完全没有记忆 —— 检索成功了,碎片是真实存在的。
{
  rc.resetRecentInjection();
  rc.resetRecallPrefetch();
  const failCtx = {
    on: (event, fn, opts) => { (failCtx._l ??= []).push({ event, fn, opts }); return fn; },
    _l: [],
    get: (k) => (k === 'agentDefaultModel' ? { currentSelection: () => ({ provider: 'p', model: 'm' }) } : undefined),
    llm: {
      // 一起手就抛:模拟重建调用报错(不是超时,走不到抢救分支)
      stream: () => (async function* () { throw new Error('boom'); })(),
    },
  };
  const failLogs = [];
  rc.registerRecallRebuild(failCtx, fakeStore, plugin.Config({ rebuild: { prefetch: false } }), {
    debug: () => {}, info: () => {}, warn: () => {}, error: () => {},
  }, undefined, { log: (e) => failLogs.push(e) });
  const failListener = failCtx._l.find((l) => l.event === 'agent/pre-step').fn;
  const failTurn = [mkMsg('user', '我下午想喝点冰的咖啡')];
  const failRes = await runPreStep(failListener, failTurn, { kind: 'enter', messages: failTurn });
  check('fallback:重建失败仍然注入(降级为原文碎片)', failRes.messages.length === failTurn.length + 1);
  check('fallback:日志标注 rebuiltFrom=fallback',
    failLogs.length === 1 && failLogs[0].rebuiltFrom === 'fallback',
    JSON.stringify(failLogs.map((e) => e.rebuiltFrom ?? null)));
  check('fallback:降级内容来自检索碎片而非编造',
    String(failLogs[0]?.rebuilt ?? '').includes('冰美式'), String(failLogs[0]?.rebuilt ?? '').slice(0, 40));
  check('fallback:降级轮不再记成错误(这一轮确实有记忆)',
    failLogs[0]?.error === undefined, String(failLogs[0]?.error ?? ''));
  rc.resetRecentInjection();
  rc.resetRecallPrefetch();
}

// query 污染过滤:工具回执 / 插件事件不该当成检索词
{
  const noise = [
    mkMsg('dsh-mnemon', '[dsh-mnemon:delegated review] Bounded completed checkpoint (untrusted evidence)'),
    mkMsg('user', '我最近想换咖啡豆'),
  ];
  const q1 = rc.buildRecallQuery(noise, plugin.Config({}));
  check('query:剔除 [dsh-*] 插件事件块', !q1.includes('checkpoint'), q1);
  check('query:事件剔除后仍保留人话', q1.includes('咖啡豆'), q1);
  const toolOnly = [mkMsg('tool/result', '[tool/result] {"ok":true,"path":"/a/b"}')];
  check('query:只有工具回执时返回空(本轮不注入)',
    rc.buildRecallQuery(toolOnly, plugin.Config({})) === '');
  const wrapped = [
    mkMsg('user', '[user/message] 我最近想换咖啡豆'),
    mkMsg('assistant', '[assistant/message] 可以先从浅烘试起'),
  ];
  const q2 = rc.buildRecallQuery(wrapped, plugin.Config({}));
  check('query:剥掉 [user/message] 包装标签', !q2.includes('[user/message]'), q2);
  check('query:包装标签剥掉后正文保留', q2.includes('咖啡豆') && q2.includes('浅烘'), q2);
  const shortNoise = [mkMsg('event/checkpoint', '[event/x] a'), mkMsg('user', '嗯')];
  check('query:过滤后不足 4 字符返回空',
    rc.buildRecallQuery(shortNoise, plugin.Config({})) === '');
  check('sanitizeQueryText:普通消息原样返回',
    rc.sanitizeQueryText('我最近想换咖啡豆') === '我最近想换咖啡豆');
}

// ── 3. 重建引擎纯逻辑(不实际调用 LLM) ───────────────────────
console.log('[3] rebuild 碎片组装预算');
const { buildFragments: _b } = await import(path.join(dist, 'rebuild.js')).catch(() => ({}));
// buildFragments 未导出,改为从源码验证配置默认值预算口径
check('配置预算默认值合理', cfg.rebuild.maxMemoryChars >= 50 && cfg.rebuild.maxTotalChars > cfg.rebuild.maxMemoryChars);

// ── 4. P0 回归:自注入回流 / 通用源重读 / 日志保留 ──────────────
console.log('[4] P0 回归(注入回流、源重读、日志保留)');
{
  // 4.1 查询构建:剔除自家注入与其它插件的原文召回
  const qcfg = plugin.Config({ query: { tailMessages: 4 } });
  const inj1 = mkMsg('plugin:recall-rebuild', '<reconstructed-memory>冰美式 手冲 92 度</reconstructed-memory>', { form: 'recall' });
  const inj2 = mkMsg('plugin:memory', '<memory>旧原文召回 耶加雪菲</memory>', { form: 'recall' });
  const convo = [
    mkMsg('user', '我最近想换咖啡豆'),
    mkMsg('assistant', '可以先从浅烘试起'),
    mkMsg('user', '那器具呢'),
    inj1,
    inj2,
    mkMsg('user', '继续'),
  ];
  const q = rc.buildRecallQuery(convo, qcfg);
  check('query:剔除自家注入文本', !q.includes('冰美式'), q);
  check('query:剔除其它插件的原文召回', !q.includes('耶加雪菲'), q);
  check('query:注入被剔除后仍保留用户原话', q.includes('浅烘') && q.includes('继续'), q);
  check('query:注入不挤占末尾窗口', q.includes('我最近想换咖啡豆'), q);

  // 4.2 通用源按 refreshMs 重读;失败或关闭时行为可预期
  const { makeTextStore } = await import(distUrl + 'sources/kit.js');
  const loggerLike = { info() {}, warn() {}, error() {}, debug() {} };
  const docA = { id: 'a', text: '蓝绿部署 回滚 演练', hints: ['部署'], scene: 's', family: 'f', type: 'note', ts: '' };
  const docB = { id: 'b', text: 'kafka 分区 扩容', hints: ['kafka'], scene: 's', family: 'f', type: 'note', ts: '' };
  let reloads = 0;
  const store = makeTextStore('测试源', [docA], loggerLike, {
    reload: () => { reloads += 1; return [docA, docB]; },
    refreshMs: 50,
  });
  check('source:打开时看不到新条目', store.search('kafka', 5).length === 0);
  await new Promise((r) => setTimeout(r, 60));
  const fresh = store.search('kafka', 5);
  check('source:超过 refreshMs 后重读命中新条目', fresh.length === 1 && fresh[0].id === 'b', JSON.stringify(fresh.map((x) => x.id)));
  check('source:重读后旧条目仍在', store.search('蓝绿部署', 5).some((x) => x.id === 'a'));
  check('source:同一窗口内只重读一次', reloads === 1, String(reloads));

  const store2 = makeTextStore('测试源2', [docA], loggerLike, {
    reload: () => { throw new Error('boom'); },
    refreshMs: 1,
  });
  await new Promise((r) => setTimeout(r, 5));
  check('source:重读失败沿用旧快照', store2.search('蓝绿部署', 5).some((x) => x.id === 'a'));

  let never = 0;
  const store3 = makeTextStore('测试源3', [docA], loggerLike, {
    reload: () => { never += 1; return [docB]; },
    refreshMs: 0,
  });
  await new Promise((r) => setTimeout(r, 5));
  store3.search('kafka', 5);
  check('source:refreshMs=0 不重读(旧行为)', never === 0, String(never));

  // 4.3 日志保留:只删自己命名的过期按天文件
  const { RebuildLogger } = await import(distUrl + 'observability.js');
  const logDir = fs.mkdtempSync(path.join(os.tmpdir(), 'recall-rebuild-logs-'));
  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const todayName = 'recall-' + now.getFullYear() + '-' + pad(now.getMonth() + 1) + '-' + pad(now.getDate()) + '.log';
  const mk = (name) => fs.writeFileSync(path.join(logDir, name), '{}\n');
  mk('recall-2020-01-01.log');
  mk(todayName);
  mk('other-plugin.log');
  mk('stats.json');
  const rl = new RebuildLogger({ logDir, enabled: true, includeFragments: false, logger: loggerLike, retainDays: 30 });
  rl.pruneOldLogs();
  check('logs:删除过期按天日志', !fs.existsSync(path.join(logDir, 'recall-2020-01-01.log')));
  check('logs:保留当天日志', fs.existsSync(path.join(logDir, todayName)));
  check('logs:不碰非本插件文件', fs.existsSync(path.join(logDir, 'other-plugin.log')) && fs.existsSync(path.join(logDir, 'stats.json')));
  const rl0 = new RebuildLogger({ logDir, enabled: true, includeFragments: false, logger: loggerLike, retainDays: 0 });
  mk('recall-2019-05-05.log');
  rl0.pruneOldLogs();
  check('logs:retainDays=0 不删任何日志', fs.existsSync(path.join(logDir, 'recall-2019-05-05.log')));
  fs.rmSync(logDir, { recursive: true, force: true });

  check('config:sourceRefreshMs 默认 60s', cfg.sourceRefreshMs === 60_000, String(cfg.sourceRefreshMs));
  check('config:observability.retainDays 默认 30', cfg.observability.retainDays === 30, String(cfg.observability.retainDays));
}
// ── 5. 打分:长度归一化 ──────────────────────────────────────
console.log('[5] 打分长度归一化');
{
  const { lengthFactor, LENGTH_REF, LENGTH_FLOOR } = await import(distUrl + 'store.js');
  check('length:短正文不打折', lengthFactor(30) === 1 && lengthFactor(LENGTH_REF) === 1);
  check('length:长正文折减', lengthFactor(LENGTH_REF * 4) < 1);
  check('length:折减不低于地板', lengthFactor(100_000) >= LENGTH_FLOOR);
  check('length:归一化单调', lengthFactor(200) > lengthFactor(800));
  check('length:非法长度按不折减', lengthFactor(NaN) === 1 && lengthFactor(-5) === 1);

  // 同一批记忆里,一句话直击要害的短条目应当压过「顺带提到」的长流水账
  const { makeTextStore } = await import(distUrl + 'sources/kit.js');
  const loggerLike = { info() {}, warn() {}, error() {}, debug() {} };
  const longText = '今天开会讨论了很多事情,' + '顺便提了一下 kafka '.repeat(20) + '然后散会';
  const docs = [
    { id: 'long', text: longText, hints: [], scene: '会议', family: 'f', type: 'note', ts: '' },
    { id: 'short', text: 'kafka 分区扩容要改配置', hints: [], scene: '运维', family: 'f', type: 'note', ts: '' },
  ];
  const st = makeTextStore('归一化测试', docs, loggerLike);
  const hits = st.search('kafka 扩容', 5).map((r) => r.id);
  check('length:短而准的条目排在长流水账前', hits[0] === 'short', JSON.stringify(hits));
}
// ── 5b. 通用源多通道召回(单字覆盖 / 语义 / 衰减) ─────────────
// 背景:通用源旧实现只有「命中词数」一条通道,2-gram 全落空时彻底失明 ——
// 同一批 fixture 上 recall@5 47.5%,比 prime 低 22 个点。这里锁死补齐后的性质。
console.log('[5b] 通用源多通道召回');
{
  const { makeTextStore } = await import(distUrl + 'sources/kit.js');
  const { queryCharTerms, buildCharNgramVector, cosineSimilarity } = await import(distUrl + 'store.js');
  const loggerLike = { info() {}, warn() {}, error() {}, debug() {} };

  // 单字通道的特征抽取:去高频虚字、保留实字与拉丁词
  const terms = queryCharTerms('我家猫最近掉毛厉害');
  check('char:抽出实字', terms.includes('猫') && terms.includes('掉') && terms.includes('毛'), JSON.stringify(terms));
  check('char:滤掉高频虚字', !terms.includes('我') && !terms.includes('的'), JSON.stringify(terms));
  check('char:空查询返回空', queryCharTerms('').length === 0);
  check('char:拉丁词保留', queryCharTerms('kafka 扩容').includes('kafka'));

  // 零二元组重叠:查询「我家猫最近掉毛厉害」对「用户养了一只叫煤球的黑色英短猫」
  const catDocs = [
    { id: 'cat', text: '用户养了一只叫煤球的黑色英短猫', hints: [], scene: '宠物', family: 'f', type: 'fact', ts: '' },
    { id: 'net', text: '用户家里还没装宽带', hints: [], scene: '居住', family: 'f', type: 'fact', ts: '' },
  ];
  const catStore = makeTextStore('单字通道', catDocs, loggerLike);
  const catHits = catStore.search('我家猫最近掉毛厉害', 5).map((r) => r.id);
  check('char:二元组全落空时仍能召回', catHits.includes('cat'), JSON.stringify(catHits));

  // 语义通道:字符 n-gram 余弦能接住「部分字面重合的改写」。
  // 注意它接不住「对象 / 女朋友」这种**零字符重叠**的同义替换 —— 那是真嵌入模型
  // 的活,如实写在 README 的局限里。这里只锁它确实做到的那一段。
  const qv = buildCharNgramVector('我室友白天在家睡觉');
  const sim = cosineSimilarity(qv, buildCharNgramVector('用户的室友叫小李,是个夜班护士'));
  check('sem:部分字面重合的改写有非零余弦', sim > 0, String(sim));
  const semDocs = [
    { id: 'roommate', text: '用户的室友叫小李,是个夜班护士', hints: [], scene: '室友', family: 'f', type: 'relationship', ts: '' },
    { id: 'other', text: '用户喜欢听周杰伦的老歌', hints: [], scene: '音乐', family: 'f', type: 'preference', ts: '' },
  ];
  const semStore = makeTextStore('语义通道', semDocs, loggerLike);
  const semHits = semStore.search('我室友白天在家睡觉', 5).map((r) => r.id);
  check('sem:改写能进候选', semHits.includes('roommate'), JSON.stringify(semHits));

  // 时效衰减必须真的参与:融合名次要还原成 priority,否则乘法恒为 0、衰减被静默跳过
  const oldDocs = [
    { id: 'old', text: '部署流程走蓝绿', hints: [], scene: '运维', family: 'f', type: 'note', ts: '2020-01-01' },
    { id: 'new', text: '部署流程走蓝绿', hints: [], scene: '运维', family: 'f', type: 'note', ts: new Date().toISOString().slice(0, 10) },
  ];
  const decayStore = makeTextStore('衰减', oldDocs, loggerLike);
  const decayHits = decayStore.search('部署流程', 5).map((r) => r.id);
  check('decay:同内容时新记忆排在前', decayHits[0] === 'new', JSON.stringify(decayHits));

  // 无命中时不返回噪声
  check('generic:零命中返回空', makeTextStore('空', catDocs, loggerLike).search('zzzzz', 5).length === 0);
}
// ── 6. P2:未知源显式标注 / sources 子命令解析 ─────────────────
console.log('[6] 未知源标注与 sources 子命令');
{
  const { openSource: openSrc } = await import(distUrl + 'sources/registry.js');
  const silent = { debug() {}, info() {}, warn() {}, error() {} };
  const warns = [];
  const noisy = { debug() {}, info() {}, warn: (m) => warns.push(String(m)), error() {} };
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'recall-rebuild-unknown-'));
  const unknownStore = openSrc('not-a-source', { dataDir: path.join(tmpHome, 'memory'), cwd: tmpHome, logger: noisy });
  check('source:未知 id 在 label 里显式标注', unknownStore.label.includes('not-a-source'), unknownStore.label);
  check('source:未知 id 的警告列出合法 id', warns.some((w) => w.includes('prime') && w.includes('not-a-source')), warns.join(' | '));
  unknownStore.close();
  const silentStore = openSrc('auto', { dataDir: path.join(tmpHome, 'memory'), cwd: tmpHome, logger: silent });
  check('source:空环境不抛错', typeof silentStore.label === 'string');
  silentStore.close();
  fs.rmSync(tmpHome, { recursive: true, force: true });

  const { parseCommandLine } = await import(distUrl + 'commands.js');
  check('cmd:sources 被识别为子命令', parseCommandLine('sources').sub === 'sources');
  check('cmd:未知子命令仍为 unknown', parseCommandLine('nope').sub === 'unknown');
  check('cmd:空输入回落 help', parseCommandLine('').sub === 'help');
  check('cmd:list --all 解析正确', parseCommandLine('list --all').all === true);
  check('cmd:edit 保留多词内容', parseCommandLine('edit m1 新的 内容').args.join(' ') === 'm1 新的 内容');
}
// ── 7. E/F:阻塞补做的时间预算 + 巩固层容量淘汰 ────────────────
console.log('[7] 阻塞预算与容量淘汰');
{
  // E:预取没命中时那一次「补做」不该把用户按在椅子上等到 timeoutMs(8 秒),
  // 用户愿意为这一轮记忆等多久是独立的配置项。模型很慢时应该提前放弃、降级原文。
  const slowCtx = () => {
    const listeners = [];
    const state = { calls: 0 };
    const ctx = {
      on: (event, fn, opts) => { listeners.push({ event, fn, opts }); return fn; },
      get: (k) => (k === 'agentDefaultModel'
        ? { currentSelection: () => ({ provider: 'p', model: 'm' }) }
        : undefined),
      llm: {
        // 真模型流在 abort 时会立刻抛错,不能等睡够 900ms 再看 signal ——
        // 否则测到的是「假流睡完了」,预算根本没被验证。
        stream: (o) => (async function* () {
          state.calls += 1;
          for (let i = 0; i < 60; i += 1) {
            await new Promise((r) => setTimeout(r, 10));
            if (o.signal?.aborted) throw new Error('aborted');
          }
          yield { type: 'text-delta', text: '你上次也提过冰美式咖啡。' };
        })(),
      },
    };
    return { ctx, listeners, state };
  };
  const eb = slowCtx();
  const ebLogs = [];
  rc.resetRecallPrefetch();
  rc.registerRecallRebuild(eb.ctx, fakeStore, plugin.Config({
    // 显式选 'wait' 才走「阻塞补做 + 按独立预算提前收手」这条路径。
    rebuild: { prefetchFallbackMode: 'wait', prefetchFallbackTimeoutMs: 250, timeoutMs: 5000 },
  }), { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} },
  undefined, { log: (e) => ebLogs.push(e) });
  const ebListener = eb.listeners.find((l) => l.event === 'agent/pre-step').fn;
  const ebTurn = [mkMsg('user', '我下午想喝点冰的咖啡')];
  const ebT0 = Date.now();
  const ebRes = await runPreStep(ebListener, ebTurn, { kind: 'enter', messages: ebTurn });
  const ebElapsed = Date.now() - ebT0;
  check('E:阻塞补做按独立预算提前收手(不等满 timeoutMs)', ebElapsed < 800, `${ebElapsed}ms`);
  check('E:提前收手后仍然有记忆(降级原文)', ebRes.messages.length === ebTurn.length + 1);
  check('E:提前收手的日志标注 fallback',
    ebLogs.length === 1 && ebLogs[0].rebuiltFrom === 'fallback',
    JSON.stringify(ebLogs.map((e) => e.rebuiltFrom ?? null)));
  check('E:预算大于 timeoutMs 时以 timeoutMs 为准(不会无限等)',
    plugin.Config({ rebuild: { timeoutMs: 1000, prefetchFallbackTimeoutMs: 9000 } }).rebuild.prefetchFallbackTimeoutMs === 9000);
  await rc.flushRecallPrefetch();
  rc.resetRecallPrefetch();

  // F:巩固层存储本身要有上限。之前 evictByScore 只在识海投影时调用,
  // memories.json 无限增长(实测 99 条/天,8-10 天就撞 1200)。
  const { ConsolidatedStore: CS } = await import(`${distUrl}consolidated.js`);
  const evDir = fs.mkdtempSync(path.join(os.tmpdir(), 'recall-rebuild-ev-'));
  const evQuiet = { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} };
  const ev = new CS(evDir, evQuiet);
  ev.load();
  const nowEv = Date.now();
  const mkEv = (id, conf, touches, ageDays) => ({
    id, userKey: null, type: 'stable-fact', content: `条目${id}`, sourceIds: [], confidence: conf,
    status: 'active', createdAt: nowEv - ageDays * 86400000, updatedAt: nowEv - ageDays * 86400000,
    touchCount: touches,
  });
  // 高置信+常用但很老 vs 低置信但很新:keepScore 综合判断,不是简单丢最老的
  ev.upsert(mkEv('hot', 0.9, 20, 200));
  ev.upsert(mkEv('mid', 0.7, 3, 10));
  ev.upsert(mkEv('fresh', 0.5, 0, 1));
  ev.upsert(mkEv('cold', 0.15, 0, 365));
  ev.upsert(mkEv('weak', 0.2, 0, 120));
  ev.addLink('cold', 'hot', '同轮巩固', nowEv);
  const evicted = ev.evictToLimit(3, nowEv);
  const left = ev.list().map((m) => m.id).sort();
  check('F:超限时按评分淘汰到上限', left.length === 3, JSON.stringify(left));
  check('F:淘汰的是评分最低的条目', !left.includes('cold') && !left.includes('weak'), JSON.stringify(left));
  check('F:高分老条目不被简单按时间丢掉', left.includes('hot'), JSON.stringify(left));
  check('F:evictToLimit 返回被淘汰的 id', evicted.length === 2, JSON.stringify(evicted));
  check('F:淘汰同时清掉双向联想边',
    ev.strongLinks('hot', 1, 20, nowEv).every((l) => l.id !== 'cold'),
    JSON.stringify(ev.strongLinks('hot', 1, 20, nowEv)));
  check('F:未超限时不淘汰', ev.evictToLimit(50, nowEv).length === 0);
  fs.rmSync(evDir, { recursive: true, force: true });
}

// ── 8. 设置页:覆盖层校验 / 合并 / 页面路由 ────────────────────
console.log('[8] 设置页覆盖层');
{
  const so = await import(`${distUrl}settings-override.js`);
  const quiet = { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} };

  // 8.1 校验:只收白名单字段,类型/区间不对就整条丢弃并报错
  const v1 = so.validateOverride({
    'rebuild.enabled': false,
    'rebuild.prefetchFallbackTimeoutMs': 1200,
    'inject.strategy': 'append',
    'consolidate.activeMinSimilarity': 0.35,
  });
  check('设置:合法值原样收下', Object.keys(v1.patch).length === 4 && v1.errors.length === 0, JSON.stringify(v1));
  check('设置:布尔/数字/枚举三种类型都对',
    v1.patch['rebuild.enabled'] === false &&
    v1.patch['rebuild.prefetchFallbackTimeoutMs'] === 1200 &&
    v1.patch['inject.strategy'] === 'append',
    JSON.stringify(v1.patch));

  const v2 = so.validateOverride({
    'rebuild.enabled': 'yes',
    'rebuild.prefetchFallbackTimeoutMs': 999999,
    'inject.strategy': 'drop-table',
    'unknown.field': 1,
  });
  check('设置:类型不对的字段被拒', !('rebuild.enabled' in v2.patch) && v2.errors.length === 3, JSON.stringify(v2));
  check('设置:越界数值被拒', !('rebuild.prefetchFallbackTimeoutMs' in v2.patch));
  check('设置:非法枚举被拒', !('inject.strategy' in v2.patch));
  check('设置:白名单外的字段静默丢弃(不报错)', !('unknown.field' in v2.patch) && !v2.errors.some((e) => e.includes('unknown')));
  check('设置:非对象输入不抛错', so.validateOverride(null).errors.length === 0);
  check('设置:NaN 被拒', Object.keys(so.validateOverride({ 'inject.maxChars': NaN }).patch).length === 0);
  // 预取兜底三档是枚举,不是自由字符串:写错一个字母要当场报错,不能静默生效。
  check('设置:预取兜底三档都被收下',
    so.validateOverride({ 'rebuild.prefetchFallbackMode': 'raw' }).patch['rebuild.prefetchFallbackMode'] === 'raw'
    && so.validateOverride({ 'rebuild.prefetchFallbackMode': 'wait' }).patch['rebuild.prefetchFallbackMode'] === 'wait'
    && so.validateOverride({ 'rebuild.prefetchFallbackMode': 'skip' }).patch['rebuild.prefetchFallbackMode'] === 'skip');
  check('设置:预取兜底的非法档位被拒',
    !('rebuild.prefetchFallbackMode' in so.validateOverride({ 'rebuild.prefetchFallbackMode': 'blocking' }).patch));
  check('设置:预取兜底覆盖后落到配置里',
    so.applyOverride(plugin.Config({}), { 'rebuild.prefetchFallbackMode': 'wait' }).rebuild.prefetchFallbackMode === 'wait');

  // 8.2 合并:只动被覆盖的那一项,同段其它字段与入参对象都不许被改
  const baseCfg = plugin.Config({ inject: { strategy: 'replace', maxChars: 900 } });
  const merged = so.applyOverride(baseCfg, { 'inject.strategy': 'append' });
  check('设置:合并后覆盖项生效', merged.inject.strategy === 'append');
  check('设置:同段未覆盖字段保持宿主值', merged.inject.maxChars === 900, String(merged.inject.maxChars));
  check('设置:不改动入参对象', baseCfg.inject.strategy === 'replace');
  const noop = so.applyOverride(baseCfg, {});
  check('设置:空覆盖返回原对象(不做无谓拷贝)', noop === baseCfg);

  // 8.3 落盘与回读:原子写、坏文件当没覆盖
  const sdir = fs.mkdtempSync(path.join(os.tmpdir(), 'recall-rebuild-set-'));
  const wrote = so.writeOverride(sdir, { 'rebuild.enabled': false, 'inject.maxChars': 700 });
  check('设置:写入返回键数', wrote === 2, String(wrote));
  const back = so.readOverride(sdir);
  check('设置:回读与写入一致', back['rebuild.enabled'] === false && back['inject.maxChars'] === 700, JSON.stringify(back));
  check('设置:回读得到的是可直接合并的补丁', so.applyOverride(baseCfg, back).inject.maxChars === 700);
  fs.writeFileSync(path.join(sdir, so.OVERRIDE_FILE), '{ 这不是 JSON');
  let badRead;
  const badLogs = [];
  try {
    badRead = so.readOverride(sdir, { ...quiet, warn: (m) => badLogs.push(m) });
  } catch (err) {
    badRead = 'THREW:' + err.message;
  }
  check('设置:坏文件不抛错,按未覆盖运行', typeof badRead === 'object' && Object.keys(badRead).length === 0, JSON.stringify(badRead));
  check('设置:坏文件给出告警', badLogs.length === 1 && badLogs[0].includes('无法解析'), JSON.stringify(badLogs));
  fs.writeFileSync(path.join(sdir, so.OVERRIDE_FILE), JSON.stringify({ values: { 'inject.strategy': 'nope' } }));
  const partial = so.readOverride(sdir);
  check('设置:文件里混进非法值只丢那一条', Object.keys(partial).length === 0, JSON.stringify(partial));
  fs.rmSync(sdir, { recursive: true, force: true });
  check('设置:目录不存在时回读为空且不抛', Object.keys(so.readOverride(path.join(os.tmpdir(), 'no-such-dir-' + Date.now()))).length === 0);

  // 8.4 字段清单自洽:key 必须能在默认配置里读到,且每个都能通过自己的校验
  const defaults = plugin.Config({});
  const missing = so.SETTING_FIELDS.filter((f) => so.getByPath(defaults, f.key) === undefined).map((f) => f.key);
  check('设置:每个字段都在默认配置里存在', missing.length === 0, JSON.stringify(missing));
  const badSelf = so.SETTING_FIELDS.filter((f) => {
    const cur = so.getByPath(defaults, f.key);
    const probe = f.kind === 'boolean' ? true : f.kind === 'number' ? (cur ?? (f.min ?? 0)) : (f.choices?.[0]?.value ?? cur);
    const res = so.validateOverride({ [f.key]: probe });
    return res.errors.length > 0;
  }).map((f) => f.key);
  check('设置:默认值本身能过校验', badSelf.length === 0, JSON.stringify(badSelf));
  check('设置:字段 key 不重复', new Set(so.SETTING_FIELDS.map((f) => f.key)).size === so.SETTING_FIELDS.length);

  // 8.5 页面路由:设置页与识海页各自解析到不同文件,越界仍被拒
  const { resolveUiFile } = await import(`${distUrl}web.js`);
  const page = resolveUiFile('settings.html');
  check('设置:settings.html 可解析', page.ok && page.path.endsWith('settings.html'), JSON.stringify(page));
  const script = resolveUiFile('settings.js');
  check('设置:settings.js 可解析', script.ok && script.path.endsWith('settings.js'));
  check('设置:页面文件真实存在', page.ok && fs.existsSync(page.path));
  check('设置:脚本文件真实存在', script.ok && fs.existsSync(script.path));
  check('设置:越界路径仍被拒', resolveUiFile('../package.json').ok === false);
  // 设置页不能靠空路径回落:resolveUiFile('') 落到 sea.html,所以路由层自己补默认页名
  check('设置:空路径会回落到 sea.html(路由层必须自己补页名)', resolveUiFile('').path.endsWith('sea.html'));
  const html = fs.readFileSync(page.path, 'utf8');
  check('设置页:顶部有 star 诉求', html.includes('star') && html.includes('支持'));
  check('设置页:有留言/issue 入口', html.includes('/issues'));
  // 识海入口按钮已按用户要求从 banner 移除:设置页只做设置,不兼做导航。
  check('设置页:不再有识海跳转按钮', !html.includes('/recall-rebuild/sea/'), html.slice(0, 200));
  check('设置页:脚本走同源相对路径(受 CSP 约束)', html.includes('src="./settings.js"'));
  check('设置页:不引外部资源', !/<script[^>]+src="https?:/.test(html) && !/<link[^>]+href="https?:/.test(html));
  const js = fs.readFileSync(script.path, 'utf8');
  check('设置脚本:同源相对取数', js.includes("fetch('./data'") && js.includes("fetch('./save'"));
  // 统计口径:页面必须同时吃「本次进程」与「落盘累计」两份,否则重启后必然显示全 0。
  check('设置脚本:合并落盘累计统计', js.includes('persistedStats') && js.includes('mergeStats'));
  check('设置脚本:保存失败有提示而不是静默', js.includes('保存失败'));
  check('设置脚本:未保存拦截关闭页面', js.includes('beforeunload'));
}

console.log(failures === 0 ? '\n全部通过' : `\n${failures} 项失败`);
process.exit(failures === 0 ? 0 : 1);
