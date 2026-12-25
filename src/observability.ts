/**
 * 重建质量可观测:每轮重建的完整审计日志 + 轻量统计。
 *
 * 目的:让用户直接看到「同一批记忆,原文检索碎片 ↔ 重建后片段」的差异,
 * 自己判断重建式回忆是否真的更好(注入效果对比,零额外注入、零 token 成本)。
 *
 * 日志:按天滚动 JSON Lines(<logDir>/recall-YYYY-MM-DD.log),
 * 每轮 pre-step 写一条;目录自动创建,写失败静默(不阻塞对话)。
 * 统计:<logDir>/stats.json,内存累计 + 30s 节流原子写。
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { LoggerLike } from './store.js';

export type CacheState = 'hit' | 'miss' | 'off' | 'unused';

export interface RecallDetail {
  ts: string;
  round: number;
  cache: CacheState;
  mode: NonNullable<RebuildLogEntry['rebuiltFrom']> | 'none';
  latencyMs: number;
  candidates: { source: string; supplied: boolean; text?: string }[];
  preview: 'visible' | 'off' | 'private';
  query?: string;
  result?: string;
  partial: boolean;
  truncated: boolean;
  reason?: string;
}

export interface RebuildLogEntry {
  cache?: CacheState;
  sourceIds?: string[];
  ts: string;            // ISO 时间
  round: number;         // 进程内轮次号
  userKey: string | null;
  isolation: string;
  query: string;
  hitCount: number;
  memoryIds: string[];   // 命中记忆 id(截断)
  fragments: string[];   // 原始检索碎片(截断;observability.includeFragments=false 时省略)
  rebuilt: string;       // 重建后片段(截断)
  rebuiltChars: number;
  injection: 'replaced' | 'appended' | 'none';
  latencyMs: number;
  /**
   * 注入内容来源:prefetch = 上一轮后台预取(pre-step 0 等待);inline = 当轮阻塞重建;
   * raw = 重建被关掉,直接注入检索到的原文碎片;
   * raw-prefetch = 预取未命中,直接用本轮碎片原文顶上(0 等待,后台重排下一轮);
   * fallback = 重建失败(超时/空回复),退化为原文碎片注入。
   * raw 与 fallback 的正文形态相同,分开只因成因不同 —— 前者是用户的配置选择,
   * 后者是运行时的失败降级,统计与排障要能区分。
   */
  rebuiltFrom?: 'prefetch' | 'inline' | 'raw' | 'raw-prefetch' | 'fallback';
  /** 重建正文是否因超 maxOutputChars 被截断(截断率是「最大长度是否够用」的唯一信号)。 */
  truncated?: boolean;
  /** 是否为超时抢救出的半截结果:内容真实但没写完(与 truncated 是两件事)。 */
  partial?: boolean;
  /**
   * 首字耗时(ms)与首字之后的生成耗时(ms)。两者相加才是整次重建的真实成本。
   *
   * 为什么要单独记:线上「8 秒超时」的轮次里,有的产出 700 字(写不完),
   * 有的只产出 97 字却耗掉 4186ms(根本还没开口)。前者要调小 maxOutputChars,
   * 后者要查模型排队/路由 —— 没有这两个数,日志里只剩一个总耗时,分不出来。
   */
  ttftMs?: number;
  genMs?: number;
  /**
   * 超时落在哪一段:'ttfb' = 首字迟迟不来(该调 rebuild.ttfbTimeoutMs),
   * 'gen' = 开口了但没写完(该调 timeoutMs 或 maxOutputChars)。
   * 只记「超时」等于没说 —— 这两段的修法完全相反。
   */
  timedOutPhase?: 'ttfb' | 'gen';
  error?: string;        // 重建失败/跳过原因
}

export interface Stats {
  rounds: number;
  hits: number;
  rebuilt: number;
  injected: number;
  replaced: number;
  truncated: number;
  partial: number;
  errors: number;
  lastRoundAt: string;
}

/**
 * 从 stats.json 读**跨进程**的累计统计。
 *
 * 为什么需要它:`snapshot()` 返回的是本进程内存里的计数,DSH 一重启就归零 ——
 * 设置页那 8 个格子因此永远从 0 开始,看起来像「插件根本没在工作」。
 * 文件里的数字才是真正的累计值。读不到(file 缺失 / JSON 坏 / 目录不存在)一律返回
 * null,由调用方决定怎么显示:这里的失败绝不能影响设置页本身可用。
 */
