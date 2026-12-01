/**
 * 记忆识海 · Web 挂载层(宿主侧)。
 *
 * 三件事:
 * 1. `GET /recall-rebuild/sea/` —— 返回 ui/ 目录下的静态页面(sea.html + 三个零依赖 ES 模块);
 * 2. `GET /recall-rebuild/sea/data` —— 把巩固层(memories.json + links.json)投影成
 *    `{ nodes, links }` 给渲染器(sea-app.js 用 `fetch('./data')` 取,相对路径正好落到这里);
 * 3. 浏览器信任 fence —— 只认本机回环 / 部署声明的可信域,拒绝跨站。
 *
 * 为什么要有 fence:webServer 路由对同一台机器上的**任何**网页都可见。
 * 没有 fence 时,一个恶意页面就能用 <img>/fetch 读走用户的全部长期记忆。
 * 判定规则照抄 dsh-mcp-connector(lib/web.js:116),不自己发明:
 * Host 必须存在且是本机回环或 trustedHosts 里的 authority;sec-fetch-site 不能是 cross-site;
 * 带 Origin 时必须与 Host 同源。
 *
 * 只读:本层不写巩固层,任何请求都改不了数据。
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Context } from '@deepseek-ai/cordis';
import type { ConsolidatedMemory, ConsolidatedStore, LinkGraph } from './consolidated.js';
import { effectiveWeight } from './consolidated.js';
import type { LoggerLike, MemoryRecord, MemoryStore } from './store.js';
import { buildCharNgramVector } from './store.js';
import { toEpochMs } from './sources/kit.js';

/** 路由前缀:页面 /recall-rebuild/sea/,数据 /recall-rebuild/sea/data。 */
export const SEA_ROUTE_PREFIX = '/recall-rebuild';

/** 识海节点(渲染器契约,与 ui/sea-app.js 的字段一一对应)。 */
export interface SeaNode {
  id: string;
  /** 'stable-fact' | 'pattern' | 'preference' | 'relationship' | 'mood'。 */
  type: string;
  content: string;
  createdAt: number;
  confidence: number;
  /** 'active' | 'dormant' | 'superseded'。 */
  status: string;
}

/** 识海连线(渲染器契约:字段名是 source/target,不是 a/b)。 */
export interface SeaLink {
  source: string;
  target: string;
  /** 0.15–1 的显示权重(已按 30 天半衰期衰减)。 */
  weight: number;
}

export interface SeaGraph {
  nodes: SeaNode[];
  links: SeaLink[];
}

/**
 * 容量淘汰:超出上限时保留谁。
 *
 * 为什么不能只「丢最老的」(v0.1.25 的做法):那等价于假设「老 = 不重要」,但巩固层
 * 里恰恰是早期的稳定偏好与长期规律分值最高 —— 按时间淘汰会先把最有价值的记忆扔掉,
 * 留下最近几天的一堆碎片。实测 325 条 / 114 条每天,约 8 天就会撞上默认 1200 上限。
 *
 * 现在的评分是「置信度 × 使用强度 × 新鲜度」:
 * - confidence:来源碎片支持的稳定度(TOUCH_CONFIDENCE_GAIN 调小后这一维重新有了区分力);
 * - touchCount:被召回命中过几次(乘对数,避免单次命中就压过一切);
 * - 新鲜度:90 天半衰,只作为同分时的次序依据,不主导淘汰。
 * 同分时**先丢最老的** —— 保留原策略作为兜底次序,让输出对同一份数据可复现。
 */
