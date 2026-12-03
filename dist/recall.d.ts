/**
 * agent/pre-step 注入控制:在每次模型推理前,
 * 1) 用会话末尾消息构建召回查询;
 * 2) 只读检索记忆库;
 * 3) LLM 重建为回忆片段;
 * 4) 以 user 消息形式注入,且**只追加在消息批次末尾**。
 *
 * 为什么必须是「末尾追加」而不是「头部插入」:
 * 提示词缓存按**逐字节前缀**命中。本 step 的批次(claimed + runtime-context)会被宿主原样
 * 追加进会话历史,于是下一次请求的前缀 = 上一次请求的 messages + 本次新消息。注入若插在
 * 头部(旧实现 `[injection, ...decision.messages]`),两个 step 的公共前缀长度直接归零,
 * 整段历史缓存每轮全废;插在中间(旧 replace 就地改写)则从改写点起截断前缀,代价同样巨大。
 * 追加到末尾时只有最后一条在变,前面所有历史逐字节不变 —— 这是唯一对缓存友好的位置。
 * 追加进去的注入本身会进入历史;下一轮注入的请求前缀仍以上一轮(含旧注入)开头,照样命中,
 * 只是回收不了「自己上一次注入」那一小段(约 1KB),属于可接受的固定成本。
 *
 * 与 dsh-prime-memory 的错开策略:
 * - source.kind 用 v4 语义 'plugin:recall-rebuild'(vs prime 的 'plugin:memory');
 * - strategy=replace:仅当本 step 批次里已存在**本插件自己**的注入(同 step 重试)时原位替换,
 *   位置不变、长度通常不变,前缀几乎无损;
 * - strategy=append:无条件追加新的一条。
 * 旧实现会去「原位替换其它插件的召回」,那等于改写历史中部的字节,是缓存杀手,已废弃。
 */
import type { Context } from '@deepseek-ai/cordis';
import type { RecallRebuildConfig } from './config.js';
import { type RebuildFailureReason } from './rebuild.js';
import type { LoggerLike, MemoryRecord, MemoryStore } from './store.js';
import { type NamespaceStore } from './namespace.js';
import type { RebuildLogger } from './observability.js';
import { type ConsolidatedStore } from './consolidated.js';
/**
 * 联想扩散的生产参数(单一事实源:recall 注入与 verify 断言共用,避免两处漂移)。
 *
 * hop1Min/hop2Min 取 0.5 而非 1:生产链路(consolidate.ts:216)只在「本轮新产出」的条目间连边,
 * 而条目 id 每次巩固都新生成,同一对 id 不会出现第二次 —— 边权因此恒为 1、累加分支永不执行。
 * 门槛若取 >=1,就只有写入那一瞬间能过,衰减一开始就归零,扩散实际从不触发。
 * 取 0.5 让 weight=1 的边在半个半衰期(30 天)内可见、60 天后自然淡出,与 LINK_HALF_LIFE_DAYS 对齐。
 */
export declare const DIFFUSE_OPTS: {
    readonly hop1Min: 0.5;
    readonly hop2Min: 0.5;
    readonly minScore: 1;
    readonly maxHop1: 2;
    readonly maxHop2: 1;
};
interface MsgLike {
    source?: {
        kind?: string;
        plugin?: string;
        form?: string;
    };
    content?: unknown;
}
/** 判断一条消息是否为其它插件(prime-memory 等)注入的原文召回。 */
export declare function isOtherPluginRecall(m: MsgLike): boolean;
/** 判断一条消息是否本插件自己注入过的召回(source.kind 由 buildInjectionMessage 产出)。 */
export declare function isOurInjection(m: MsgLike): boolean;
/**
 * 把注入消息追加到批次末尾 —— 唯一对提示词缓存友好的位置(理由见文件头注释)。
 * 绝不插头部、绝不改写历史中部:那会让逐字节前缀在注入点断开,整段历史缓存全废。
 */
export declare function appendInjection(messages: MsgLike[], injection: MsgLike): MsgLike[];
/** 过滤后短于这个长度就认为「这一轮没有可检索的人话」。 */
export declare const MIN_QUERY_CHARS = 4;
/**
 * 清掉一条消息里的非对话成分:包装标签剥掉、纯事件/工具消息整条丢弃。
 * 返回空串表示这条消息完全不可用。
 */
export declare function sanitizeQueryText(raw: string): string;
/**
 * 用会话末尾消息构建召回查询(去重、截断预算)。
 *
 * 只取「人说的话」:本插件自己的注入(以及别的插件的原文召回)在下一轮已经躺在历史里,
 * 把它们算进查询会形成自我强化回路 —— 上一轮召回到什么,这一轮的检索词就像什么,
 * 于是下一轮又召回同一批,越滚越偏。先剔除注入、再取末尾窗口,顺带让窗口不被注入挤占。
 *
 * 还要剔除「不是人说的话」:工具回执、插件事件(checkpoint 之类)整条丢掉,
 * 否则检索器会为一段 unfenced 的工具输出去找语义相近的记忆。
 * 过滤后剩不下 4 个字符,就当作这一轮没什么可检索的,直接不注入。
 */
