import { createUserMessage } from '@deepseek-ai/dsh-llm';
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
export function buildRebuildSystem(maxOutputChars) {
    const budget = Math.max(120, Math.floor(maxOutputChars * 0.9));
    return `你是长期记忆重建器,服务于一位用户的日常对话助手。

现在,当前对话触发了对过往记忆的回忆,下面给出一批从记忆库检索到的真实记忆碎片。
请把它们「重建」成一段自然连贯、带语境与情绪的回忆片段——就像当事人真的回忆起这段经历。

硬性要求:
1. 只使用碎片中确实存在的信息;严禁编造碎片中没有的事实、日期、人物、地点或情绪。
优先回答本轮问题。区分不同人物、并存的偏好及新旧事实，时间不明时不要推断哪条更新。
2. 保留时间感、场景感、人物关系与情绪基调;若碎片不含情绪,不要硬加。
3. 用自然口语陈述,像一段回忆,不要列条目、不要用"记忆碎片""检索结果""根据记录"等字眼。
4. 只输出回忆片段正文本身,不要解释、不要总结、不要开场白。
5. 篇幅控制在约 ${budget} 字以内;碎片之间若讲的是同一件事,合并成一处说,不要重复陈述。`;
}
/** 从宿主解析默认模型路由(agentDefaultModel 是可选服务,缺失时返回 undefined)。 */
export function resolveModelRoute(ctx) {
    try {
        const service = ctx.get?.('agentDefaultModel');
        const sel = service?.currentSelection?.();
        if (sel?.provider && sel?.model)
            return { provider: sel.provider, model: sel.model };
    }
    catch {
        /* 忽略:无默认模型路由时本插件跳过重建 */
    }
    return undefined;
}
/** 组装碎片文本(遵守单条/总量字符预算,超预算截断)。 */
function buildFragments(memories, opts) {
    const frags = [];
    const sourceIds = [];
    let remaining = opts.maxTotalChars;
    for (const m of memories) {
        const scene = m.sceneName ? '(' + m.sceneName + ')' : '';
        const header = '- [' + (m.type || '记忆') + ']' + scene + ' ';
        const line = (header + m.content).slice(0, opts.maxMemoryChars);
        if (line.length > remaining && remaining <= 40)
            break;
        const take = line.slice(0, remaining);
        if (!take.slice(header.length).trim())
            continue;
        frags.push(take);
        sourceIds.push(m.id);
        remaining -= take.length + 1;
        if (remaining <= 0)
            break;
    }
    return { frags, sourceIds };
}
async function streamText(ctx, route, system, user, opts, signal, sink, onFirstToken) {
    const stream = ctx.llm.stream({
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
    const startedAt = Date.now();
    let firstAt = 0;
    for await (const chunk of stream) {
        if (chunk?.type === 'text-delta' && typeof chunk.text === 'string') {
            if (firstAt === 0 && chunk.text.length > 0) {
                firstAt = Date.now();
                // 首字到了:把「等开口」的预算换成「写下去」的预算(见 rebuildMemory 里的说明)。
                onFirstToken?.();
            }
            sink.text += chunk.text;
        }
    }
    const endedAt = Date.now();
    return {
        text: sink.text,
        ttftMs: firstAt > 0 ? firstAt - startedAt : undefined,
        genMs: firstAt > 0 ? endedAt - firstAt : undefined,
    };
}
/**
 * 执行一次重建式回忆。任何失败(无路由/超时/流中断/空输出)返回 undefined,
 * 由调用方安全跳过本轮——重建是增强,绝不能阻塞对话。
 */
export async function rebuildMemory(ctx, memories, query, opts, signal, logger, diag) {
    if (!opts.enabled || memories.length === 0)
        return undefined;
    const route = resolveModelRoute(ctx);
    if (!route) {
        logger.debug?.('[recall-rebuild] 未解析到默认模型路由,本轮跳过重建');
        if (diag)
            diag.reason = 'noroute';
        return undefined;
    }
    const { frags, sourceIds } = buildFragments(memories, opts);
    if (frags.length === 0) {
        if (diag)
            diag.reason = 'empty';
        return undefined;
    }
    const user = `当前对话主题:\n${query}\n\n检索到的记忆碎片:\n${frags.join('\n')}`;
    const ac = new AbortController();
    const onAbort = () => ac.abort();
    signal?.addEventListener('abort', onAbort, { once: true });
    // 自己掐的表要留痕:catch 里分不清「超时」和「调用报错」的话,日志就没法自证。
    //
    // 两道闸门,不是一个总超时。实测(25 轮带 diag 的日志)把这个区分逼了出来:
    //   完整成功 4 次 —— 4323/5005ms 产出 558~725 字;
    //   掐断 3 次   —— 4194ms 只有 97 字、4186ms 只有 86 字。
    // 也就是说,失败的那几次**不是写不完,是还没开口**:按实测 130~170 字/秒,
    // 97 字只要 0.6 秒,剩下的 3.6 秒全花在首字之前。一个 8 秒的总闸门对这两种情况
    // 一视同仁,于是一旦撞上「模型排队、首字迟迟不来」,用户就要等满 8 秒才被告知
    // 「本轮没有记忆」—— 最坏的等待时间花在了最没希望的那一半上。
    //
    // 所以加一道**首字闸门**:ttfbTimeoutMs 内一个字都没到就直接收手,把最坏等待
    // 从 timeoutMs 砍到 ttfbTimeoutMs。注意它是总闸门的**子闸**,不是第二段独立预算:
    // 首字到了只是撤掉这道闸,生成仍然受 timeoutMs 这个总上限约束,最坏总时长
    // 一分钟都不多 —— 用「首字慢就压缩生成时间」换「确定性的等待上限」,这是有意的。
    let timedOut = false;
    let phase = 'ttfb';
    let firstTokenAt = 0;
    // ttfb 预算不超过总预算:测试用极小的 timeoutMs 时仍然按老语义在 total 内收手。
    const ttfbWanted = opts.ttfbTimeoutMs && opts.ttfbTimeoutMs > 0 ? opts.ttfbTimeoutMs : 4_000;
    const ttfbBudget = Math.min(Math.max(200, ttfbWanted), opts.timeoutMs);
    // 总闸门:语义与改造前完全一致(超出 timeoutMs 就掐)。
    const totalTimer = setTimeout(() => {
        timedOut = true;
        phase = firstTokenAt > 0 ? 'gen' : 'ttfb';
        ac.abort();
    }, opts.timeoutMs);
    // 首字闸门:更早收手,专门治「还没开口」。
    const ttfbTimer = setTimeout(() => {
        if (firstTokenAt > 0)
            return;
        timedOut = true;
        phase = 'ttfb';
        ac.abort();
    }, ttfbBudget);
    const onFirstToken = () => {
        firstTokenAt = Date.now();
        clearTimeout(ttfbTimer);
    };
    const sink = { text: '' };
    // 截断要「引流」而不是「损失」:告诉调用方后面还有,以及去哪看全文。
    // 硬 slice 会让模型以为记忆本身就这么短,反而更容易编造缺失的细节。
    const buildResult = (source, partial) => {
        const truncated = source.length > opts.maxOutputChars;
        const text = truncated
            ? `${source.slice(0, Math.max(1, opts.maxOutputChars - TRUNCATE_HINT.length))}${TRUNCATE_HINT}`
            : source;
        return partial
            ? { text, sourceIds, truncated, partial: true }
            : { text, sourceIds, truncated };
    };
    try {
        const streamed = await streamText(ctx, route, buildRebuildSystem(opts.maxOutputChars), user, opts, ac.signal, sink, onFirstToken);
        const raw = sink.text.trim();
        // 计时随成功/失败一起回传:短预算下的失败到底是「还没开口」还是「写不完」,
        // 只能靠 ttftMs 与 genMs 的比值回答(见 RebuildDiagnostics.ttftMs 注释)。
        if (diag) {
            diag.ttftMs = streamed.ttftMs;
            diag.genMs = streamed.genMs;
            diag.chars = raw.length;
        }
        if (!raw) {
            if (diag) {
                diag.reason = timedOut ? 'timeout' : 'empty';
                if (timedOut)
                    diag.timedOutPhase = phase;
            }
            return undefined;
        }
        // 被掐断 ≠ 必然抛异常:实测宿主在 abort 后可能把流「正常结束」,
        // 那时 for-await 平静返回,异常分支根本进不来 —— 半句话会被当成完整回忆注入
        // (2026-12-01 首轮:44 字断在「我提了两个新」,日志里 truncated/partial 全是空)。
        // 所以「有没有说完」必须自己判,不能只靠异常。
        if (timedOut) {
            if (diag)
                diag.timedOutPhase = phase;
            if (raw.length < PARTIAL_MIN_CHARS) {
                if (diag)
                    diag.reason = 'timeout';
                return undefined;
            }
            logger.info(`[recall-rebuild] 重建被掐断(未抛错),保留已生成的 ${raw.length} 字`);
            return buildResult(raw, true);
        }
        return buildResult(raw, false);
    }
    catch (err) {
        // 超时也要抢救:模型已经吐出来的那部分是真话,只是没说完。
        // 线上 44 次阻塞重建里有 11 次(25%)落在 8 秒档 —— 那时候往往已经写了几百字,
        // 直接丢掉换成「本轮无记忆」是最差的选择:代价已经付了,收益却全扔。
        const partial = sink.text.trim();
        // 异常路径拿不到 streamText 的返回值,但字数还在 sink 里:有它才能判断
        // 「这次抢救回多少」,否则日志里只剩「超时」两个字。
        if (diag) {
            diag.chars = partial.length;
            // 必须先记阶段再抢救返回:抢救分支自己 return 了,漏在这里等于
            // 「超时了但日志说不出卡在哪一段」—— 而那正是要调 ttfbTimeoutMs 还是 timeoutMs 的唯一依据。
            if (timedOut)
                diag.timedOutPhase = phase;
        }
        if (timedOut && partial.length >= PARTIAL_MIN_CHARS) {
            logger.info(`[recall-rebuild] 重建超时,保留已生成的 ${partial.length} 字`);
            return buildResult(partial, true);
        }
        if (diag) {
            diag.reason = timedOut ? 'timeout' : 'error';
            if (timedOut)
                diag.timedOutPhase = phase;
        }
        logger.warn(`[recall-rebuild] 重建调用失败(跳过本轮): ${err instanceof Error ? err.message : String(err)}`);
        return undefined;
    }
    finally {
        clearTimeout(totalTimer);
        clearTimeout(ttfbTimer);
        signal?.removeEventListener('abort', onAbort);
    }
}
