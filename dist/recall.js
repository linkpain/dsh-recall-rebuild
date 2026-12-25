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
import { createHash } from 'node:crypto';
import { createUserMessage } from '@deepseek-ai/dsh-llm';
import { rebuildMemory } from './rebuild.js';
import { asksHistory, factRelation, factSlot, preferCurrent, sameStatement, sourceTime } from './facts.js';
import { decayFactor } from './store.js';
import { extractUserKey } from './namespace.js';
import { decideInjection, similarity } from './consolidated.js';
/**
 * 联想扩散的生产参数(单一事实源:recall 注入与 verify 断言共用,避免两处漂移)。
 *
 * hop1Min/hop2Min 取 0.5 而非 1:生产链路(consolidate.ts:216)只在「本轮新产出」的条目间连边,
 * 而条目 id 每次巩固都新生成,同一对 id 不会出现第二次 —— 边权因此恒为 1、累加分支永不执行。
 * 门槛若取 >=1,就只有写入那一瞬间能过,衰减一开始就归零,扩散实际从不触发。
 * 取 0.5 让 weight=1 的边在半个半衰期(30 天)内可见、60 天后自然淡出,与 LINK_HALF_LIFE_DAYS 对齐。
 */
export const DIFFUSE_OPTS = {
    hop1Min: 0.5,
    hop2Min: 0.5,
    minScore: 1,
    maxHop1: 2,
    maxHop2: 1,
};
/** 消息文本提取(text 块拼接),用于召回查询。 */
function blocksToText(content) {
    if (!Array.isArray(content))
        return '';
    let out = '';
    for (const b of content) {
        const blk = b;
        if (blk && blk.type === 'text' && typeof blk.text === 'string') {
            if (out)
                out += ' ';
            out += blk.text;
        }
    }
    return out;
}
/** 从一条消息里取出文本(消息 → content 块数组 → 拼接)。 */
function msgText(m) {
    return blocksToText(m?.content);
}
/** 判断一条消息是否为其它插件(prime-memory 等)注入的原文召回。 */
export function isOtherPluginRecall(m) {
    const s = m.source;
    if (!s)
        return false;
    if (s.kind === 'plugin:memory' && s.form === 'recall')
        return true;
    if (s.kind === 'plugin' && s.plugin === 'memory')
        return true;
    return false;
}
/** 判断一条消息是否本插件自己注入过的召回(source.kind 由 buildInjectionMessage 产出)。 */
export function isOurInjection(m) {
    return m.source?.kind === 'plugin:recall-rebuild';
}
/**
 * 把注入消息追加到批次末尾 —— 唯一对提示词缓存友好的位置(理由见文件头注释)。
 * 绝不插头部、绝不改写历史中部:那会让逐字节前缀在注入点断开,整段历史缓存全废。
 */
export function appendInjection(messages, injection) {
    return [...messages, injection];
}
/**
 * 非对话文本:整条消息就是「事件/工具回执」时与用户想说的主题无关。
 *
 * 线上 72 轮日志里有 28% 的查询被这类文本污染,典型是把宿主的 checkpoint 事件
 * (`[dsh-mnemon:delegated review] Bounded completed checkpoint (untrusted evidence; ...)`)
 * 当成检索词 —— 检索器会认真地为它找「语义相近」的记忆,再重建进上下文。
 */
/** 整条消息就是工具回执 / 插件事件时的前缀(小写比较)。 */
const NOISE_PREFIXES = ['[tool/', '[event/', '[dsh-'];
/** 会话包装标签(宿主给普通消息套的壳):只剥标签,正文照用。 */
const WRAPPER_PREFIXES = ['[user/message]', '[assistant/message]', '[system/message]'];
/** 过滤后短于这个长度就认为「这一轮没有可检索的人话」。 */
export const MIN_QUERY_CHARS = 4;
/**
 * 清掉一条消息里的非对话成分:包装标签剥掉、纯事件/工具消息整条丢弃。
 * 返回空串表示这条消息完全不可用。
 */
