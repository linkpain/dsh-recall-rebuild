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
import { createUserMessage } from '@deepseek-ai/dsh-llm';
import type { ConsolidateOptions } from './config.js';
import type { LoggerLike, MemoryStore } from './store.js';
import {
  calcConfidence,
  clusterize,
  confidenceStats,
  evidenceSupport,
  findDuplicatePairs,
  findSupersedePairs,
  findTwin,
  forgetSleepBudget,
  isDormant,
  keepScore,
  SATURATION_MAX_RATIO,
  mergePrefixClusters,
  parseConsolidationOutput,
  pickSemanticLinks,
  type ConsolidatedStore,
  type ConsolidatedType,
} from './consolidated.js';
import { factRelation, preferCurrent, sameStatement } from './facts.js';
import { resolveModelRoute } from './rebuild.js';

const CONSOLIDATE_SYSTEM = `你是长期记忆巩固器,服务于一位用户的日常对话助手。

现在给你一批「同一主题」的真实记忆碎片(来自该用户多轮对话的检索命中)。
请把它们整合为稳定的长期记忆条目:提取跨时间的稳定事实、偏好、规律与关系,
忽略一次性噪音(具体某天的琐事、临时情绪波动)。

硬性要求:
1. 只使用碎片中确实出现的信息;严禁编造碎片中没有的事实、日期、人物或偏好。
2. 每条内容用一句稳定、自然的中文陈述,不要列点、不要解释。
3. type 取值:stable-fact(稳定事实)/ pattern(行为规律)/ preference(偏好)/
   relationship(人物关系)/ mood(情绪基调)。
4. 最多输出 3 条。区分人物与可以并存的事实，保留否定词。没有时间证据时不要猜测新旧。
   只有相互一致、描述同一事实的碎片才合并。不同人物和并存的事实分别陈述。
   宁可 1 条覆盖 5 条碎片,也不要 3 条各覆盖 1 条。合并后仍要保留各自的关键限定
   (时间、程度、对象),信息量比碎片条数重要。
5. 只输出一个 JSON 对象,格式:{"memories":[{"type":"preference","content":"..."}]}
   不要输出任何其他文字。`;

type Pending = ReturnType<ConsolidatedStore['pending']>;

/** 两级聚类都在用户分区内运行，避免同名 ID 和相似文本跨用户合并。 */
function groupPending(items: Pending, opts: ConsolidateOptions): Pending[] {
  const partitions = new Map<string | null, Pending>();
  for (const item of items) {
    const owner = item.userKey ?? null;
    const batch = partitions.get(owner) ?? [];
    batch.push(item);
    partitions.set(owner, batch);
  }
  const result: Pending[] = [];
  for (const batch of partitions.values()) {
    const groups = mergePrefixClusters(
      clusterize(batch, opts.clusterThreshold, opts.maxCluster),
      batch, opts.mergePrefixMin ?? 2, opts.maxCluster,
    );
    const grouped = new Set(groups.flat());
    for (const ids of groups) result.push(batch.filter((p) => ids.includes(p.id)));
    // 短句可能独立表达偏好。不能让被聚类跳过的短句一直占用队列。
    for (const p of batch) if (!grouped.has(p.id)) result.push([p]);
  }
  return result;
}

async function consolidateText(
  ctx: Context,
  route: { provider: string; model: string },
  frags: string[],
  opts: ConsolidateOptions,
  signal: AbortSignal,
): Promise<string> {
  const stream = (ctx as unknown as { llm: { stream(o: Record<string, unknown>): unknown } }).llm.stream({
    provider: route.provider,
    model: route.model,
    system: CONSOLIDATE_SYSTEM,
    messages: [
      createUserMessage({
        content: [{ type: 'text', text: frags.map((f, i) => `${i + 1}. ${f}`).join('\n') }],
        source: { kind: 'user' },
      }),
    ],
    temperature: opts.temperature,
    maxTokens: opts.maxTokens,
    signal,
  });
  let text = '';
  for await (const chunk of stream as AsyncIterable<{ type?: string; text?: unknown }>) {
    if (chunk?.type === 'text-delta' && typeof chunk.text === 'string') {
      text += chunk.text;
    }
  }
  return text;
}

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
export function runForgetScan(
  consolidated: ConsolidatedStore,
  opts: ConsolidateOptions,
  logger: LoggerLike,
  now: number,
): { decayed: number; revived: number } {
  const forgetOpts = { confidenceThreshold: opts.confidenceThreshold, dormantDays: opts.dormantDays };
  const listSnapshot = consolidated.list();
  const sleepCandidates: typeof listSnapshot = [];
  let revived = 0;
  for (const m of listSnapshot) {
    if (m.status === 'superseded') continue;
    const shouldSleep = isDormant(m, now, forgetOpts);
    if (shouldSleep && m.status !== 'dormant') {
      sleepCandidates.push(m);
    } else if (!shouldSleep && m.status === 'dormant') {
      m.status = 'active';
      m.updatedAt = now;
      revived += 1;
    }
  }
  let decayed = 0;
  if (sleepCandidates.length > 0) {
    const activeCount = listSnapshot.filter((m) => m.status === 'active').length;
    const budget = forgetSleepBudget(activeCount);
    sleepCandidates.sort((a, b) => keepScore(a, now) - keepScore(b, now));
    for (const m of sleepCandidates.slice(0, budget)) {
      m.status = 'dormant';
      m.updatedAt = now;
      decayed += 1;
    }
    const deferred = sleepCandidates.length - decayed;
    if (deferred > 0) {
      logger.debug?.(
        `[recall-rebuild] 遗忘限流:本轮到期 ${sleepCandidates.length} 条,按评分只睡了 ${decayed} 条,` +
          ` 其余 ${deferred} 条留到下次(避免同一天批量入睡)`,
      );
    }
  }
  return { decayed, revived };
}

