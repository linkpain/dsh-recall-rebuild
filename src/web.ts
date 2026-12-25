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
import { effectiveWeight, evictByScore, keepScore } from './consolidated.js';
import type { LoggerLike, MemoryRecord, MemoryStore } from './store.js';
import { buildCharNgramVector } from './store.js';
import { toEpochMs } from './sources/kit.js';
import { getByPath, readOverride, SETTING_FIELDS, validateOverride, writeOverride } from './settings-override.js';
import type { RecallRebuildConfig } from './config.js';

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

// keepScore / evictByScore 已下沉到 consolidated.ts:淘汰现在是存储层的职责
// (落盘前必须做),不再只是渲染投影时的顺手一刀。这里保留再导出,
// 让既有调用方(verify-sea.mjs 从 dist/web.js 解构)不用改。
export { keepScore, evictByScore };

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
  view?: '2d' | '3d' | 'nebula';
  /** 3D 厚度比。 */
  depth?: number;
  /** 3D 闲置自转。 */
  autoRotate?: boolean;
  /** 3D 透视强度。 */
  perspective?: 'soft' | 'strong';
  /** 3D 纵向裂。 */
  fissure?: boolean;
  /** 设置页:没配就不挂 /settings/ 路由(设置页会 404)。 */
  settings?: SettingsWebOptions;
  logger: LoggerLike;
}

/**
 * 设置页的服务端参数。
 *
 * 只给「读当前值」和「写覆盖文件」两件事:插件本身没有写回宿主 cordis 配置的通道,
 * 所以设置页保存的是插件自己目录下的一份覆盖层,重启后由 apply 合并生效。
 */
export interface SettingsWebOptions {
  /** 覆盖文件所在目录(<DSH_HOME>/recall-rebuild)。 */
  dir: string;
  /** 当前生效的配置(已合并覆盖层),用于回显。 */
  config: () => RecallRebuildConfig;
  /** 宿主原始配置(未合并覆盖层),用于显示「改前是什么」。 */
  baseConfig?: () => RecallRebuildConfig;
  /** 运行统计快照(直接给设置页看)。用 object 而不是 Record:Stats 是接口,没有索引签名。 */
  stats?: () => object;
  lastRecall?: () => import('./observability.js').RecallDetail | null;
  /**
   * 落盘的跨进程累计统计(读 stats.json)。
   *
   * 与 stats 分开传是必须的:stats 是「本次进程跑了多少轮」,DSH 一重启就归零;
   * 而设置页那 8 个格子问的是「这个插件一共跑了多少轮」。只给前者,用户每次重启后
   * 看到的都是全 0 —— 那不是诚实,那是把「刚重启」显示成「从来没工作过」。
   */
  persistedStats?: () => object | null;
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
  // 识海关了但设置页还要用:两者共用同一条 prefix 路由,任一开启就得挂载。
  if (!opts.enabled && !opts.settings) return;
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
      const url = new URL(req.url ?? '/', 'http://localhost');
      const rel = url.pathname.replace(new RegExp(`^${SEA_ROUTE_PREFIX}`), '') || '/';

      // 写入口只有一个:设置页保存。其余一律只读 —— 这一层绝不能变成
      // 「任何本机网页都能改插件配置」的通道,所以先按路径放行、再按方法判断。
      const isWrite = req.method === 'POST' && rel === '/settings/save';
      if (req.method !== 'GET' && req.method !== 'HEAD' && !isWrite) {
        res.writeHead(405, { allow: 'GET, HEAD, POST' });
        res.end();
        return;
      }

      // 数据端点:/recall-rebuild/sea/data(sea-app.js 的 fetch('./data?source=raw'))
      if (rel === '/sea/data' || rel === '/data') {
        const override = url.searchParams.get('source') ?? undefined;
        writeJson(res, req.method === 'HEAD', seaPayload(getStores(), opts, override));
        return;
      }

      // 设置页数据:字段清单 + 当前生效值 + 覆盖层里存的值 + 运行统计
      if (rel === '/settings/data' && opts.settings) {
        writeJson(res, req.method === 'HEAD', settingsPayload(opts.settings));
        return;
      }

      // 正文不随统计轮询返回。即使配置了远程可信主机，详情仍只允许本机同源读取。
      if (rel === '/settings/recall' && opts.settings) {
        const host = parseAuthority(header(req.headers ?? {}, 'host') ?? '');
        const peer = String(req.socket?.remoteAddress ?? '').replace(/^::ffff:/, '');
        const site = header(req.headers ?? {}, 'sec-fetch-site');
        if (!host || !isLoopbackHostname(host.hostname) || !isLoopbackHostname(peer) ||
            (site && site !== 'same-origin') || header(req.headers ?? {}, 'x-recall-preview') !== '1') {
          writeError(res, 403, '仅限本机设置页查看');
          return;
        }
        writeJson(res, req.method === 'HEAD', opts.settings.lastRecall?.() ?? null);
        return;
      }