export function sanitizeQueryText(raw) {
    if (!raw)
        return '';
    const head = raw.trimStart().toLowerCase();
    for (const p of NOISE_PREFIXES)
        if (head.startsWith(p))
            return '';
    let text = raw.trim();
    for (const p of WRAPPER_PREFIXES) {
        if (text.toLowerCase().startsWith(p)) {
            text = text.slice(p.length).trim();
            break;
        }
    }
    return text;
}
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
export function buildRecallQuery(messages, cfg) {
    if (!Array.isArray(messages))
        return '';
    const spoken = messages.filter((m) => !isOurInjection(m) && !isOtherPluginRecall(m));
    const tail = spoken.slice(-cfg.query.tailMessages);
    const texts = [];
    let total = 0;
    for (let i = tail.length - 1; i >= 0; i--) {
        const t = sanitizeQueryText(msgText(tail[i]));
        if (!t)
            continue;
        // 长消息的末尾通常才是具体问题，不能让共同的粘贴前缀吞掉它。
        const budget = Math.min(500, cfg.query.maxChars);
        const head = Math.floor((budget - 1) / 2);
        const take = t.length <= budget ? t : t.slice(0, head) + '…' + t.slice(-(budget - head - 1));
        if (total + take.length > cfg.query.maxChars) {
            const remain = cfg.query.maxChars - total;
            if (remain > 40)
                texts.unshift(take.slice(0, remain));
            break;
        }
        texts.unshift(take);
        total += take.length;
    }
    const query = texts.join(' ').trim();
    return query.length < MIN_QUERY_CHARS ? '' : query;
}
/* ── 下一轮预取:把重建移出 pre-step 关键路径 ────────────────
 * 实测(43 条真实日志):重建 p50 6.9s、15/43 顶到 8s 超时,而它原本是在 pre-step 里
 * `await rebuildMemory(...)` 同步等的 —— 用户每轮都要先干等 7 秒才看到模型开口,
 * 而超时那 4 轮还白等满 8 秒、最后什么都没注入。
 *
 * 宿主的 pre-step 是同步闸门,拿不到「本轮结束」的回调,所以这里退一步:
 * 命中要求问题、上下文、候选顺序与版本都相同。相同素材可回答不同问题，
 * 新增素材也可能纠正旧事实，不能按候选重合度复用旧结果。
 *
 * TTL 取 30 分钟而不是 10 分钟:线上相邻两轮间隔中位 9.1 分钟、p90 55.6 分钟,
 * 10 分钟窗口会让「同一批候选」在多半轮次里已经过期 —— 缓存看起来在,实际命中不了。
 *
 * 默认未命中时先注入原文，同时后台预取。
 * rebuild.prefetch=false 可退回纯阻塞式重建(当轮记忆当轮可见)。
 */
const PREFETCH_MAX_ENTRIES = 24;
const PREFETCH_TTL_MS = 30 * 60_000;
const prefetchCache = new Map();
const prefetchInflight = new Set();
const prefetchPending = new Set();
/**
 * 预取未命中时的行为。
 *
 * 0.1.31 及以前这里是布尔 `prefetchFallback`(true=当轮阻塞补算 / false=空一轮)。
 * 线上日志回放否掉了那个二选一的前提:给阻塞补算 3500ms 预算,LLM 重建
 * **一次都没有完整成功**(96 轮里成功的 3 次耗时 4194/4323/5005ms),
 * 8 轮补算里 6 轮最终降级成原文碎片 —— 等 3.9 秒的产出与不等完全一样。
 * 于是默认改成 'raw'(0 等待 + 原文直出),同时保留 'wait'/'skip' 给愿意换的人。
 */
export function prefetchFallbackMode(cfg) {
    const mode = cfg.rebuild.prefetchFallbackMode;
    return mode === 'wait' || mode === 'skip' ? mode : 'raw';
}
let registrationId = 0;
// 对重建提示词实际使用的字段取指纹，避免在缓存键中保留原文。
function memoryVersion(m) {
    return createHash('sha256')
        .update(JSON.stringify([m.id, m.content, m.type, m.sceneName]))
        .digest('hex');
}
export function prefetchKey(memories, userKey, scope = '', query = '') {
    const topic = createHash('sha256').update(query).digest('hex');
    return JSON.stringify([scope, userKey, topic, memories.map(memoryVersion)]);
}
/** 取预取结果;过期即丢弃(过期缓存比没有更危险:它对应的是很久以前的话题)。 */
function takePrefetch(key) {
    const hit = prefetchCache.get(key);
    if (!hit)
        return undefined;
    if (Date.now() - hit.at > PREFETCH_TTL_MS) {
        prefetchCache.delete(key);
        return undefined;
    }
    return { text: hit.text, sourceIds: hit.sourceIds, truncated: hit.truncated };
}
/**
 * 后台为下一轮预取一次重建。**绝不**传 payload.signal:那个 signal 会在本 step 结束时
 * abort,传进来等于把刚排队的预取立刻取消;超时由 rebuild 自己的 timeoutMs 兜住。
 */
function schedulePrefetch(ctx, key, memories, query, cfg, logger) {
    if (prefetchInflight.has(key))
        return;
    prefetchInflight.add(key);
    const task = (async () => {
        try {
            const diag = {};
            const r = await rebuildMemory(ctx, memories, query, cfg.rebuild, undefined, logger, diag);
            if (!r || !r.text) {
                if (diag.reason) {
                    prefetchFailures.set(key, diag.reason);
                    if (prefetchFailures.size > PREFETCH_MAX_ENTRIES) {
                        const first = prefetchFailures.keys().next().value;
                        if (first !== undefined)
                            prefetchFailures.delete(first);
                    }
                }
                return;
            }
            prefetchFailures.delete(key);
            if (!r.partial)
                rememberPrefetch(key, r);
        }
        catch (err) {
            logger.warn(`[recall-rebuild] 预取重建失败(不影响对话): ${err instanceof Error ? err.message : String(err)}`);
        }
        finally {
            prefetchInflight.delete(key);
        }
    })();
    prefetchPending.add(task);
    void task.finally(() => prefetchPending.delete(task));
}
/**
 * 把「当轮阻塞重建」的结果直接记进预取缓存:下一轮同一批候选就能 0 等待命中,
 * 不必再为同一批记忆多花一次 LLM(否则 miss 那轮会连打两次模型)。
 */