export function readStatsFile(logDir: string): Stats | null {
  try {
    const raw = fs.readFileSync(path.join(logDir, 'stats.json'), 'utf8');
    const parsed = JSON.parse(raw) as Partial<Stats> | null;
    if (!parsed || typeof parsed !== 'object') return null;
    const num = (v: unknown): number =>
      typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.trunc(v)) : 0;
    return {
      rounds: num(parsed.rounds),
      hits: num(parsed.hits),
      rebuilt: num(parsed.rebuilt),
      injected: num(parsed.injected),
      replaced: num(parsed.replaced),
      truncated: num(parsed.truncated),
      partial: num(parsed.partial),
      errors: num(parsed.errors),
      lastRoundAt: typeof parsed.lastRoundAt === 'string' ? parsed.lastRoundAt : '',
    };
  } catch {
    return null;
  }
}

/** 计数器字段:合并时逐字段取较大值(它们只增不减)。 */
const COUNTER_KEYS = [
  'rounds',
  'hits',
  'rebuilt',
  'injected',
  'replaced',
  'truncated',
  'partial',
  'errors',
] as const satisfies readonly (keyof Stats)[];

/**
 * 合并两份统计:计数取 max,lastRoundAt 取较新的时间戳。
 *
 * 为什么是 max 而不是相加:两份统计描述的是**同一段历史**的不同视图(内存里这份
 * 从种子开始累加,磁盘上那份可能来自更早的实例),相加会把同一轮数两次;
 * 取 max 最多保守地少算(本进程新增的轮次本来就在内存这份里),不会虚高。
 */
export function mergeStats(a: Stats, b: Stats | null): Stats {
  if (!b) return a;
  const out: Stats = { ...a };
  for (const k of COUNTER_KEYS) {
    out[k] = Math.max(a[k] ?? 0, b[k] ?? 0);
  }
  out.lastRoundAt = a.lastRoundAt > b.lastRoundAt ? a.lastRoundAt : b.lastRoundAt;
  return out;
}