      // 设置页保存:body 是 { values: { 'rebuild.enabled': false, ... } }
      if (rel === '/settings/save' && opts.settings) {
        if (req.method !== 'POST') {
          res.writeHead(405, { allow: 'POST' });
          res.end();
          return;
        }
        const body = await readJsonBody(req, 64 * 1024);
        if (body === undefined) {
          writeError(res, 400, '请求体不是合法 JSON,或超过 64KB');
          return;
        }
        const merged: Record<string, boolean | number | string> = { ...readOverride(opts.settings.dir) };
        const incoming = (body as any)?.values;
        const { patch, errors } = validateOverride(incoming);
        if (errors.length > 0) {
          writeError(res, 400, errors.join('; '));
          return;
        }
        // reset: true 时整体清空该字段的覆盖(回到 cordis 配置的值)
        const resetKeys: string[] = Array.isArray((body as any)?.reset) ? (body as any).reset : [];
        for (const key of resetKeys) delete merged[key];
        for (const [key, value] of Object.entries(patch)) merged[key] = value;
        try {
          const count = writeOverride(opts.settings.dir, merged);
          writeJson(res, false, { ok: true, saved: count, restartRequired: true });
        } catch (err) {
          writeError(res, 500, `写入失败: ${err instanceof Error ? err.message : String(err)}`);
        }
        return;
      }

      // 静态资源:只允许 /sea/ 与 /settings/ 下的文件,其它路径一律 404
      const isSea = opts.enabled && (rel === '/sea' || rel.startsWith('/sea/'));
      const isSettings = !!opts.settings && (rel === '/settings' || rel.startsWith('/settings/'));
      if (!isSea && !isSettings) {
        res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
        res.end('not found');
        return;
      }
      // resolveUiFile 的空路径会回落到 sea.html,设置页不能借用那条回落,
      // 所以这里自己拼默认页名。
      const inner = isSea
        ? rel.slice('/sea'.length).replace(/^\//, '')
        : (rel.slice('/settings'.length).replace(/^\//, '') || 'settings.html');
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
    view: '2d' | '3d' | 'nebula';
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

/**
 * 设置页的一次数据响应。
 *
 * 三样东西一起给:字段清单(带文案与允许范围)、每一项的当前值 / 宿主值 / 是否被覆盖、
 * 以及运行统计。前端因此不需要内置任何一份字段表 —— 字段改了这里就跟着变。
 */
function settingsPayload(o: SettingsWebOptions): Record<string, unknown> {
  const cfg = o.config();
  const base = o.baseConfig ? o.baseConfig() : cfg;
  const override = readOverride(o.dir);
  const fields = SETTING_FIELDS.map((f) => ({
    key: f.key,
    kind: f.kind,
    label: f.label,
    hint: f.hint,
    min: f.min ?? null,
    max: f.max ?? null,
    step: f.step ?? null,
    unit: f.unit ?? null,
    choices: f.choices ?? null,
    /** 当前生效值(已含覆盖层)。 */
    value: getByPath(cfg, f.key) ?? null,
    /** 宿主配置里的值(不含覆盖层),用来显示「默认」。 */
    base: getByPath(base, f.key) ?? null,
    /** 是否被设置页覆盖过。 */
    overridden: Object.prototype.hasOwnProperty.call(override, f.key),
  }));
  let stats: object = {};
  try {
    stats = o.stats ? o.stats() : {};
  } catch {
    stats = {};
  }
  let persisted: object | null = null;
  try {
    persisted = o.persistedStats ? o.persistedStats() : null;
  } catch {
    persisted = null;
  }
  return {
    schemaVersion: 1,
    fields,
    overrideKeys: Object.keys(override),
    stats,
    persistedStats: persisted,
    /** 设置页的改动要重启 DSH 才生效,前端必须如实标注。 */
    restartRequired: Object.keys(override).length > 0,
  };
}

/** 读请求体(带体积上限);非法 JSON 或超限返回 undefined。 */
async function readJsonBody(req: any, limit: number): Promise<unknown | undefined> {
  try {
    const chunks: Buffer[] = [];
    let total = 0;
    for await (const chunk of req) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string);
      total += buf.length;
      if (total > limit) return undefined;
      chunks.push(buf);
    }
    const text = Buffer.concat(chunks).toString('utf8');
    if (!text) return undefined;
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function writeError(res: any, status: number, message: string): void {
  const body = JSON.stringify({ ok: false, error: message });
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'content-length': Buffer.byteLength(body),
  });
  res.end(body);
}