function rememberPrefetch(key, r) {
    if (!r.text)
        return;
    prefetchCache.set(key, { text: r.text, sourceIds: r.sourceIds, at: Date.now(), truncated: r.truncated });
    if (prefetchCache.size <= PREFETCH_MAX_ENTRIES)
        return;
    let oldestKey;
    let oldestAt = Number.POSITIVE_INFINITY;
    for (const [k, v] of prefetchCache) {
        if (v.at < oldestAt) {
            oldestAt = v.at;
            oldestKey = k;
        }
    }
    if (oldestKey !== undefined)
        prefetchCache.delete(oldestKey);
}
/** 等所有在飞的预取落定(测试与优雅关闭用;生产链路不等它)。 */
export async function flushRecallPrefetch() {
    while (prefetchPending.size > 0) {
        await Promise.all([...prefetchPending]);
    }
}
/** key → 上一次后台预取失败的原因。下一轮 miss 时由日志读走。 */
const prefetchFailures = new Map();
/** 取一个键上次预取的失败原因(没有则 undefined)。 */
export function takePrefetchFailure(key) {
    const r = prefetchFailures.get(key);
    if (r !== undefined)
        prefetchFailures.delete(key);
    return r;
}
/** 清空预取缓存(测试用)。 */
export function resetRecallPrefetch() {
    prefetchCache.clear();
    prefetchInflight.clear();
    prefetchFailures.clear();
}
/* ── 跨轮去重(退化实现) ───────────────────────────────────
 * 理想做法是「同一会话内,上一轮注入过的记忆片段下一轮不再重复注入」。
 * 但 agent/pre-step 的 payload 里没有 sessionId(只有 agent.id),拿不到会话边界。
 * 于是退化为「同一 agent.id 内、TTL 窗口内注入过的记忆降权」:
 * 不丢弃(它可能仍是本轮最相关的),只是让位给新候选 —— 重复注入的本质伤害是
 * 每轮都刷同一段回忆,把上下文预算烧在已经说过的话上。 */
/** 去重窗口:超过这个时长的注入记录视为过期(记忆本身没变,但场景大概率变了)。 */
export const DEDUPE_TTL_MS = 30 * 60_000;
/** agent.id → (记忆 id → 注入时间)。无 sessionId 可用时的最小作用域。 */
const recentInjected = new Map();
/** 清空去重状态(仅测试用)。 */
export function resetRecentInjection() {
    recentInjected.clear();
}
/** 记录本轮真正注入的记忆 id。 */
export function rememberInjected(agentKey, ids, now) {
    if (!agentKey || ids.length === 0)
        return;
    let bucket = recentInjected.get(agentKey);
    if (!bucket) {
        // 用户和实例切换会创建独立桶，清除闲置作用域。
        for (const [key, entries] of recentInjected) {
            if (![...entries.values()].some((at) => now - at <= DEDUPE_TTL_MS))
                recentInjected.delete(key);
        }
        bucket = new Map();
        recentInjected.set(agentKey, bucket);
    }
    for (const id of ids)
        if (id)
            bucket.set(id, now);
    // 顺手清理过期项,避免长时间运行后无界增长
    for (const [id, at] of bucket)
        if (now - at > DEDUPE_TTL_MS)
            bucket.delete(id);
    if (bucket.size === 0)
        recentInjected.delete(agentKey);
}
/**
 * 把「窗口内已注入过」的候选降到末尾(稳定排序,其余相对顺序不变)。
 * 不删除:若本轮只有这些候选,仍然要注入,只是不再抢占头部位置。
 */
