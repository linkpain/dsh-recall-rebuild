/**
 * 睡眠巩固引擎:把累积的待巩固碎片「聚类 → LLM 抽象 → 联想扩散 → 遗忘降权」。
 *
 * 触发与调度(index.ts 注册):
 * - 定时检查(checkIntervalMs)+ pending 达标(minFragments)且距上次巩固超过
 *   minIntervalMs 时才真正执行;
 * - 纯异步、绝不阻塞对话:失败(无模型路由/超时/解析失败)保留 pending 下次再试。
 *
 * 产出只写自己的巩固层目录(consolidated/),底层记忆库保持只读。
 */
import type { Context } from '@deepseek-ai/cordis';
import type { ConsolidateOptions } from './config.js';
import type { LoggerLike, MemoryStore } from './store.js';
import { type ConsolidatedStore } from './consolidated.js';
/** 一次巩固的执行结果(供调度与命令输出)。 */
export interface ConsolidationResult {
    /** 是否产生了新的巩固条目。 */
    produced: boolean;
    /** 本次处理的簇数。 */
    clusters: number;
    /** 产出的新条目数。 */
    entries: number;
    /** 进入 dormant 的条目数。 */
    decayed: number;
    /** 从 dormant 唤醒(恢复 active)的条目数。 */
    revived: number;
    /** 被新记忆取代(标记 superseded)的旧条目数。 */
    superseded: number;
    /** 与已有条目「同一件事又观察了一次」而被强化(而非新建)的次数。 */
    reinforced: number;
    /** 处理前的 pending 碎片数。 */
    pending: number;
    /** 本轮因超出 maxEntries 被容量淘汰的条目数(连同其联想边)。 */
    evicted: number;
    /** 本轮收敛掉的存量近义重复数(标记 superseded,可 edit 翻案)。 */
    deduped: number;
}
/**
 * 遗忘/唤醒扫描:决定这一轮谁睡着、谁醒来。
 *
 * 抽成独立函数(而不是留在 runConsolidation 里)是因为它有两个独立触发源:
 * 巩固轮(有 pending 才会跑)和纯遗忘轮(没 pending 也要跑)。0.1.32 的悬崖正是
 * 因为遗忘只挂在巩固轮上 —— 堆积不到 40 条碎片就不巩固,于是 84% 的记忆在
 * 同一个窗口里一夜之间全睡着,而没有任何一轮中间过程把它们摊开。
 *
 * 三个设计点:
 * 1. 入睡方向限流。一次只睡 forgetSleepBudget 条,按 keepScore 从低到高
 *    (最该忘的先忘)。这样「遗忘」重新变成分布在多轮里的过程,而不是一个
 *    时间点上的批量操作,评分高的条目天然最后才睡。
 * 2. 唤醒方向不限流。醒过来是恢复,永远比睡着安全;限流反而会把「又被提起」
 *    的证据压回去。
 * 3. superseded 完全不参与。被取代的旧事实既不该睡(它已经是地下状态),
 *    也不该醒(醒了就等于把刚纠正的错话重新说一遍)。
 */
export declare function runForgetScan(consolidated: ConsolidatedStore, opts: ConsolidateOptions, logger: LoggerLike, now: number): {
    decayed: number;
    revived: number;
};
/**
 * 执行一次巩固。返回执行结果;任何失败都不抛错:
 * 无路由/超时/解析失败 → 保留 pending,由调用方继续调度。
 */
export declare function runConsolidation(ctx: Context, _store: MemoryStore, consolidated: ConsolidatedStore, opts: ConsolidateOptions, logger: LoggerLike, 
/**
 * 本次巩固的「当前时刻」,仅供测试注入。
 *
 * 生产不传、走 Date.now()。但联想边带半衰期衰减,断言要验证「反复观察 12 轮后
 * 55 天仍扩散得出来」就必须能推进时钟;若测试只能贴着真实时间跑,这类跨时间
 * 行为就永远测不到——上一版联想扩散失效正是这样漏过去的。
 */
nowOverride?: number): Promise<ConsolidationResult>;
