/**
 * 重建式回忆引擎:把检索到的记忆碎片交给 LLM「生成式重建」为
 * 带语境/情绪/时间感的回忆片段,替代原文或摘要注入。
 *
 * 与"蒸馏"的区别:这里不做压缩、不做归纳入库,只做"回忆"——
 * 每轮按当前对话现场重建一段叙述,输出即用即弃,不写回任何存储。
 */
import type { Context } from '@deepseek-ai/cordis';
import { createUserMessage } from '@deepseek-ai/dsh-llm';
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
}

/** 超预算截断时追加的引流后缀(见 rebuildMemory 里的截断处)。 */
const TRUNCATE_HINT = '…(已截断)';

/**
 * 超时抢救的最低字数。低于这个量级多半是刚开口(「你上次提到」),
 * 没有信息量,不如老老实实报「本轮没有记忆」。
 */
const PARTIAL_MIN_CHARS = 60;

/**
 * 按配置生成重建提示词。
 *
 * 篇幅必须跟着 `rebuild.maxOutputChars` 走,不能再写死:以前这里硬编码 400 字,
 * 而配置上限早已放到 800,结果是模型自己把话说完就停,800 的预算永远用不上,
 * 截断逻辑长期空转;用户调大上限也没有任何效果(实测注入 p50 453 字、max 600)。
 * 这里留 10% 余量:模型对字数只有模糊感觉,写到「约 N 字」常常略微超一点,
 * 留出余量可以让「正常写完」落在上限内,避免末尾被硬切。
 */
export function buildRebuildSystem(maxOutputChars: number): string {
  const budget = Math.max(120, Math.floor(maxOutputChars * 0.9));
  return `你是长期记忆重建器,服务于一位用户的日常对话助手。

现在,当前对话触发了对过往记忆的回忆,下面给出一批从记忆库检索到的真实记忆碎片。
请把它们「重建」成一段自然连贯、带语境与情绪的回忆片段——就像当事人真的回忆起这段经历。

硬性要求:
1. 只使用碎片中确实存在的信息;严禁编造碎片中没有的事实、日期、人物、地点或情绪。
2. 保留时间感、场景感、人物关系与情绪基调;若碎片不含情绪,不要硬加。
3. 用自然口语陈述,像一段回忆,不要列条目、不要用"记忆碎片""检索结果""根据记录"等字眼。
4. 只输出回忆片段正文本身,不要解释、不要总结、不要开场白。
5. 篇幅控制在约 ${budget} 字以内;碎片之间若讲的是同一件事,合并成一处说,不要重复陈述。`;
}

/** 从宿主解析默认模型路由(agentDefaultModel 是可选服务,缺失时返回 undefined)。 */
export function resolveModelRoute(ctx: Context): ModelRoute | undefined {
  try {
    const service = (ctx as unknown as { get?: (k: string) => unknown }).get?.('agentDefaultModel');
    const sel = (service as { currentSelection?: () => unknown } | undefined)?.currentSelection?.() as
      | { provider?: string; model?: string }
      | undefined;
    if (sel?.provider && sel?.model) return { provider: sel.provider, model: sel.model };
  } catch {
    /* 忽略:无默认模型路由时本插件跳过重建 */
  }
  return undefined;
}

/** 组装碎片文本(遵守单条/总量字符预算,超预算截断)。 */
function buildFragments(memories: MemoryRecord[], opts: RebuildOptions): string[] {
  const frags: string[] = [];
  let total = 0;
  for (const m of memories) {
    const scene = m.sceneName ? `(${m.sceneName})` : '';
    const line = `- [${m.type || '记忆'}]${scene} ${m.content}`;
    const take = line.slice(0, opts.maxMemoryChars);
    if (total + take.length > opts.maxTotalChars) {
      const remain = opts.maxTotalChars - total;
      if (remain > 40) frags.push(take.slice(0, remain));
      break;
    }
    frags.push(take);
    total += take.length;
  }
  return frags;
}

/**
 * 边收边写进外部 sink:超时 abort 会让 for-await 抛异常,函数里的局部变量随之丢失。
 * 线上实测有 25% 的重建正好落在 8 秒档,那一整段已经生成的文字若随异常一起扔掉,
 * 用户看到的就是「这轮没有记忆」——而实际上模型已经说完了七成。
 */
interface TextSink { text: string }