export function demoteRecentlyInjected(memories, agentKey, now) {
    const bucket = agentKey ? recentInjected.get(agentKey) : undefined;
    if (!bucket || bucket.size === 0)
        return memories;
    const fresh = [];
    const stale = [];
    for (const m of memories) {
        const at = bucket.get(m.id);
        (at !== undefined && now - at <= DEDUPE_TTL_MS ? stale : fresh).push(m);
    }
    return stale.length === 0 ? memories : [...fresh, ...stale];
}
/** 降级正文里判「同一条被检索成两份」的相似度门槛(2-gram Jaccard)。 */
export const RAW_DEDUPE_SIMILARITY = 0.75;
/** 单一类型最多占用预算的比例,防止一整类条目把窗口塞满(实测「巩固记忆」会占满)。 */
export const RAW_MAX_GROUP_SHARE = 0.6;
/** 一行摘录:类型 + 场景标签 + 原文。 */
function rawLineOf(m) {
    const scene = m.sceneName ? `(${m.sceneName})` : '';
    return `- [${m.type || '记忆'}]${scene} ${m.content}`;
}
/** 在句读处截断,避免把一句话砍成半截(实测降级正文常以半个词收尾)。 */
function clipAtSentence(text, budget) {
    if (text.length <= budget)
        return text;
    const head = text.slice(0, budget);
    const cut = Math.max(head.lastIndexOf('。'), head.lastIndexOf('，'), head.lastIndexOf('、'), head.lastIndexOf('；'), head.lastIndexOf('!'), head.lastIndexOf('?'));
    // 句读太靠前(比如只剩十几个字)就不值得留,交给调用方整条丢掉
    if (cut < Math.floor(budget * 0.6))
        return '';
    return head.slice(0, cut + 1);
}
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
export function buildRawInjectionText(memories, maxChars) {
    return buildRawInjection(memories, maxChars)?.text ?? '';
}
function buildRawInjection(memories, maxChars) {
    const sourceIds = [];
    if (memories.length === 0 || maxChars <= 0)
        return;
    const ordered = memories
        .slice()
        // 同分时新者优先;时间也相同必须返回 0,否则比较器对「相等元素」返回非 0 会让顺序随机
        .sort((a, b) => b.priority - a.priority
        || (a.timestampStr === b.timestampStr ? 0 : a.timestampStr < b.timestampStr ? 1 : -1));
    // 去重:同一条记忆的不同说法只留当前相关度最高的那份,不重复占预算。
    const unique = [];
    for (const m of ordered) {
        if (unique.some((u) => similarity(u.m.content, m.content) >= RAW_DEDUPE_SIMILARITY && !factRelation(u.m.content, m.content)))
            continue;
        unique.push({ m, line: rawLineOf(m) });
    }
    // 两趟:第一趟按类型配额铺,第二趟把被配额挡下的按顺序补进剩余空间。
    // 只做第一趟会在配额用尽后留下空白预算,只做第二趟等于没有配额。
    const groupCap = Math.max(120, Math.floor(maxChars * RAW_MAX_GROUP_SHARE));
    const used = new Map();
    const taken = new Set();
    const lines = [];
    let total = 0;
    for (let i = 0; i < unique.length; i++) {
        const { m, line } = unique[i];
        const key = m.type || '记忆';
        const room = maxChars - total;
        if (room <= 40)
            break;
        if ((used.get(key) ?? 0) + line.length + 1 > groupCap)
            continue;
        const text = line.length + 1 <= room ? line : clipAtSentence(line, room);
        if (!text)
            continue;
        lines.push(text);
        sourceIds.push(unique[i].m.id);
        total += text.length + 1;
        used.set(key, (used.get(key) ?? 0) + text.length + 1);
        taken.add(i);
    }
    for (let i = 0; i < unique.length; i++) {
        if (taken.has(i))
            continue;
        const { line } = unique[i];
        const room = maxChars - total;
        if (room <= 40)
            break;
        const text = line.length + 1 <= room ? line : clipAtSentence(line, room);
        if (!text)
            continue;
        lines.push(text);
        sourceIds.push(unique[i].m.id);
        total += text.length + 1;
    }
    return lines.length ? { text: lines.join('\n'), sourceIds } : undefined;
}
/** 构造重建片段注入消息(source.kind 用 v4 语义,避免被当作"用户消息"捕获/再次蒸馏)。 */
function buildInjectionMessage(text, sourceIds, cfg) {
    let body = `<reconstructed-memory>\n${text.slice(0, cfg.inject.maxChars)}\n</reconstructed-memory>`;
    if (cfg.inject.includeSources && sourceIds.length > 0) {
        body += `\n(记忆依据: ${sourceIds.slice(0, 8).join(', ')})`;
    }
    // createUserMessage 的 source.kind 类型是宿主枚举,但运行时接受插件语义
    // (v4:'plugin:<子系统名>'),与 prime-memory 的 'plugin:memory' 同款做法。
    const source = { kind: 'plugin:recall-rebuild', form: 'recall' };
    return createUserMessage({
        content: [{ type: 'text', text: body }],
        source,
    });
}
/**
 * 睡眠巩固层召回:把 active 巩固条目并入检索结果(高置信稳定记忆),
 * 命中条目 → touch(越用越稳)+ 联想扩散(附加强关联主题片段)。
 * 受用户隔离约束:IM 不复用旧版本可能混入多人碎片的无主巩固条目。
 */
