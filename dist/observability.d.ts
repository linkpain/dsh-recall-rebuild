import type { LoggerLike } from './store.js';
export type CacheState = 'hit' | 'miss' | 'off' | 'unused';
export interface RecallDetail {
    ts: string;
    round: number;
    cache: CacheState;
    mode: NonNullable<RebuildLogEntry['rebuiltFrom']> | 'none';
    latencyMs: number;
    candidates: {
        source: string;
        supplied: boolean;
        text?: string;
    }[];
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
    ts: string;
    round: number;
    userKey: string | null;
    isolation: string;
    query: string;
    hitCount: number;
    memoryIds: string[];
    fragments: string[];
    rebuilt: string;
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
    error?: string;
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
export declare function readStatsFile(logDir: string): Stats | null;
/**
 * 合并两份统计:计数取 max,lastRoundAt 取较新的时间戳。
 *
 * 为什么是 max 而不是相加:两份统计描述的是**同一段历史**的不同视图(内存里这份
 * 从种子开始累加,磁盘上那份可能来自更早的实例),相加会把同一轮数两次;
 * 取 max 最多保守地少算(本进程新增的轮次本来就在内存这份里),不会虚高。
 */
export declare function mergeStats(a: Stats, b: Stats | null): Stats;
export declare class RebuildLogger {
    private readonly logDir;
    private readonly enabled;
    private readonly statsEnabled;
    private readonly includeFragments;
    private readonly logger;
    private roundNo;
    private readonly previewText;
    private latest;
    /** 独立于日志开关，永远不回读历史文件。 */
    lastRecall(): RecallDetail | null;
    private stats;
    private lastStatsWrite;
    private readonly statsIntervalMs;
    /** 日志保留天数(0 = 永不清理);按天滚动的文件靠它兜住磁盘。 */
    private readonly retainDays;
    private lastPruneAt;
    private readonly pruneIntervalMs;
    constructor(opts: {
        logDir: string;
        enabled: boolean;
        statsEnabled?: boolean;
        includeFragments: boolean;
        previewText?: boolean;
        logger: LoggerLike;
        retainDays?: number;
    });
    /** 当前轮日志文件名(按天滚动)。 */
    private todayFile;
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
        diag?: {
            ttftMs?: number;
            genMs?: number;
            chars?: number;
            timedOutPhase?: 'ttfb' | 'gen';
        };
    }): void;
    /**
     * 删除超过保留天数的按天日志文件。
     *
     * 只认自己写出来的命名(recall-YYYY-MM-DD.log),别的文件一律不碰 —— 用户可能把
     * logDir 指到一个共用目录,误删别人的日志比留着旧日志糟糕得多。
     */
    pruneOldLogs(): void;
    /**
     * 原子写 stats.json(节流外也可主动调用)。
     *
     * 写之前先跟磁盘上的旧值逐字段取 max:多个进程/多次重启可能交替持有统计
     * (DSH 重启后新旧实例短暂共存),整体覆盖会让较大的一份白丢。取 max 对
     * 「只增计数器」是正确的合并,lastRoundAt 取较新的那个时间戳。
     */
    flushStats(): void;
    /** 当前累计统计(本进程内存,读给宿主用)。 */
    snapshot(): Stats;
    /**
     * 落盘后的累计统计(跨进程,即「这个插件一共跑了多少轮」)。
     *
     * 与 snapshot() 刻意分开:后者是本次进程的真实计数,不可能凭空造出来;
     * 前者是历史累计,可能落后最多 30s(flushStats 是节流写)。两个数字的语义不同,
     * 合并成一个会让「刚重启所以是 0」和「真的没跑过」分不清。
     */
    persistedStats(): Stats | null;
    /**
     * 把累计统计清零并立即落盘。
     *
     * 为什么需要显式入口:种子化 + max 合并之后计数器**只会增不会减**,
     * 没有清零手段就再也回不到 0(改坏一处就永远带着错的历史)。清理走这里,
     * 而不是让用户去 hand-edit stats.json —— 那条路会撞上 max 合并被写回来。
     */
    resetStats(): Stats;
}
/** 给 verify 用的纯函数:从日志条目提取碎片对比段(原文 vs 重建)。 */
export declare function fragmentSample(entry: RebuildLogEntry): {
    original: string[];
    rebuilt: string;
};
