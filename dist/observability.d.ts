import type { LoggerLike } from './store.js';
export interface RebuildLogEntry {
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
     * fallback = 重建失败(超时/空回复),退化为原文碎片注入。
     * raw 与 fallback 的正文形态相同,分开只因成因不同 —— 前者是用户的配置选择,
     * 后者是运行时的失败降级,统计与排障要能区分。
     */
    rebuiltFrom?: 'prefetch' | 'inline' | 'raw' | 'fallback';
    /** 重建正文是否因超 maxOutputChars 被截断(截断率是「最大长度是否够用」的唯一信号)。 */
    truncated?: boolean;
    /** 是否为超时抢救出的半截结果:内容真实但没写完(与 truncated 是两件事)。 */
    partial?: boolean;
    error?: string;
}
interface Stats {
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
export declare class RebuildLogger {
    private readonly logDir;
    private readonly enabled;
    private readonly includeFragments;
    private readonly logger;
    private roundNo;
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
        includeFragments: boolean;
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
        rebuiltFrom?: 'prefetch' | 'inline' | 'raw' | 'fallback';
        truncated?: boolean;
        partial?: boolean;
        error?: string;
        fragments?: string[];
    }): void;
    /**
     * 删除超过保留天数的按天日志文件。
     *
     * 只认自己写出来的命名(recall-YYYY-MM-DD.log),别的文件一律不碰 —— 用户可能把
     * logDir 指到一个共用目录,误删别人的日志比留着旧日志糟糕得多。
     */
    pruneOldLogs(): void;
    /** 原子写 stats.json(节流外也可主动调用)。 */
    flushStats(): void;
    /** 当前累计统计(读给宿主用)。 */
    snapshot(): Stats;
}
/** 给 verify 用的纯函数:从日志条目提取碎片对比段(原文 vs 重建)。 */
export declare function fragmentSample(entry: RebuildLogEntry): {
    original: string[];
    rebuilt: string;
};
export {};