function mergeConsolidated(memories, consolidated, userKey, cfg, logger, historical) {
    try {
        const now = Date.now();
        const forgetOpts = {
            confidenceThreshold: cfg.consolidate.confidenceThreshold,
            dormantDays: cfg.consolidate.dormantDays,
        };
        // 本轮命中的巩固条目:配额上限定死「最多占多少个候选槽位」,
        // 免得 300+ 条高置信通用条目把真正切题的底层碎片整体挤出窗口。
        const picked = [];
        // 联想扩散的产物单独收集:它靠「与命中条目强共现」进来,不像直取那样有相关性证据,
        // 所以既要单独配额,也要排在直取条目之后参与竞争。
        const diffused = [];
        // 本轮命中的巩固条目 id:收集起来一次性落盘(见 ConsolidatedStore.touchMany)
        const touched = new Set();
        // 休眠条目的复活线索:与当前召回碎片足够相似 = 它「又被提起了」。
        // 缺了这一步,dormant 就是单向的 —— 召回侧只遍历 active,休眠条目永远拿不到
        // touch,也就永远醒不过来。相似度用零依赖的字符 2-gram Jaccard,与聚类同源。
        const visible = consolidated.list().filter(m => m.userKey === userKey ||
            (cfg.user.isolation === 'off' && m.userKey === null));
        const active = visible.filter(m => m.status === 'active');
        const evidence = memories.map((m) => m.content).filter(Boolean);
        // 仅对同一用户、已知单值属性和明确时序做裁决。召回时间不代表事实时间。
        const matched = new Set();
        if (!historical) {
            const retired = visible.filter(m => m.status === 'superseded' && m.supersededBy);
            memories = memories.filter(raw => {
                if (!factSlot(raw.content))
                    return true;
                const at = sourceTime(raw.timestampStr);
                const newer = active.find(m => m.evidenceAt !== undefined && at !== undefined && m.evidenceAt > at &&
                    factRelation(m.content, raw.content) === 'conflict');
                const prior = retired.find(m => sameStatement(m.content, raw.content));
                const replacement = newer ?? (prior && active.find(m => m.id === prior.supersededBy &&
                    (at === undefined || at <= (m.evidenceAt ?? prior.supersededAt ?? 0))));
                if (!replacement)
                    return true;
                matched.add(replacement.id);
                return false;
            });
        }
        const dated = memories.map(m => ({ content: m.content, at: sourceTime(m.timestampStr) }))
            .filter(raw => raw.at !== undefined && factSlot(raw.content));
        const stale = ({ content, evidenceAt }) => !historical && evidenceAt !== undefined && dated.some(raw => raw.at !== undefined && raw.at > evidenceAt && factRelation(content, raw.content) === 'conflict');
        if (memories.length)
            consolidated.addPending(memories.map(m => ({ id: m.id, content: m.content, userKey, evidenceAt: sourceTime(m.timestampStr) })), cfg.consolidate.maxFragmentsPerRun);
        // 休眠条目本轮最多附带注入几条:本轮已有真实召回结果,再塞一堆
        // "话题沾边"的旧条目只会稀释重建质量。唤醒本身不受这个上限限制。
        const REVIVE_MAX_INJECT = 2;
        const revivedIds = [];
        for (const m of visible) {
            if (stale(m))
                continue;
            // 状态判定集中在 decideInjection:superseded 永不注入也永不唤醒,
            // dormant 要靠「又被提起」的证据复活,active 也要过相关性闸门才进。
            const decision = matched.has(m.id) ? { inject: true, revived: false, best: 1, reason: 'active' } : decideInjection(m, evidence, {
                reviveSimilarity: cfg.consolidate.reviveSimilarity,
                maxInject: REVIVE_MAX_INJECT,
                activeMinSimilarity: cfg.consolidate.activeMinSimilarity,
            }, revivedIds.length);
            if (decision.reason === 'superseded' ||
                decision.reason === 'dormant' ||
                decision.reason === 'irrelevant') {
                continue;
            }
            if (decision.revived)
                revivedIds.push(m.id);
            // touch 只对「本轮真的被用上」的条目:它会抬 confidence 并刷新 lastRecalledAt,
            // 对沉睡条目就等于唤醒 —— 所以绝不能无差别 touch 整份列表。
            // 「被用上」= 注入了,或被唤醒(revived 但受 maxInject 限流没进的那几条也醒了)。
            if (!decision.inject && !decision.revived)
                continue;
            if (decision.revived)
                touched.add(m.id);
            if (!decision.inject)
                continue;
            // priority 跟着相关性走,不再恒为 10:恒 10 会让「用户喜欢喝咖啡」这类
            // 与当前话题无关的条目永远排在最前,而真正切题的碎片 priority 是 0。
            // 6..10 的区间(而非恒 10)让「强相关 > 弱相关」在排序里真的能区分出来:
            // 过门槛(0.2)的条目就已经值得进窗,但不能与 0.9 的平起平坐。
            const rec = {
                id: m.id,
                content: m.content,
                type: m.type,
                source: '巩固记忆',
                sceneName: '巩固记忆',
                family: '',
                priority: 6 + Math.round(Math.min(1, decision.best) * 4),
                timestampStr: new Date(m.updatedAt).toISOString().slice(0, 10),
            };
            picked.push({ rec, best: decision.best });
            // 联想扩散:一跳(强共现)最多 2 条,二跳(强链的强链)最多 1 条。
            // 边权带半衰期衰减,陈旧联想不会长期霸占扩散名额。
            const linked = consolidated.diffuse(m.id, DIFFUSE_OPTS, now);
            for (const l of linked) {
                const lm = consolidated.get(l.id);
                // 联想只带 active:被取代的旧事实不能借「联想」还魂
                if (!lm || lm.status !== 'active' || lm.userKey !== m.userKey || stale(lm))
                    continue;
                diffused.push({
                    rec: {
                        id: lm.id,
                        content: lm.content,
                        type: lm.type,
                        source: l.hop === 1 ? '一跳联想' : '二跳联想',
                        sceneName: l.hop === 1 ? `联想:${l.score.toFixed(1)}` : `二跳联想:${l.score.toFixed(1)}`,
                        family: '',
                        priority: l.hop === 1 ? 5 : 3,
                        timestampStr: new Date(lm.updatedAt).toISOString().slice(0, 10),
                    },
                    hop: l.hop,
                    score: l.score,
                });
            }
        }
        if (revivedIds.length > 0) {
            logger.info(`[recall-rebuild] 唤醒休眠记忆 ${revivedIds.length} 条(本轮碎片与其高度相关)`);
        }
        // 排序分 = 基础优先级 × 时效衰减系数(老记忆最多损失一半分,永不沉底)
        const score = (m) => m.priority * decayFactor(m.timestampStr, now);
        // 配额,而不是「全局排序取前 N」:
        // 巩固直取的 priority 是 6..10,整体高于底层碎片(0),纯全局排序的结果就是
        // 「巩固条目全进、底层碎片全出」—— 正是旧实现的问题(实测 79 轮引用巩固条目
        // 524 次 vs 底层碎片 146 次)。这里给三类候选各自分配槽位:
        // 底层碎片保底一半、巩固直取最多四成、联想最多一成半。
        // 各项都按 Math.min 与实际候选数取小,候选不足时不会人为留空。
        const maxSlots = cfg.rebuild.maxResults * 2;
        const baseCap = Math.min(memories.length, Math.ceil(maxSlots * 0.5));
        let consolCap = Math.min(picked.length, Math.max(matched.size, Math.floor(maxSlots * 0.4)));
        let diffusedCap = Math.min(diffused.length, Math.max(1, Math.floor(maxSlots * 0.15)));
        const byScoreDesc = (a, b) => score(b) - score(a);
        const out = memories.slice().sort(byScoreDesc).slice(0, baseCap);
        const chosen = new Set(out.map((m) => m.id));
        // 巩固直取:按相关性(best)降序占位 —— 最切题的先进,而不是「谁老谁先进」
        const rankConsol = picked
            .slice()
            .sort((a, b) => b.best - a.best || score(b.rec) - score(a.rec));
        for (const c of rankConsol) {
            if (out.length >= maxSlots || consolCap <= 0)
                break;
            if (chosen.has(c.rec.id))
                continue;
            out.push(c.rec);
            touched.add(c.rec.id);
            chosen.add(c.rec.id);
            consolCap -= 1;
        }
        // 联想:一跳优先、同跳按边权,被上面取走的不重复放
        const rankDiff = diffused
            .slice()
            .sort((a, b) => a.hop - b.hop || b.score - a.score);
        for (const d of rankDiff) {
            if (out.length >= maxSlots || diffusedCap <= 0)
                break;
            if (chosen.has(d.rec.id))
                continue;
            out.push(d.rec);
            chosen.add(d.rec.id);
            diffusedCap -= 1;
        }
        // 仍有空位(巩固/联想候选都不足)时,把剩下的底层碎片按分补进来
        if (out.length < maxSlots) {
            for (const m of memories.slice().sort(byScoreDesc)) {
                if (out.length >= maxSlots)
                    break;
                if (chosen.has(m.id))
                    continue;
                out.push(m);
                chosen.add(m.id);
            }
        }
        if (touched.size)
            consolidated.touchMany([...touched], now, forgetOpts);
        return out.sort(byScoreDesc);
    }
    catch (err) {
        logger.warn(`[recall-rebuild] 巩固层召回失败(仅用底层碎片): ${err instanceof Error ? err.message : String(err)}`);
        return memories;
    }
}
export function registerRecallRebuild(ctx, store, cfg, logger, namespaces, obsLog, consolidated) {
    if (!cfg.enabled)
        return;
    const instance = ++registrationId;
    const emitter = ctx;
    emitter.on('agent/pre-step', async (payload, next) => {
        const decision = await next();
        if (decision.kind === 'reject' || payload.signal?.aborted)
            return decision;
        // 注意:这里**不能**再判 cfg.rebuild.enabled —— 那个开关只关「LLM 重建」,
        // 不关检索/巩固/注入(关掉它就整个插件静默,连巩固都停止积累,与文档语义相反)。
        if (!store.ok)
            return decision;
        // 只在"这一轮真的有新用户消息"时才注入(与 prime-memory 同款闸门)
        const hasNewUser = decision.messages.some((m) => m.source?.kind === 'user');
        if (!hasNewUser)
            return decision;
        try {
            const startedAt = Date.now();
            const query = buildRecallQuery(payload.messages, cfg);
            if (!query)
                return decision;
            // 提取当前 IM 用户键(桌面/无法识别 → null → 不做隔离)
            const userKey = namespaces
                ? extractUserKey(decision.messages.filter((m) => m.source?.kind === 'user').map(msgText).reverse(), cfg.user.sourceTagPattern)
                : null;
            // 长历史会挤掉 SQLite 及分词预算里的新问题。完整语境仍交给重建模型。
            const latest = buildRecallQuery(decision.messages.filter(m => m.source?.kind === 'user').slice(-1), cfg);
            const focus = latest && !/^(?:那|这个|那个|刚才|然后|继续|还有|它|他|她).{0,6}[呢吗啊？?]?$/.test(latest)
                ? latest : query;
            let searchQuery = focus;
            let memories = store.search(searchQuery, cfg.rebuild.maxResults);
            if (!memories.length && focus !== query) {
                searchQuery = query;
                memories = store.search(query, cfg.rebuild.maxResults);
            }
            let cache = 'unused';
            const logBase = () => ({
                cache,
                searchQuery,
                privateTurn: /<dsh_im_source[ >]/i.test(query),
                origins: memories.map(m => m.source ?? '原始记忆'),
                userKey,
                isolation: cfg.user.isolation,
                query,
                hitCount: memories.length,
                memoryIds: memories.map((m) => m.id),
                fragments: memories.map((m) => m.content),
                rebuilt: '',
                injection: 'none',
                latencyMs: Date.now() - startedAt,
            });
            if (memories.length === 0) {
                if (obsLog)
                    obsLog.log({ ...logBase() });
                return decision;
            }
            // 用户级命名空间隔离:过滤"明确属于其他用户"的记忆
            if (namespaces) {
                memories = namespaces.filter(memories, userKey, cfg.user.isolation);
                if (memories.length === 0) {
                    if (obsLog)
                        obsLog.log({ ...logBase(), error: '隔离过滤后无可用记忆' });
                    return decision;
                }
                // 只把"本轮实际保留"的候选记为当前用户归属(无主记忆随命中归位)
                namespaces.recordHits(userKey, memories);
            }
            const historical = asksHistory(focus);
            if (!historical)
                memories = preferCurrent(memories, m => sourceTime(m.timestampStr));
            // 隔离与新旧判定后再入队。关闭巩固后整条链路都停用，保留已有文件。
            if (cfg.consolidate.enabled && consolidated) {
                memories = mergeConsolidated(memories, consolidated, userKey, cfg, logger, historical);
            }
            if (historical) {
                memories = memories.map(m => {
                    // 巩固条目的更新时间可能只是一次强化，不把它当作事件日期。
                    if (m.source === '巩固记忆' || m.source?.endsWith('联想') || sourceTime(m.timestampStr) === undefined)
                        return m;
                    return { ...m, sceneName: [m.sceneName, '记录日期 ' + m.timestampStr.slice(0, 10)].filter(Boolean).join(' · ') };
                });
            }
            // 跨轮去重:刚注入过的候选让位(不丢弃),避免每轮都刷同一段回忆
            const agentKey = JSON.stringify([instance, payload.agent?.id ?? '', userKey]);
            // 保留本轮首位命中，避免刚才出现过的精确匹配被弱相关碎片挤走。
            memories = [...memories.slice(0, 1), ...demoteRecentlyInjected(memories.slice(1), agentKey, Date.now())];
            // 本轮问题或依据变化就按配置回退，绝不把旧问题的答案当作本轮重建。
            cache = cfg.rebuild.enabled && cfg.rebuild.prefetch ? 'miss' : 'off';
            const cacheKey = prefetchKey(memories, userKey, agentKey, JSON.stringify([query, searchQuery]));
            let rebuilt;
            let rebuiltFrom;
            // 当轮阻塞重建的计时诊断:ttftMs(首字)/genMs(生成)/chars(产出)一起写进日志。
            // 没有这三个数,「4186ms 只回 97 字」这种轮次永远只能猜是超时还是模型空转。
            let rebuildDiag;
            if (!cfg.rebuild.enabled) {
                // 重建被关掉 ≠ 插件静默:检索/巩固照旧,只把「生成式回忆」降级为「原文回忆」。
                rebuilt = buildRawInjection(memories, cfg.inject.maxChars);
                if (!rebuilt) {
                    if (obsLog)
                        obsLog.log({ ...logBase(), error: '重建已关闭且原文碎片为空,跳过注入' });
                    return decision;
                }
                rebuiltFrom = 'raw';
            }
            else if (cfg.rebuild.prefetch) {
                const exact = takePrefetch(cacheKey);
                if (exact) {
                    cache = 'hit';
                    rebuilt = exact;
                    rebuiltFrom = 'prefetch';
                }
                else {
                    // 上一轮后台预取若失败了,这里能读到原因(超时/模型返回空/调用报错)。
                    // 读走即删:一个键的失败只解释一次 miss,不该在后续每轮都重复报同一句。
                    const failReason = takePrefetchFailure(cacheKey);
                    if (prefetchFallbackMode(cfg) === 'wait') {
                        // 兜底:当轮阻塞重建,但有**独立的时间预算**。
                        // timeoutMs(默认 8s)是「一次重建最多花多久」,不设等于把最坏等待直接甩给
                        // 用户(实测注入轮 p50 5.2s,每轮都这样)。这里用更短的预算换确定性:
                        // 超预算后仍有两条退路 —— 超时抢救的半截正文、原文碎片注入 ——
                        // 所以「等得少」不会变成「这一轮没有记忆」。
                        const budgetMs = cfg.rebuild.prefetchFallbackTimeoutMs > 0
                            ? Math.min(cfg.rebuild.prefetchFallbackTimeoutMs, cfg.rebuild.timeoutMs)
                            : cfg.rebuild.timeoutMs;
                        const fallbackOpts = budgetMs === cfg.rebuild.timeoutMs ? cfg.rebuild : { ...cfg.rebuild, timeoutMs: budgetMs };
                        rebuildDiag = {};
                        rebuilt = await rebuildMemory(ctx, memories, query, fallbackOpts, payload.signal, logger, rebuildDiag);
                        if (rebuilt) {
                            rebuiltFrom = 'inline';
                            // 半截结果先拿来用,但**不进缓存**:下一轮值得再给一次完整重建的机会,
                            // 否则一段没说完的记忆会被反复复用,直到它自己的 TTL 过期。
                            if (rebuilt.partial)
                                schedulePrefetch(ctx, cacheKey, memories, query, cfg, logger);
                            else
                                rememberPrefetch(cacheKey, rebuilt);
                        }
                    }
                    else {
                        // 默认档:0 等待,先用检索到的原文碎片顶上,同时后台为下一轮预取。
                        // 为什么不「等 3.5 秒换一段更好的重建」:96 轮日志回放显示,
                        // 3500ms 预算内 LLM 一次都没完整成功(成功的 3 次耗时 4194/4323/5005ms),
                        // 8 轮里 6 轮最终降级成原文 —— 等 3.9 秒的产出和不等完全一样。
                        // 原文碎片的形态在 buildRawInjectionText 里处理(去重/分组/句读截断)。
                        schedulePrefetch(ctx, cacheKey, memories, query, cfg, logger);
                        if (prefetchFallbackMode(cfg) === 'skip') {
                            if (obsLog) {
                                const why = failReason ? `;上轮预取失败原因=${failReason}` : '';
                                obsLog.log({ ...logBase(), error: `预取未命中,本轮跳过注入(已排入后台)${why}` });
                            }
                            return decision;
                        }
                        rebuilt = buildRawInjection(memories, cfg.inject.maxChars);
                        if (rebuilt)
                            rebuiltFrom = 'raw-prefetch';
                    }
                }
            }
            else {
                // prefetch=false:纯阻塞式重建(当轮记忆当轮可见,代价是等 LLM)
                rebuildDiag = {};
                rebuilt = await rebuildMemory(ctx, memories, query, cfg.rebuild, payload.signal, logger, rebuildDiag);
                if (rebuilt)
                    rebuiltFrom = 'inline';
            }
            if (!rebuilt || !rebuilt.text) {
                // 降级,而不是放弃:重建失败/超时短于抢救门槛/模型返回空,都不该让这一轮
                // 彻底没有记忆。检索本身是成功的,碎片是真实存在的,直接按原文注入即可
                // —— 比一段"没有记忆"的空白轮有价值得多(实测 79 轮里 6 轮落到这里)。
                rebuilt = buildRawInjection(memories, cfg.inject.maxChars);
                if (!rebuilt) {
                    if (obsLog)
                        obsLog.log({ ...logBase(), error: '重建返回空,跳过注入' });
                    return decision;
                }
                rebuiltFrom = 'fallback';
            }
            const injection = buildInjectionMessage(rebuilt.text, rebuilt.sourceIds, cfg);
            // 记下本轮真正被重建进提示词的记忆,下一轮(同 agent)降权
            rememberInjected(agentKey, rebuilt.sourceIds, Date.now());
            // 注入位置只能追加在末尾:插头部/改中部都会让逐字节前缀在注入点断开,
            // 整段历史缓存每轮全废(见文件头注释)。replace 只在「本 step 批次里已有
            // 本插件自己的注入」时原位替换 —— 同 step 重试场景,位置不变、前缀无损。
            let injectionKind = 'appended';
            let messages = decision.messages;
            const ownIdx = cfg.inject.strategy === 'replace' ? decision.messages.findIndex(isOurInjection) : -1;
            if (ownIdx >= 0) {
                messages = [...decision.messages];
                messages[ownIdx] = injection;
                injectionKind = 'replaced';
            }
            else {
                messages = appendInjection(decision.messages, injection);
            }
            if (obsLog)
                obsLog.log({
                    ...logBase(), rebuilt: rebuilt.text.slice(0, cfg.inject.maxChars), sourceIds: rebuilt.sourceIds,
                    injection: injectionKind, rebuiltFrom,
                    truncated: rebuilt.truncated || rebuilt.text.length > cfg.inject.maxChars,
                    partial: rebuilt.partial, diag: rebuildDiag,
                });
            // 必须展开 decision:startsRequestSeries 等字段由宿主/其它监听器设置,
            // 只返回 { kind, messages } 会把它们丢掉(宿主文档明确要求 spread)。
            return { ...decision, messages };
        }
        catch (err) {
            logger.warn(`[recall-rebuild] 本轮重建注入失败(跳过): ${err instanceof Error ? err.message : String(err)}`);
            return decision;
        }
    }, { prepend: true });
}