async function streamText(
  ctx: Context,
  route: ModelRoute,
  system: string,
  user: string,
  opts: RebuildOptions,
  signal: AbortSignal,
  sink: TextSink,
): Promise<string> {
  const stream = (ctx as unknown as { llm: { stream(o: Record<string, unknown>): unknown } }).llm.stream({
    provider: route.provider,
    model: route.model,
    system,
    messages: [
      createUserMessage({
        content: [{ type: 'text', text: user }],
        source: { kind: 'user' },
      }),
    ],
    temperature: opts.temperature,
    maxTokens: opts.maxTokens,
    signal,
  });
  for await (const chunk of stream as AsyncIterable<{ type?: string; text?: unknown }>) {
    if (chunk?.type === 'text-delta' && typeof chunk.text === 'string') {
      sink.text += chunk.text;
    }
  }
  return sink.text;
}

/**
 * 执行一次重建式回忆。任何失败(无路由/超时/流中断/空输出)返回 undefined,
 * 由调用方安全跳过本轮——重建是增强,绝不能阻塞对话。
 */
export async function rebuildMemory(
  ctx: Context,
  memories: MemoryRecord[],
  query: string,
  opts: RebuildOptions,
  signal: AbortSignal | undefined,
  logger: LoggerLike,
  diag?: RebuildDiagnostics,
): Promise<RebuildResult | undefined> {
  if (!opts.enabled || memories.length === 0) return undefined;
  const route = resolveModelRoute(ctx);
  if (!route) {
    logger.debug?.('[recall-rebuild] 未解析到默认模型路由,本轮跳过重建');
    if (diag) diag.reason = 'noroute';
    return undefined;
  }
  const frags = buildFragments(memories, opts);
  if (frags.length === 0) {
    if (diag) diag.reason = 'empty';
    return undefined;
  }
  const user = `当前对话主题:\n${query}\n\n检索到的记忆碎片:\n${frags.join('\n')}`;

  const ac = new AbortController();
  const onAbort = () => ac.abort();
  signal?.addEventListener('abort', onAbort, { once: true });
  // 自己掐的表要留痕:catch 里分不清「超时」和「调用报错」的话,日志就没法自证。
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    ac.abort();
  }, opts.timeoutMs);
  const sink: TextSink = { text: '' };
  // 截断要「引流」而不是「损失」:告诉调用方后面还有,以及去哪看全文。
  // 硬 slice 会让模型以为记忆本身就这么短,反而更容易编造缺失的细节。
  const buildResult = (source: string, partial: boolean): RebuildResult => {
    const truncated = source.length > opts.maxOutputChars;
    const text = truncated
      ? `${source.slice(0, Math.max(1, opts.maxOutputChars - TRUNCATE_HINT.length))}${TRUNCATE_HINT}`
      : source;
    return partial
      ? { text, sourceIds: memories.map((m) => m.id), truncated, partial: true }
      : { text, sourceIds: memories.map((m) => m.id), truncated };
  };
  try {
    await streamText(ctx, route, buildRebuildSystem(opts.maxOutputChars), user, opts, ac.signal, sink);
    const raw = sink.text.trim();
    if (!raw) {
      if (diag) diag.reason = timedOut ? 'timeout' : 'empty';
      return undefined;
    }
    // 被掐断 ≠ 必然抛异常:实测宿主在 abort 后可能把流「正常结束」,
    // 那时 for-await 平静返回,异常分支根本进不来 —— 半句话会被当成完整回忆注入
    // (2026-12-01 首轮:44 字断在「我提了两个新」,日志里 truncated/partial 全是空)。
    // 所以「有没有说完」必须自己判,不能只靠异常。
    if (timedOut) {
      if (raw.length < PARTIAL_MIN_CHARS) {
        if (diag) diag.reason = 'timeout';
        return undefined;
      }
      logger.info(`[recall-rebuild] 重建被掐断(未抛错),保留已生成的 ${raw.length} 字`);
      return buildResult(raw, true);
    }
    return buildResult(raw, false);
  } catch (err) {
    // 超时也要抢救:模型已经吐出来的那部分是真话,只是没说完。
    // 线上 44 次阻塞重建里有 11 次(25%)落在 8 秒档 —— 那时候往往已经写了几百字,
    // 直接丢掉换成「本轮无记忆」是最差的选择:代价已经付了,收益却全扔。
    const partial = sink.text.trim();
    if (timedOut && partial.length >= PARTIAL_MIN_CHARS) {
      logger.info(`[recall-rebuild] 重建超时,保留已生成的 ${partial.length} 字`);
      return buildResult(partial, true);
    }
    if (diag) diag.reason = timedOut ? 'timeout' : 'error';
    logger.warn(`[recall-rebuild] 重建调用失败(跳过本轮): ${err instanceof Error ? err.message : String(err)}`);
    return undefined;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}