export declare function buildRecallQuery(messages: MsgLike[] | undefined, cfg: RecallRebuildConfig): string;
/**
 * 预取未命中时的行为。
 *
 * 0.1.31 及以前这里是布尔 `prefetchFallback`(true=当轮阻塞补算 / false=空一轮)。
 * 线上日志回放否掉了那个二选一的前提:给阻塞补算 3500ms 预算,LLM 重建
 * **一次都没有完整成功**(96 轮里成功的 3 次耗时 4194/4323/5005ms),
 * 8 轮补算里 6 轮最终降级成原文碎片 —— 等 3.9 秒的产出与不等完全一样。
 * 于是默认改成 'raw'(0 等待 + 原文直出),同时保留 'wait'/'skip' 给愿意换的人。
 */
export declare function prefetchFallbackMode(cfg: RecallRebuildConfig): 'raw' | 'wait' | 'skip';
/** 预取缓存键:同一批候选记忆 + 同一个用户 = 同一次重建。 */
export declare function prefetchKey(memories: MemoryRecord[], userKey: string | null): string;
/**
 * 近似命中:同一用户、足够新、且候选记忆重叠度够高时,复用上一次预取。
 *
 * 为什么需要这一档:候选 id 集合每轮都在变(实测相邻两轮 Jaccard 中位 0.67、
 * 只有 35% 完全相同),严格按 id 集合匹配的命中率上限就是那个 35%。
 * 若 miss 一律回落到阻塞式重建,绝大多数轮次又要干等 6 秒 —— 这正是预取要消除的东西。
 * 近似命中用「同一批候选的绝大部分」换 0 等待:重叠度 ≥30% 说明讲的是同一件事,
 * 重建出的回忆即使依据略旧也仍然切题;同时照常为**精确键**排一次后台重建,
 * 让下一轮能落到第一档。
 */
export declare const PREFETCH_APPROX_TTL_MS: number;
export declare const PREFETCH_APPROX_OVERLAP = 0.2;
/** 等所有在飞的预取落定(测试与优雅关闭用;生产链路不等它)。 */
export declare function flushRecallPrefetch(): Promise<void>;
/** 取一个键上次预取的失败原因(没有则 undefined)。 */
export declare function takePrefetchFailure(key: string): RebuildFailureReason | undefined;
/** 清空预取缓存(测试用)。 */
export declare function resetRecallPrefetch(): void;
/** 去重窗口:超过这个时长的注入记录视为过期(记忆本身没变,但场景大概率变了)。 */
export declare const DEDUPE_TTL_MS: number;
/** 清空去重状态(仅测试用)。 */
export declare function resetRecentInjection(): void;
/** 记录本轮真正注入的记忆 id。 */
export declare function rememberInjected(agentKey: string, ids: string[], now: number): void;
/**
 * 把「窗口内已注入过」的候选降到末尾(稳定排序,其余相对顺序不变)。
 * 不删除:若本轮只有这些候选,仍然要注入,只是不再抢占头部位置。
 */
export declare function demoteRecentlyInjected(memories: MemoryRecord[], agentKey: string, now: number): MemoryRecord[];
/** 降级正文里判「同一条被检索成两份」的相似度门槛(2-gram Jaccard)。 */
export declare const RAW_DEDUPE_SIMILARITY = 0.75;
/** 单一类型最多占用预算的比例,防止一整类条目把窗口塞满(实测「巩固记忆」会占满)。 */
export declare const RAW_MAX_GROUP_SHARE = 0.6;
/**
 * 把检索到的碎片原文拼成注入正文(重建被关掉 / 重建失败时的降级形态)。
 *
 * 关掉重建不该等于关掉插件:原文碎片虽然不如重建叙述连贯,但仍然是有用的记忆;
 * 直接丢掉它只会让「关重建」变成「记忆消失」—— 这正是旧实现的问题。
 *
 * 但「把检索结果原样倒进去」也不算记忆。线上 79 轮里有 33% 的轮次走这条降级路径,
 * 实测输出是这样:
 *
 *   - [stable-fact](巩固记忆) 卡片更新有两条链路:…
 *   - [stable-fact](巩固记忆) 卡片更新分两条链路:…     ← 同一条的三个说法
 *   - [stable-fact](巩固记忆) 卡片更新走两条独立链路:…
 *   - [lingshu](contextual) 现在继续推进,应该解决哪个问题了…   ← 用户原话,不是记忆
 *   - [mnemon](active) <一整篇文档标题+摘要>…
 *
 * 三个问题:①同一件事的多个说法各占一行,把预算吃光;②某一类条目(巩固/文档)能
 * 独占整个窗口;③最后一行常被 `slice` 从中间砍断,读起来像乱码。
 * 这版按「去重 → 分组配额 → 句读截断」处理,顺序是相关度(priority)降序。
 */
export declare function buildRawInjectionText(memories: MemoryRecord[], maxChars: number): string;
export declare function registerRecallRebuild(ctx: Context, store: MemoryStore, cfg: RecallRebuildConfig, logger: LoggerLike, namespaces?: NamespaceStore, obsLog?: RebuildLogger, consolidated?: ConsolidatedStore): void;
export {};