export function keepScore(m: ConsolidatedMemory, now: number): number {
  const touches = Math.log1p(Math.max(0, m.touchCount ?? 0));
  const ageDays = Math.max(0, (now - (m.updatedAt ?? m.createdAt)) / DAY_MS);
  const freshness = Math.pow(0.5, ageDays / 90);
  const statusFactor = m.status === 'superseded' ? 0.3 : m.status === 'dormant' ? 0.6 : 1;
  return (m.confidence ?? 0) * (1 + touches) * (0.5 + 0.5 * freshness) * statusFactor;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** 按 keepScore 淘汰到 maxNodes 条,返回的数组仍按 createdAt 升序(渲染器契约)。 */
export function evictByScore(
  memories: ConsolidatedMemory[],
  maxNodes: number,
  now = Date.now(),
): ConsolidatedMemory[] {
  if (maxNodes <= 0 || memories.length <= maxNodes) return memories;
  const ranked = memories
    .map((m) => ({ m, s: keepScore(m, now) }))
    .sort((a, b) => (b.s - a.s) || (b.m.createdAt - a.m.createdAt));
  const keep = new Set(ranked.slice(0, maxNodes).map((r) => r.m.id));
  return memories.filter((m) => keep.has(m.id));
}

/**
 * 巩固层 → 渲染器数据(纯函数,verify.mjs 直接断言)。
 *
 * 三条规则:
 * - 节点按 createdAt 升序输出,超出 maxNodes 时按 keepScore **丢最低分 + 最老的**(见下方 evictByScore);
 * - 联想边去重成无向边(links.json 里 A→B 与 B→A 都存,画两遍就是重叠线);
 * - 边权按 effectiveWeight 衰减后再压到 0.15–1(原始 weight 是强化次数,可能远大于 1)。
 */
export function buildSeaGraph(
  memories: ConsolidatedMemory[],
  links: LinkGraph,
  opts: { now: number; maxNodes: number },
): SeaGraph {
  const sorted = memories.slice().sort((a, b) => a.createdAt - b.createdAt);
  const kept = opts.maxNodes > 0 && sorted.length > opts.maxNodes
    ? evictByScore(sorted, opts.maxNodes)
    : sorted;
  const nodes: SeaNode[] = kept.map((m) => ({
    id: m.id,
    type: m.type,
    content: m.content,
    createdAt: m.createdAt,
    confidence: m.confidence,
    status: m.status,
  }));
  const ids = new Set(nodes.map((n) => n.id));
  const seen = new Set<string>();
  const out: SeaLink[] = [];
  for (const [a, adj] of Object.entries(links ?? {})) {
    if (!ids.has(a)) continue;
    for (const [b, edge] of Object.entries(adj ?? {})) {
      if (a === b || !ids.has(b) || !edge) continue;
      const key = a < b ? `${a}\u0000${b}` : `${b}\u0000${a}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const w = effectiveWeight(edge, opts.now);
      if (!(w > 0)) continue;
      out.push({ source: a, target: b, weight: Math.max(0.15, Math.min(1, w / 3)) });
    }
  }
  return { nodes, links: out };
}

/**
 * 原始记忆 → 渲染器数据(纯函数,verify-sea.mjs 直接断言)。
 *
 * 与 buildSeaGraph 的区别是**数据从哪来**:那边读巩固层(memories.json + links.json,
 * 已经有聚类与联想边),这边直接读记忆库本身(灵枢 / mnemon / prime 的原始条目)。
 *
 * 三条规则:
 * - 原始层没有现成边(灵枢节点的 edges 目前全是 []),连线只能现算:字符 n-gram
 *   余弦 ≥ linkThreshold 才连,且每个节点只保留最强 topK 条 —— 全连会让画面糊成一团;
 * - 时间戳原始值可能是秒(灵枢 created_at = 1794884879.42),统一走 toEpochMs;
 * - 无时间线索的条目(ts 空串)排最前,不因缺时间被丢。
 */
export function buildRawSeaGraph(
  records: MemoryRecord[],
  opts: { now: number; maxNodes: number; linkThreshold?: number; topK?: number },
): SeaGraph {
  const threshold = opts.linkThreshold ?? 0.12;
  const topK = opts.topK ?? 3;
  const sorted = records
    .map((r) => ({ rec: r, at: toEpochMs(r.timestampStr) }))
    .sort((a, b) => a.at - b.at);
  const kept = opts.maxNodes > 0 && sorted.length > opts.maxNodes
    ? sorted.slice(sorted.length - opts.maxNodes)
    : sorted;
  const nodes: SeaNode[] = kept.map(({ rec, at }) => ({
    id: rec.id,
    type: rec.type || 'memory',
    content: rec.content,
    createdAt: at,
    confidence: 0.6,
    status: 'active',
  }));
  const links: SeaLink[] = [];
  if (threshold > 0 && nodes.length > 1) {
    const vecs = kept.map(({ rec }) => buildCharNgramVector(rec.content + ' ' + rec.type));
    // 每个节点只留最强 topK 条:全连会产出上万条边,画面直接糊死。
    // 只留最强既省渲染又更像「联想」。
    // 两两比较是 O(n²),所以走扁平化快路径(见 sparsePairSims):360 条 518ms → 113ms,
    // 1200 条(sea.maxNodes 默认值)8033ms → 1287ms,边集与逐对 Map 余弦完全一致。
    const best: Array<Array<{ j: number; sim: number }>> = nodes.map(() => []);
    for (const { i, j, sim } of sparsePairSims(vecs, threshold)) {
      best[i]!.push({ j, sim });
      best[j]!.push({ j: i, sim });
    }
    const seen = new Set<string>();
    best.forEach((row, i) => {
      row.sort((a, b) => b.sim - a.sim);
      for (const { j, sim } of row.slice(0, topK)) {
        const key = i < j ? `${i}\u0000${j}` : `${j}\u0000${i}`;
        if (seen.has(key)) continue;
        seen.add(key);
        links.push({
          source: (nodes[i] as SeaNode).id,
          target: (nodes[j] as SeaNode).id,
          weight: Math.max(0.15, Math.min(1, sim * 2.5)),
        });
      }
    });
  }
  return { nodes, links };
}

/**
 * O(n²) 余弦的扁平化快路径:把每个稀疏向量压成「排序后的键 + 权重」两条数组,
 * 模长提前算好,配对时用双指针归并求交集 —— 省掉 Map 哈希与迭代器开销。
 *
 * 语义与逐对 `cosineSimilarity(Map, Map)` 完全一致(同一批特征、同一套权重、同样的
 * 判零规则),只产出 `sim >= threshold` 的对,顺序为 (i 升序, j 升序)。
 */
function sparsePairSims(
  vecs: Array<Map<string, number>>,
  threshold: number,
): Array<{ i: number; j: number; sim: number }> {
  const n = vecs.length;
  const sizes = vecs.map((v) => v.size);
  // 每个向量在扁平数组里的起点
  const offsets = new Int32Array(n + 1);
  for (let i = 0; i < n; i++) offsets[i + 1] = (offsets[i] as number) + (sizes[i] as number);
  const total = offsets[n] as number;
  // 键字典:同一个特征串在所有向量里共用同一个整数 id,才能用双指针归并。
  // 权重用 Float64Array 而不是 Float32Array:余弦是双精度算的,降精度会让边权
  // 与逐对 Map 版本差在小数点后第 8 位,verify 的逐条比对就过不了。
  const dict = new Map<string, number>();
  const keys = new Int32Array(total);
  const vals = new Float64Array(total);
  const norms = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const vec = vecs[i] as Map<string, number>;
    const base = offsets[i] as number;
    const ids = new Int32Array(vec.size);
    const ws = new Float64Array(vec.size);
    let k = 0;
    let norm = 0;
    for (const [key, v] of vec) {
      let id = dict.get(key);
      if (id === undefined) {
        id = dict.size;
        dict.set(key, id);
      }
      ids[k] = id;
      ws[k] = v;
      k += 1;
      norm += v * v;
    }
    // **必须按 id 升序落盘**:双指针归并的前提是每个向量内部有序,
    // 而 Map 的迭代顺序是插入顺序,不是 id 顺序。
    const order: number[] = [];
    for (let t = 0; t < ids.length; t++) order.push(t);
    order.sort((a, b) => (ids[a] as number) - (ids[b] as number));
    for (let t = 0; t < order.length; t++) {
      const o = order[t] as number;
      keys[base + t] = ids[o] as number;
      vals[base + t] = ws[o] as number;
    }
    norms[i] = norm > 0 ? Math.sqrt(norm) : 0;
  }
  const out: Array<{ i: number; j: number; sim: number }> = [];
  const flatKeys = keys;
  const flatVals = vals;
  for (let i = 0; i < n; i++) {
    const ni = norms[i] as number;
    if (ni <= 0) continue;
    const baseI = offsets[i] as number;
    const endI = offsets[i + 1] as number;
    for (let j = i + 1; j < n; j++) {
      const nj = norms[j] as number;
      if (nj <= 0) continue;
      const baseJ = offsets[j] as number;
      const endJ = offsets[j + 1] as number;
      // 双指针归并(键 id 全局唯一,可以直接比大小)
      let p = baseI;
      let q = baseJ;
      let dot = 0;
      while (p < endI && q < endJ) {
        const ka = flatKeys[p] as number;
        const kb = flatKeys[q] as number;
        if (ka === kb) {
          dot += (flatVals[p] as number) * (flatVals[q] as number);
          p += 1;
          q += 1;
        } else if (ka < kb) {
          p += 1;
        } else {
          q += 1;
        }
      }
      if (dot === 0) continue;
      const sim = dot / (ni * nj);
      if (sim >= threshold) out.push({ i, j, sim });
    }
  }
  return out;
}

/* ───────────────────────── 浏览器信任 fence ───────────────────────── */

function header(headers: Record<string, unknown>, name: string): string | undefined {
  const raw = headers[name] ?? headers[name.toLowerCase()];
  if (typeof raw === 'string') return raw;
  if (Array.isArray(raw) && typeof raw[0] === 'string') return raw[0];
  return undefined;
}

function parseAuthority(raw: string): URL | undefined {
  const text = raw.includes('://') ? raw : `http://${raw}`;
  try {
    const url = new URL(text);
    return url.host ? url : undefined;
  } catch {
    return undefined;
  }
}

function isLoopbackHostname(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  return h === 'localhost' || h === '127.0.0.1' || h === '::1' || h === '0:0:0:0:0:0:0:1' || h.endsWith('.localhost');
}

/**
 * 请求是否来自可信浏览器上下文。
 * 与 dsh-mcp-connector/lib/web.js:116 同一套规则(不共享代码:那是别的插件的私有实现)。
 */
export function isTrustedWebRequest(
  request: { headers?: Record<string, unknown> },
  trustedHosts: readonly string[] = [],
): boolean {
  const headers = request.headers ?? {};
  const host = header(headers, 'host');
  if (host === undefined) return false;
  const hostUrl = parseAuthority(host);
  if (hostUrl === undefined) return false;
  const trusted = trustedHosts.some((raw) => parseAuthority(raw)?.host === hostUrl.host);
  if (!isLoopbackHostname(hostUrl.hostname) && !trusted) return false;
  if (header(headers, 'sec-fetch-site') === 'cross-site') return false;
  const origin = header(headers, 'origin');
  if (origin === undefined) return true;
  try {
    return new URL(origin).host === hostUrl.host;
  } catch {
    return false;
  }
}

/* ───────────────────────── 静态资源 ───────────────────────── */

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

/** 面板页 CSP:自身脚本 + 内联样式(sea.html 的 <style>) + 同源 fetch;只允许同源内嵌。 */
const PANEL_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "connect-src 'self'",
  "frame-ancestors 'self'",
].join('; ');

/** ui/ 目录(dist/web.js 的上一级)。 */
function uiDir(): string {
  return fileURLToPath(new URL('../ui/', import.meta.url));
}

/**
 * 把 URL 路径映射到 ui/ 下的真实文件;任何越界(../)一律拒绝。
 * 目录请求回落到 sea.html,所以 /recall-rebuild/sea/ 与 /recall-rebuild/sea 都能开。
 */
export function resolveUiFile(rel: string): { ok: true; path: string } | { ok: false } {
  const clean = decodeURIComponent(rel).replace(/^\/+/, '');
  if (clean.includes('\0')) return { ok: false };
  const root = path.resolve(uiDir());
  const target = path.resolve(root, clean === '' || clean.endsWith('/') ? `${clean}sea.html` : clean);
  if (target !== root && !target.startsWith(root + path.sep)) return { ok: false };
  return { ok: true, path: target };
}

/* ───────────────────────── 路由挂载 ───────────────────────── */

export interface SeaWebOptions {
  enabled: boolean;
  maxNodes: number;
  /** 默认数据源:'consolidated'(巩固层) | 'raw'(记忆库原始条目)。 */
  source: 'consolidated' | 'raw';
  /** 原始层连边阈值(字符 n-gram 余弦);越小线越密。 */
  rawLinkThreshold: number;
  /** 首次打开的视图(面板只在用户没手动切过时跟随)。 */
  view?: '2d' | '3d';
  /** 3D 厚度比。 */
  depth?: number;
  /** 3D 闲置自转。 */
  autoRotate?: boolean;
  /** 3D 透视强度。 */
  perspective?: 'soft' | 'strong';
  /** 3D 纵向裂。 */
  fissure?: boolean;
  logger: LoggerLike;
}

interface WebServerLike {
  register(route: {
    kind: 'prefix' | 'exact';
    path: string;
    handler: (req: any, res: any) => void | Promise<void>;
  }): () => void;
}

/**
 * 挂载识海路由。webServer 是可选依赖:
 * 纯对话部署(无 HTTP 服务)下 ctx.inject 的回调永不触发,插件其余部分照常工作。
 *
 * webStartup / webRuntime 是同一个服务的两代名字(alpha.1 之后改名),两个都注入,
 * 谁先就绪用谁 —— 照抄 dsh-mcp-connector 的 reconcile 做法,避免新旧宿主各挂一遍。
 */
export function mountSeaWeb(
  ctx: Context,
  getStores: () => { consolidated: ConsolidatedStore; memory: MemoryStore },
  opts: SeaWebOptions,
): void {
  if (!opts.enabled) return;
  const host = ctx as unknown as {
    inject(deps: string[], cb: (child: any) => void): unknown;
  };
  if (typeof host.inject !== 'function') return;

  const candidates = new Map<string, { ctx: any; trustedHosts: string[] }>();
  let active: { ctx: any; trustedHosts: string[] } | undefined;
  let dispose: (() => void) | undefined;

  const reconcile = () => {
    const next = candidates.get('webStartup') ?? candidates.get('webRuntime');
    if (next === active) return;
    dispose?.();
    dispose = undefined;
    active = next;
    if (!next) return;
    try {
      dispose = mountRoutes(next.ctx, getStores, next.trustedHosts, opts);
      opts.logger.info(`[recall-rebuild] 记忆识海已挂载: ${SEA_ROUTE_PREFIX}/sea/`);
    } catch (err) {
      opts.logger.warn(
        `[recall-rebuild] 记忆识海挂载失败: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  };

  for (const name of ['webStartup', 'webRuntime']) {
    host.inject(['webServer', name], (wctx: any) => {
      wctx.effect(() => {
        const candidate = { ctx: wctx, trustedHosts: (wctx[name]?.trustedHosts ?? []) as string[] };
        candidates.set(name, candidate);
        reconcile();
        return () => {
          if (candidates.get(name) === candidate) candidates.delete(name);
          reconcile();
        };
      });
    });
  }
}

function mountRoutes(
  wctx: any,
  getStores: () => { consolidated: ConsolidatedStore; memory: MemoryStore },
  trustedHosts: string[],
  opts: SeaWebOptions,
): () => void {
  const server = wctx.webServer as WebServerLike;
  const fence = (req: any) => isTrustedWebRequest(req, trustedHosts);

  return server.register({
    kind: 'prefix',
    path: SEA_ROUTE_PREFIX,
    handler: async (req: any, res: any) => {
      if (!fence(req)) {
        res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' });
        res.end('forbidden');
        return;
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.writeHead(405, { allow: 'GET, HEAD' });
        res.end();
        return;
      }
      const url = new URL(req.url ?? '/', 'http://localhost');
      const rel = url.pathname.replace(new RegExp(`^${SEA_ROUTE_PREFIX}`), '') || '/';

      // 数据端点:/recall-rebuild/sea/data(sea-app.js 的 fetch('./data?source=raw'))
      if (rel === '/sea/data' || rel === '/data') {
        const override = url.searchParams.get('source') ?? undefined;
        writeJson(res, req.method === 'HEAD', seaPayload(getStores(), opts, override));
        return;
      }

      // 静态资源:只允许 /sea/ 下的文件,其它路径一律 404
      if (rel !== '/sea' && !rel.startsWith('/sea/')) {
        res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
        res.end('not found');
        return;
      }
      const inner = rel.slice('/sea'.length).replace(/^\//, '');
      const file = resolveUiFile(inner);
      if (!file.ok) {
        res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
        res.end('not found');
        return;
      }
      try {
        const body = await fs.promises.readFile(file.path);
        res.writeHead(200, {
          'content-type': MIME[path.extname(file.path).toLowerCase()] ?? 'application/octet-stream',
          'cache-control': 'no-cache',
          'x-content-type-options': 'nosniff',
          'referrer-policy': 'no-referrer',
          'content-security-policy': PANEL_CSP,
          'content-length': body.length,
        });
        res.end(req.method === 'HEAD' ? undefined : body);
      } catch {
        res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
        res.end('not found');
      }
    },
  });
}

/**
 * 组装一次数据响应。
 *
 * 两路数据源(用户可以在面板上切):
 * - consolidated:巩固层内存态(不碰磁盘,存储层已 load 过),有聚类与现成联想边;
 * - raw:直接投影记忆库本身 —— 这条路径**不经过巩固层**,所以即使一轮巩固都没跑过,
 *   识海也能立刻看见本地已有的全部记忆。
 *
 * ?source=raw|consolidated 可临时覆盖默认值(面板切换按钮用它),非法值忽略。
 */
function seaPayload(
  stores: { consolidated: ConsolidatedStore; memory: MemoryStore },
  opts: SeaWebOptions,
  override?: string,
): SeaGraph & {
  meta: {
    lastRunAt: number;
    runCount: number;
    source: string;
    storeLabel: string;
    /** 首次打开的视图(面板只在用户没手动切过时跟随)。 */
    view: '2d' | '3d';
    /** 3D 几何与相机默认值。 */
    depth: number;
    autoRotate: boolean;
    perspective: 'soft' | 'strong';
    fissure: boolean;
  };
} {
  const info = stores.consolidated.metaInfo();
  const meta = {
    ...info,
    view: opts.view ?? '2d',
    depth: opts.depth ?? 0.6,
    autoRotate: opts.autoRotate ?? false,
    perspective: opts.perspective ?? 'soft',
    fissure: opts.fissure ?? true,
  };
  const source = override === 'raw' || override === 'consolidated' ? override : opts.source;
  if (source === 'raw') {
    const store = stores.memory;
    try {
      // 这里**不能**把 maxNodes 传给 list():各源的 list(limit) 取的是「最前 N 条」,
      // 而 buildRawSeaGraph 内部按时间升序再取「最后 N 条」——先截前再截后会变成
      // 「最老的 N 条里挑最新的」,静默丢掉最新记忆。截断只交给 buildRawSeaGraph 一处。
      const rows = typeof store.list === 'function' ? store.list() : [];
      const graph = buildRawSeaGraph(rows, {
        now: Date.now(),
        maxNodes: opts.maxNodes,
        linkThreshold: opts.rawLinkThreshold,
      });
      return { ...graph, meta: { ...meta, source: 'raw', storeLabel: store.label } };
    } catch (err) {
      opts.logger.warn(
        `[recall-rebuild] 识海原始层组装失败: ${err instanceof Error ? err.message : String(err)}`,
      );
      return { nodes: [], links: [], meta: { ...meta, source: 'raw', storeLabel: store.label } };
    }
  }
  try {
    const graph = buildSeaGraph(stores.consolidated.list(), stores.consolidated.linkGraph(), {
      now: Date.now(),
      maxNodes: opts.maxNodes,
    });
    return { ...graph, meta: { ...meta, source: 'consolidated', storeLabel: stores.memory.label } };
  } catch (err) {
    opts.logger.warn(
      `[recall-rebuild] 识海数据组装失败: ${err instanceof Error ? err.message : String(err)}`,
    );
    return { nodes: [], links: [], meta: { ...meta, source: 'consolidated', storeLabel: stores.memory.label } };
  }
}

function writeJson(res: any, head: boolean, value: unknown): void {
  const body = JSON.stringify(value);
  res.writeHead(200, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    'content-length': Buffer.byteLength(body),
  });
  res.end(head ? undefined : body);
}
