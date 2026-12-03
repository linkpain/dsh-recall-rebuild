/**
 * 重建式回忆引擎:把检索到的记忆碎片交给 LLM「生成式重建」为
 * 带语境/情绪/时间感的回忆片段,替代原文或摘要注入。
 *
 * 与"蒸馏"的区别:这里不做压缩、不做归纳入库,只做"回忆"——
 * 每轮按当前对话现场重建一段叙述,输出即用即弃,不写回任何存储。
 */
import type { Context } from '@deepseek-ai/cordis';
import type { RebuildOptions } from './config.js';
import type { LoggerLike, MemoryRecord } from './store.js';
export interface RebuildResult {
    /** 重建后的回忆片段正文。 */
    text: string;
    /** 依据的记忆来源 id(用于注入标注)。 */
    sourceIds: string[];
    /** 是否因超 maxOutputChars 被截断(日志据此统计截断率,正文已带引流后缀)。 */
    truncated?: boolean;
    /** 是否为超时抢救出来的半截结果(内容真实但没写完)。 */
    partial?: boolean;
}
export interface ModelRoute {
    provider: string;
    model: string;
}
/**
 * 重建失败的四个原因。为什么要把它们分开:预取 miss 的日志原来只有一句「未命中」,
 * 而「没排上」「排队了但超时」「跑完了但模型返回空」是完全不同的问题 ——
 * 超时要去调 timeoutMs,返回空要去查 prompt,查不出原因就只能瞎猜。
 * 调用方传一个空对象进去,失败时由 rebuildMemory 填。
 */
export type RebuildFailureReason = 'noroute' | 'empty' | 'timeout' | 'error';
export interface RebuildDiagnostics {
    reason?: RebuildFailureReason;
    /**
     * 首字耗时(ms):从发起请求到收到第一个 text-delta。
     *
     * 为什么要单独量它:线上 16 轮阻塞重建里,4 次完整成功耗时 4323/5005ms、产出
     * 558~725 字;而失败的几次里有一次只产出 44 字却花了 4194ms —— 44 字按实测
     * 生成速率(≈110~170 字/秒)只要 0.3 秒,剩下的 3.9 秒全是「首字之前」。
     * 也就是说短预算失败的主因不是「写不完」,而是「还没开口」;只把 maxOutputChars
     * 调小、或只把 timeoutMs 调大,都在治错的那一半。没有这个数就只能盲调。
     */
    ttftMs?: number;
    /** 生成耗时(ms):首字之后到流结束。与 ttftMs 相加才是整次重建的真实成本。 */
    genMs?: number;
    /** 实际产出的正文字数(抢救出的半截也算),用来算真实生成速率。 */
    chars?: number;
    /**
     * 超时发生在哪一段:'ttfb' = 还没开口就超了(要调 ttfbTimeoutMs),
     * 'gen' = 开口了但没写完(要调 timeoutMs 或 maxOutputChars)。
     * 只报「超时」等于没说 —— 这两段的修法完全相反。
     */
    timedOutPhase?: 'ttfb' | 'gen';
}
/**
 * 按配置生成重建提示词。
 *
 * 篇幅必须跟着 `rebuild.maxOutputChars` 走,不能再写死:以前这里硬编码 400 字,
 * 而配置上限早已放到 800,结果是模型自己把话说完就停,800 的预算永远用不上,
 * 截断逻辑长期空转;用户调大上限也没有任何效果(实测注入 p50 453 字、max 600)。
 * 这里留 10% 余量:模型对字数只有模糊感觉,写到「约 N 字」常常略微超一点,
 * 留出余量可以让「正常写完」落在上限内,避免末尾被硬切。
 */
export declare function buildRebuildSystem(maxOutputChars: number): string;
/** 从宿主解析默认模型路由(agentDefaultModel 是可选服务,缺失时返回 undefined)。 */
export declare function resolveModelRoute(ctx: Context): ModelRoute | undefined;
/**
 * 执行一次重建式回忆。任何失败(无路由/超时/流中断/空输出)返回 undefined,
 * 由调用方安全跳过本轮——重建是增强,绝不能阻塞对话。
 */
export declare function rebuildMemory(ctx: Context, memories: MemoryRecord[], query: string, opts: RebuildOptions, signal: AbortSignal | undefined, logger: LoggerLike, diag?: RebuildDiagnostics): Promise<RebuildResult | undefined>;
