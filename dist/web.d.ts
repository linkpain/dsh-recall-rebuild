import type { Context } from '@deepseek-ai/cordis';
import type { ConsolidatedMemory, ConsolidatedStore, LinkGraph } from './consolidated.js';
import { evictByScore, keepScore } from './consolidated.js';
import type { LoggerLike, MemoryRecord, MemoryStore } from './store.js';
import type { RecallRebuildConfig } from './config.js';
/** 路由前缀:页面 /recall-rebuild/sea/,数据 /recall-rebuild/sea/data。 */
export declare const SEA_ROUTE_PREFIX = "/recall-rebuild";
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
export { keepScore, evictByScore };
/**
 * 巩固层 → 渲染器数据(纯函数,verify.mjs 直接断言)。
 *
 * 三条规则:
 * - 节点按 createdAt 升序输出,超出 maxNodes 时按 keepScore **丢最低分 + 最老的**(见下方 evictByScore);
 * - 联想边去重成无向边(links.json 里 A→B 与 B→A 都存,画两遍就是重叠线);
 * - 边权按 effectiveWeight 衰减后再压到 0.15–1(原始 weight 是强化次数,可能远大于 1)。
 */
export declare function buildSeaGraph(memories: ConsolidatedMemory[], links: LinkGraph, opts: {
    now: number;
    maxNodes: number;
}): SeaGraph;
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
export declare function buildRawSeaGraph(records: MemoryRecord[], opts: {
    now: number;
    maxNodes: number;
    linkThreshold?: number;
    topK?: number;
}): SeaGraph;
/**
 * 请求是否来自可信浏览器上下文。
 * 与 dsh-mcp-connector/lib/web.js:116 同一套规则(不共享代码:那是别的插件的私有实现)。
 */
export declare function isTrustedWebRequest(request: {
    headers?: Record<string, unknown>;
}, trustedHosts?: readonly string[]): boolean;
/**
 * 把 URL 路径映射到 ui/ 下的真实文件;任何越界(../)一律拒绝。
 * 目录请求回落到 sea.html,所以 /recall-rebuild/sea/ 与 /recall-rebuild/sea 都能开。
 */
export declare function resolveUiFile(rel: string): {
    ok: true;
    path: string;
} | {
    ok: false;
};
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
/**
 * 挂载识海路由。webServer 是可选依赖:
 * 纯对话部署(无 HTTP 服务)下 ctx.inject 的回调永不触发,插件其余部分照常工作。
 *
 * webStartup / webRuntime 是同一个服务的两代名字(alpha.1 之后改名),两个都注入,
 * 谁先就绪用谁 —— 照抄 dsh-mcp-connector 的 reconcile 做法,避免新旧宿主各挂一遍。
 */
export declare function mountSeaWeb(ctx: Context, getStores: () => {
    consolidated: ConsolidatedStore;
    memory: MemoryStore;
}, opts: SeaWebOptions): void;