// 手动命令和定时器可能同时触发，同一份队列只消费一次。
const running = new WeakMap<ConsolidatedStore, Promise<ConsolidationResult>>();

export async function runConsolidation(
  ...args: Parameters<typeof consolidateOnce>
): Promise<ConsolidationResult> {
  const store = args[2];
  const current = running.get(store);
  if (current) return current;
  const job = consolidateOnce(...args);
  running.set(store, job);
  try {
    return await job;
  } finally {
    running.delete(store);
  }
}

/** nowOverride 用于测试联想边随时间的衰减。 */
async function consolidateOnce(
  ctx: Context,
  _store: MemoryStore,
  consolidated: ConsolidatedStore,
  opts: ConsolidateOptions,
  logger: LoggerLike,
  nowOverride?: number,
): Promise<ConsolidationResult> {
  if (!opts.enabled) {
    return { produced: false, clusters: 0, entries: 0, decayed: 0, revived: 0, superseded: 0, reinforced: 0, pending: 0, evicted: 0, deduped: 0 };
  }
  const now = nowOverride ?? Date.now();
  const pending = consolidated.pending();
  if (pending.length === 0) {
    return { produced: false, clusters: 0, entries: 0, decayed: 0, revived: 0, superseded: 0, reinforced: 0, pending: 0, evicted: 0, deduped: 0 };
  }
  const route = resolveModelRoute(ctx);
  if (!route) {
    logger.debug?.('[recall-rebuild] 巩固:未解析到默认模型路由,保留 pending 下次再试');
    return { produced: false, clusters: 0, entries: 0, decayed: 0, revived: 0, superseded: 0, reinforced: 0, pending: pending.length, evicted: 0, deduped: 0 };
  }
  const items = pending.slice(-opts.maxFragmentsPerRun);
  const clusters = groupPending(items, opts);
  const completed: Pending = [];
  let produced = false;
  const producedIds: string[] = [];
  // 本轮产出的条目(含 type/content/userKey),供改口/强化检测比对
  const freshEntries: { id: string; type: ConsolidatedType; content: string; userKey: string | null }[] = [];
  // 与已有条目几乎重复的产出 → 不新建,改为强化那条已有记忆
  const reinforceIds: string[] = [];
  let reinforced = 0;
  for (const cluster of clusters) {
    const frags = preferCurrent(cluster, f => f.evidenceAt);
    if (frags.length === 0) continue;
    let text: string;
    try {
      // 超时必须真的传到 llm.stream:此前 ac.abort() 没人监听,定时器形同虚设,
      // 一次卡住的巩固会一直挂到宿主退出。
      const ac = new AbortController();
      const timer = setTimeout(() => ac.abort(), opts.timeoutMs);
      try {
        text = await consolidateText(ctx, route, frags.map((f) => f.content), opts, ac.signal);
        ac.signal.throwIfAborted();
      } finally {
        clearTimeout(timer);
      }
    } catch (err) {
      logger.warn(
        `[recall-rebuild] 巩固:单簇抽象失败(跳过该簇): ${err instanceof Error ? err.message : String(err)}`,
      );
      continue;
    }
    const parsed = parseConsolidationOutput(text ?? '');
    if (parsed.length === 0) {
      // 显式空数组表示模型判定没有稳定记忆，格式错误则保留重试。
      try {
        const result = JSON.parse(text.match(/\{[\s\S]*\}/)?.[0] ?? '');
        if (Array.isArray(result?.memories) && !result.memories.length) completed.push(...cluster);
      } catch { /* 保留未确认的碎片 */ }
      continue;
    }
    const userKey = frags[0]?.userKey ?? null;
    const sourceIds = frags.map((f) => f.id);
    // 同一簇的多条产出先攒起来,循环后一次性落盘(避免逐条全量重写 memories.json)
    const fresh: Parameters<ConsolidatedStore['upsertMany']>[0] = [];
    // 本簇本轮「观察到的」条目 = 新产出的 + 被强化的旧条目。联想边只以它们为端点。
    const clusterObserved = new Set<string>();
    for (const p of parsed) {
      // 取原始事实时间；一个簇内不相干的新碎片不能让旧事实变新。
      const support = frags.filter(f => sameStatement(f.content, p.content));
      const dates = support.flatMap(f => f.evidenceAt === undefined ? [] : [f.evidenceAt]);
      const evidenceAt = dates.length ? Math.max(...dates) : undefined;
      const prior = consolidated.list().filter(m => m.userKey === userKey && m.type === p.type);
      // 旧原文回流不能重新创建已被取代的事实。只有更新的证据能再次改口。
      if (prior.some(m => {
        if (m.status === 'superseded') {
          if (!sameStatement(m.content, p.content)) return false;
          const replacement = m.supersededBy ? consolidated.get(m.supersededBy) : undefined;
          return !!replacement && (evidenceAt === undefined || evidenceAt <= (replacement.evidenceAt ?? m.supersededAt ?? 0));
        }
        return m.evidenceAt !== undefined && (evidenceAt ?? -Infinity) < m.evidenceAt &&
          factRelation(m.content, p.content) === 'conflict';
      })) continue;
      // 同一件事又被观察了一次:强化旧条目(置信度上调),而不是再造一条近义重复
      const twin = findTwin(
        p.content,
        p.type as ConsolidatedType,
        userKey,
        prior,
        opts.reinforceThreshold,
      );
      if (twin) {
        if (evidenceAt !== undefined && evidenceAt > (twin.evidenceAt ?? -Infinity)) twin.evidenceAt = evidenceAt;
        reinforceIds.push(twin.id);
        clusterObserved.add(twin.id);
        reinforced += 1;
        produced = true;
        continue;
      }
      const id = `c_${now}_${Math.random().toString(36).slice(2, 8)}`;
      fresh.push({
        id,
        userKey,
        type: p.type as ConsolidatedType,
        content: p.content,
        sourceIds, evidenceAt,
        // 碎片数决定基准,证据支撑度决定加减:同样是 1 条碎片,原样复述比概括
        // 到失焦的更可信。不加这一项,置信度就只是碎片计数器的换皮。
        confidence: calcConfidence(frags.length, evidenceSupport(frags.map((f) => f.content), p.content)),
        status: 'active',
        createdAt: now,
        updatedAt: now,
        touchCount: 0,
      });
      producedIds.push(id);
      clusterObserved.add(id);
      freshEntries.push({ id, type: p.type as ConsolidatedType, content: p.content, userKey });
      produced = true;
    }
    consolidated.upsertMany(fresh);
    completed.push(...cluster);
    // 联想扩散(按簇连边):只有「同一簇」的条目才互为联想,跨簇的两条只是同一轮里
    // 碰巧一起被巩固,并无语义关联,连上就是噪音。
    //
    // 端点必须包含「被强化的旧条目」而不只是新产出:条目 id 只在新建时生成,同一件事
    // 被反复观察走的是 findTwin → 强化旧条目,永远产不出新 id。若只用新产出连边,
    // 同一对条目的边就永远停在第一次共现那天、权重恒为 1,衰减照走 —— 联想会随时间
    // 彻底消失,且再怎么重复提起也重建不回来。
    const observed = [...clusterObserved];
    if (observed.length > 1) {
      const pairs: [string, string][] = [];
      for (let i = 0; i < observed.length; i++) {
        for (let j = i + 1; j < observed.length; j++) {
          const a = observed[i];
          const b = observed[j];
          if (!a || !b) continue;
          pairs.push([a, b]);
        }
      }
      // 传 now:边权累加的同时把 at 前移,衰减被这次共现抵消,联想「越用越牢」
      consolidated.addLinks(pairs, '同轮巩固', now);
    }
    // 跨轮语义补边(6.1):同轮连边只能覆盖「本轮新产出/被强化」这一小撮端点,
    // 跨轮、跨主题的关联永远建不起来 —— 生产库 325 条里 150 条因此是孤立节点。
    // 这里对本轮观察到的每条,在**已有全部条目**里找语义最近的几条补边,权重按相似度
    // 累加(不是恒 +1),让「上周提过的同类偏好」和今天这条连得上。
    const semanticThreshold = opts.semanticLinkThreshold ?? 0;
    if (semanticThreshold > 0 && observed.length > 0) {
      const pool = consolidated.list();
      const views = observed
        .map((id) => consolidated.get(id))
        .filter((m): m is NonNullable<typeof m> => !!m)
        .map((m) => ({ id: m.id, content: m.content, userKey: m.userKey }));
      const extra = pickSemanticLinks(views, pool, semanticThreshold, opts.semanticLinkMax ?? 3);
      if (extra.length > 0) consolidated.addWeightedLinks(extra, '语义近似', now);
    }
  }
  // 改口覆盖:新条目与旧条目「几乎同一句话、只差一个值」(同一用户同一类型)时,
  // 旧条目标记为 superseded —— 只降权不删除,用户日后想翻案还有据可查。
  // 检测必须在新条目落盘之后、遗忘扫描之前:被取代的条目不该再走休眠判定。
  // 存量去重:先把「同一件事已经存了好几份」的旧变体收敛掉,再做本轮的改口检测。
  // 顺序有讲究 —— 存量去重只凭文本就近合并(没有新证据),改口检测则有本轮新产出
  // 作依据;让后者跑在后者之后,才不会把「本轮刚改口的两条」当成存量重复。
  // 只降级为 superseded(可 edit 翻案),不物理删除。
  const duplicatePairs = findDuplicatePairs(consolidated.list(), now);
  const deduped = consolidated.supersedeMany(duplicatePairs, now);
  if (deduped > 0) {
    logger.info(`[recall-rebuild] 巩固:收敛了 ${deduped} 条存量近义重复(标记 superseded)`);
  }
  const supersedePairs = findSupersedePairs(freshEntries, consolidated.list(), opts.supersedeThreshold);
  const superseded = consolidated.supersedeMany(supersedePairs, now);
  // 重复观察强化:与「改口覆盖」互斥 —— 同一条旧记忆要么被取代,要么被强化
  const forgetOptsForReinforce = {
    confidenceThreshold: opts.confidenceThreshold,
    dormantDays: opts.dormantDays,
  };
  if (reinforceIds.length > 0) consolidated.reinforceMany(reinforceIds, now, forgetOptsForReinforce);
  // 遗忘/唤醒扫描(双向):低置信 + 长期未命中 → dormant;
  // 休眠但重新攒够证据(命中抬了 confidence、或用户 edit 过)→ active。
  // 单向扫描会让 dormant 变成不可逆的死亡状态,这里必须两边都算。
  const { decayed, revived } = runForgetScan(consolidated, opts, logger, now);
  // 落盘前先做容量淘汰:巩固层不是只增不减的日志,它是「早就该忘掉的就不留」的模型。
  // 顺序很重要 —— 必须在 saveAll 之前,否则这一轮新产出的条目会先写进去再被删,
  // 中间态落盘一次等于白写一遍全量 JSON(1200 条时约 600KB)。
  const evicted = consolidated.evictToLimit(opts.maxEntries, now);
  // 先持久化结果，再按快照确认。部分失败不推进最小间隔，允许下次调度重试。
  if (consolidated.saveAll() && completed.length > 0 && consolidated.acknowledgePending(completed)) {
    if (completed.length === items.length && !consolidated.pending().length) consolidated.markRun(now);
  }
  // 置信度分布自检:顶格比例过高说明信号又退化成常数了。只告警不改数据 ——
  // 悄悄改分会让「这条记忆有多可信」这件事失去可追溯性。
  const confStat = confidenceStats(consolidated.list());
  if (confStat.count > 0 && confStat.ratio > SATURATION_MAX_RATIO) {
    logger.warn(
      `[recall-rebuild] 置信度饱和告警: ${confStat.saturated}/${confStat.count} 条` +
        `(${Math.round(confStat.ratio * 100)}%)顶在 ${confStat.max},超过 ${Math.round(SATURATION_MAX_RATIO * 100)}% 上限;` +
        ` 检查 TOUCH_CONFIDENCE_GAIN 是否被调大,或加固路径是否在无差别 touch`,
    );
  }
  if (evicted.length > 0) {
    logger.info(
      `[recall-rebuild] 巩固层超出 ${opts.maxEntries} 条上限,按评分淘汰了 ${evicted.length} 条(连同其联想边)`,
    );
  }
  logger.info(
    `[recall-rebuild] 睡眠巩固完成: 簇 ${clusters.length}, 产出 ${producedIds.length} 条, ` +
      `遗忘 ${decayed} 条, 唤醒 ${revived} 条, 取代 ${superseded} 条, 强化 ${reinforced} 次`,
  );
  return {
    produced,
    clusters: clusters.length,
    entries: producedIds.length,
    decayed,
    revived,
    superseded,
    reinforced,
    pending: pending.length,
    evicted: evicted.length,
    deduped,
  };
}