function truncate(s: string, max: number): string {
  if (!s) return '';
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

export class RebuildLogger {
  private readonly logDir: string;
  private readonly enabled: boolean;
  private readonly statsEnabled: boolean;
  private readonly includeFragments: boolean;
  private readonly logger: LoggerLike;
  private roundNo = 0;
  private readonly previewText: boolean;
  private latest: RecallDetail | null = null;

  /** 独立于日志开关，永远不回读历史文件。 */
  lastRecall(): RecallDetail | null {
    return this.latest;
  }
  private stats: Stats = {
    rounds: 0,
    hits: 0,
    rebuilt: 0,
    injected: 0,
    replaced: 0,
    truncated: 0,
    partial: 0,
    errors: 0,
    lastRoundAt: '',
  };
  private lastStatsWrite = 0;
  private readonly statsIntervalMs = 30_000;
  /** 日志保留天数(0 = 永不清理);按天滚动的文件靠它兜住磁盘。 */
  private readonly retainDays: number;
  private lastPruneAt = 0;
  private readonly pruneIntervalMs = 60 * 60_000;

  constructor(opts: {
    logDir: string;
    enabled: boolean;
    statsEnabled?: boolean;
    includeFragments: boolean;
    previewText?: boolean;
    logger: LoggerLike;
    retainDays?: number;
  }) {
    this.logDir = opts.logDir;
    this.enabled = opts.enabled;
    this.statsEnabled = opts.statsEnabled ?? true;
    this.includeFragments = opts.includeFragments;
    this.previewText = opts.previewText === true;
    this.logger = opts.logger;
    this.retainDays = opts.retainDays ?? 0;
    // 用磁盘上的历史累计做种子。
    //
    // 不种子的后果(0.1.31 实测):进程内 stats 从 0 起,而 flushStats 是整体覆盖写,
    // 于是 DSH 每次重启后的第一次落盘就把文件里的历史擦成 1 —— 日志里明明跑了 94 轮,
    // 设置页显示 1。种子化之后,重启既不归零,也不会把文件里的更大值覆盖成小值。
    const persisted = this.persistedStats();
    if (persisted) this.stats = persisted;
  }

  /** 当前轮日志文件名(按天滚动)。 */
  private todayFile(): string {
    const d = new Date();
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    return `recall-${d.getFullYear()}-${mm}-${dd}.log`;
  }

  /**
   * 记录一轮。
   * @param partial 必填字段之外的内容;fragments 仅 includeFragments 时保留
   */
  log(partial: {
    userKey: string | null;
    isolation: string;
    query: string;
    hitCount: number;
    memoryIds: string[];
    rebuilt: string;
    injection: 'replaced' | 'appended' | 'none';
    latencyMs: number;
    rebuiltFrom?: 'prefetch' | 'inline' | 'raw' | 'raw-prefetch' | 'fallback';
    truncated?: boolean;
    partial?: boolean;
    error?: string;
    fragments?: string[];
    sourceIds?: string[];
    origins?: string[];
    cache?: CacheState;
    privateTurn?: boolean;
    searchQuery?: string;
    /** 重建计时诊断(ttftMs/genMs/chars),只有当轮真的走了阻塞重建时才有。 */
    diag?: { ttftMs?: number; genMs?: number; chars?: number; timedOutPhase?: 'ttfb' | 'gen' };
  }): void {
    this.roundNo += 1;
    this.stats.rounds += 1;
    if (partial.hitCount > 0) this.stats.hits += 1;
    const generated = partial.rebuiltFrom === 'inline' || partial.rebuiltFrom === 'prefetch';
    if (generated && !partial.error && !partial.partial && partial.rebuilt && partial.injection !== 'none') {
      this.stats.rebuilt += 1;
    }
    if (partial.injection !== 'none') this.stats.injected += 1;
    if (partial.injection === 'replaced') this.stats.replaced += 1;
    if (partial.truncated) this.stats.truncated += 1;
    if (partial.partial) this.stats.partial += 1;
    if (partial.error) this.stats.errors += 1;
    this.stats.lastRoundAt = new Date().toISOString();

    const preview = partial.userKey || partial.privateTurn ? 'private' : this.previewText ? 'visible' : 'off';
    const supplied = new Set(partial.sourceIds);
    this.latest = {
      ts: this.stats.lastRoundAt, round: this.roundNo,
      cache: partial.cache ?? 'unused', mode: partial.rebuiltFrom ?? 'none',
      latencyMs: partial.latencyMs, preview,
      candidates: partial.memoryIds.map((id, i) => ({
        source: partial.origins?.[i] ?? '原始记忆', supplied: supplied.has(id),
        ...(preview === 'visible' ? { text: truncate(partial.fragments?.[i] ?? '', 240) } : {}),
      })),
      ...(preview === 'visible' ? { query: truncate(partial.searchQuery ?? partial.query, 500), result: partial.rebuilt } : {}),
      truncated: !!partial.truncated, partial: !!partial.partial,
      // 只传固定分类，错误原文可能携带敏感信息。
      reason: partial.injection === 'none'
        ? (partial.cache === 'miss' ? '按设置跳过本轮' : '没有可用的回忆') : undefined,
    };

    // 独立于逐轮审计日志，默认仅落盘计数。
    if (this.statsEnabled && Date.now() - this.lastStatsWrite > this.statsIntervalMs) this.flushStats();
    if (!this.enabled) return;
    const entry: RebuildLogEntry = {
      ts: new Date().toISOString(),
      round: this.roundNo,
      userKey: partial.userKey,
      isolation: partial.isolation,
      query: this.includeFragments ? truncate(partial.query, 300) : '',
      hitCount: partial.hitCount,
      memoryIds: partial.memoryIds.slice(0, 10),
      cache: partial.cache, sourceIds: partial.sourceIds,
      fragments: this.includeFragments
        ? (partial.fragments ?? []).slice(0, 5).map((f) => truncate(f, 200))
        : [],
      rebuilt: this.includeFragments || generated ? truncate(partial.rebuilt, 600) : '',
      rebuiltChars: partial.rebuilt.length,
      injection: partial.injection,
      latencyMs: partial.latencyMs,
      ...(partial.rebuiltFrom ? { rebuiltFrom: partial.rebuiltFrom } : {}),
      ...(partial.truncated ? { truncated: true } : {}),
      ...(partial.partial ? { partial: true } : {}),
      ...(partial.diag?.ttftMs !== undefined ? { ttftMs: partial.diag.ttftMs } : {}),
      ...(partial.diag?.genMs !== undefined ? { genMs: partial.diag.genMs } : {}),
      ...(partial.diag?.timedOutPhase ? { timedOutPhase: partial.diag.timedOutPhase } : {}),
      ...(partial.error ? { error: truncate(partial.error, 300) } : {}),
    };
    try {
      fs.mkdirSync(this.logDir, { recursive: true });
      fs.appendFileSync(path.join(this.logDir, this.todayFile()), `${JSON.stringify(entry)}\n`, 'utf8');
    } catch (err) {
      this.logger.warn(
        `[recall-rebuild] 写重建日志失败: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    // 过期日志清理:每小时最多扫一次目录,免得每轮都 readdir
    if (this.retainDays > 0 && Date.now() - this.lastPruneAt > this.pruneIntervalMs) {
      this.lastPruneAt = Date.now();
      this.pruneOldLogs();
    }
  }

  /**
   * 删除超过保留天数的按天日志文件。
   *
   * 只认自己写出来的命名(recall-YYYY-MM-DD.log),别的文件一律不碰 —— 用户可能把
   * logDir 指到一个共用目录,误删别人的日志比留着旧日志糟糕得多。
   */
  pruneOldLogs(): void {
    if (this.retainDays <= 0) return;
    const cutoff = Date.now() - this.retainDays * 86_400_000;
    let names: string[] = [];
    try {
      names = fs.readdirSync(this.logDir);
    } catch {
      return;
    }
    for (const name of names) {
      const m = /^recall-(\d{4})-(\d{2})-(\d{2})\.log$/.exec(name);
      if (!m) continue;
      const at = Date.parse(m[1] + '-' + m[2] + '-' + m[3] + 'T00:00:00Z');
      if (!Number.isFinite(at) || at >= cutoff) continue;
      try {
        fs.unlinkSync(path.join(this.logDir, name));
      } catch {
        /* 删不掉就下次再说,清理不该影响写日志 */
      }
    }
  }

  /**
   * 原子写 stats.json(节流外也可主动调用)。
   *
   * 写之前先跟磁盘上的旧值逐字段取 max:多个进程/多次重启可能交替持有统计
   * (DSH 重启后新旧实例短暂共存),整体覆盖会让较大的一份白丢。取 max 对
   * 「只增计数器」是正确的合并,lastRoundAt 取较新的那个时间戳。
   */
  flushStats(): void {
    if (!this.statsEnabled) return;
    this.lastStatsWrite = Date.now();
    try {
      fs.mkdirSync(this.logDir, { recursive: true });
      const p = path.join(this.logDir, 'stats.json');
      const merged = mergeStats(this.stats, readStatsFile(this.logDir));
      this.stats = merged;
      const tmp = `${p}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(merged, null, 2), 'utf8');
      fs.renameSync(tmp, p);
    } catch (err) {
      this.logger.warn(
        `[recall-rebuild] 写统计文件失败: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  /** 当前累计统计(本进程内存,读给宿主用)。 */
  snapshot(): Stats {
    return { ...this.stats };
  }

  /**
   * 落盘后的累计统计(跨进程,即「这个插件一共跑了多少轮」)。
   *
   * 与 snapshot() 刻意分开:后者是本次进程的真实计数,不可能凭空造出来;
   * 前者是历史累计,可能落后最多 30s(flushStats 是节流写)。两个数字的语义不同,
   * 合并成一个会让「刚重启所以是 0」和「真的没跑过」分不清。
   */
  persistedStats(): Stats | null {
    return this.statsEnabled ? readStatsFile(this.logDir) : null;
  }

  /**
   * 把累计统计清零并立即落盘。
   *
   * 为什么需要显式入口:种子化 + max 合并之后计数器**只会增不会减**,
   * 没有清零手段就再也回不到 0(改坏一处就永远带着错的历史)。清理走这里,
   * 而不是让用户去 hand-edit stats.json —— 那条路会撞上 max 合并被写回来。
   */
  resetStats(): Stats {
    this.stats = {
      rounds: 0,
      hits: 0,
      rebuilt: 0,
      injected: 0,
      replaced: 0,
      truncated: 0,
      partial: 0,
      errors: 0,
      lastRoundAt: '',
    };
    if (!this.statsEnabled) return this.snapshot();
    try {
      fs.mkdirSync(this.logDir, { recursive: true });
      const p = path.join(this.logDir, 'stats.json');
      const tmp = `${p}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(this.stats, null, 2), 'utf8');
      fs.renameSync(tmp, p);
    } catch (err) {
      this.logger.warn(
        `[recall-rebuild] 重置统计文件失败: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    return { ...this.stats };
  }
}

/** 给 verify 用的纯函数:从日志条目提取碎片对比段(原文 vs 重建)。 */
export function fragmentSample(entry: RebuildLogEntry): { original: string[]; rebuilt: string } {
  return { original: entry.fragments ?? [], rebuilt: entry.rebuilt };
}
