/**
 * 睡眠巩固层(长期记忆子系统):本插件自己的「二次长期记忆」。
 *
 * 类比人脑睡眠巩固:白天碎片(海马体)夜间回放、迁移到新皮层成为稳定记忆,
 * 同时修剪弱记忆、建立联想。对应到本插件:
 * - 底层记忆插件 = 海马体(即时捕获碎片);
 * - 本插件 consolidate 层 = 新皮层(把碎片聚类 → LLM 抽象为稳定记忆 → 联想扩散 → 低频遗忘);
 * - 产出只存自己的目录(<DSH_HOME>/recall-rebuild/consolidated/),绝不写底层记忆库。
 *
 * 本文件:巩固层存储(记忆条目/联想图/meta)+ 纯逻辑(聚类/相似度/遗忘判定)。
 * 引擎(LLM 抽象、触发调度)在 consolidate.ts。
 */
import { factRelation, sameStatement } from './facts.js';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { LoggerLike } from './store.js';

/**
 * 条目状态:
 * - active —— 参与召回;
 * - dormant —— 被「遗忘」(召回降权),可被重新提起唤醒;
 * - superseded —— 被新记忆取代(用户改口/搬家/换工作),旧事实不再成立。
 * 三者都不删除、都不写底层记忆库。
 */
export type ConsolidatedStatus = 'active' | 'dormant' | 'superseded';

/** 巩固记忆条目。 */
export interface ConsolidatedMemory {
  id: string;
  /** 归属用户(参与 IM 命名空间隔离);null = 桌面/共享/无主。 */
  userKey: string | null;
  type: 'stable-fact' | 'pattern' | 'preference' | 'relationship' | 'mood';
  content: string;
  /** 蒸馏来源:底层记忆 id 列表。 */
  sourceIds: string[];
  /** 最后一次明确支持该事实的原始证据时间，旧数据可缺省。 */
  evidenceAt?: number;
  /** 置信度 0-1:来源碎片数、一致性、命中频率共同决定。 */
  confidence: number;
  status: ConsolidatedStatus;
  /** 被哪条新记忆取代(superseded 时的指针,便于溯源与翻案)。 */
  supersededBy?: string;
  /** 被取代的时间。 */
  supersededAt?: number;
  createdAt: number;
  updatedAt: number;
  /** 被召回命中的次数(越用越稳)。 */
  touchCount: number;
  lastRecalledAt?: number;
}

export type ConsolidatedType = ConsolidatedMemory['type'];

/**
 * 一条联想边:weight 是累计强化次数,at 是最后一次强化的时间(用于边权衰减)。
 * at 缺省(老数据)按「从未衰减」处理,不给历史库凭空扣分。
 */
export interface LinkEdge {
  weight: number;
  label: string;
  at?: number;
}

/** 联想图:条目 id → 关联条目 id → 边。 */
export type LinkGraph = Record<string, Record<string, LinkEdge>>;

export interface ConsolidateMeta {
  lastRunAt: number;
  runCount: number;
  /**
   * 巩固层数据布局/语义版本。缺失 = 1(初版)。
   *
   * 存在的理由:B 缺陷(每轮把整份 active 列表都 touch 一遍)把存量的
   * confidence 与 touchCount 一起抬成了假数据 —— 这两个字段是派生量,
   * 一旦被写坏,修代码是救不回来的,必须在加载时重算一次。带版本号是为了
   * 让「重算」只发生一次,而不是每次启动都把用户后来的正常使用痕迹抹掉。
   */
  schemaVersion?: number;
}

/**
 * 当前数据语义版本。
 * 2 = 修了 touch 错位(只有真正进窗的条目才 touch)之后的版本;
 * 从 1 升到 2 时会把存量条目的 confidence / touchCount 按来源碎片的真实
 * 支持度重算一遍(见 normalizeOnLoad)。
 */
export const SCHEMA_VERSION = 2;

/** 遗忘判定的两个参数(与 ConsolidateOptions 里同名项一致,这里避免循环依赖)。 */
export interface ForgetOpts {
  confidenceThreshold: number;
  dormantDays: number;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * 置信度:来源碎片越多越稳(0.25 起,每多 1 条 +0.1,封顶 0.9)。
 *
 * 0.1.33 之前这里**只吃碎片数**,于是生产库 352 条里 281 条(80%)卡在同一个
 * 0.35 —— 因为其中 304 条只有 1 条来源碎片。一个只在 0.35 和 0.45 之间取值的
 * 「置信度」其实不是置信度,是碎片计数器的换皮:它无法回答「这两条 1 碎片条目
 * 哪个更可信」,而这个区别是真实存在的(见 support 参数)。
 *
 * support 是「抽象有没有走样」:本轮碎片与产出陈述的平均相似度。同样 1 条碎片,
 * 原样复述(0.9)与概括到失焦(0.2)的可信度不该一样。缺省不算(迁移时只有
 * sourceIds 计数,没有原文可算)。
 *
 * 从 consolidate.ts 挪到这里:数据迁移(normalizeOnLoad)要用同一个公式重算,
 * 两处各写一份迟早会漂。
 */
export function calcConfidence(fragmentCount: number, support?: number): number {
  const base = Math.min(0.9, 0.25 + fragmentCount * 0.1);
  if (support === undefined || !Number.isFinite(support)) return base;
  // 只用高于 0.3 的部分,且不减分:概括本来就会改动字面,支撑度低只说明「这次
  // 抽象改动大」,不代表这条陈述是错的 —— 把它扣到基准分以下,等于用一个文本
  // 相似度去否决一条刚由 LLM 从证据里提炼出来的事实。
  const bonus = (0.25 * Math.max(0, Math.min(1, support) - 0.3)) / 0.7;
  return Math.min(0.95, Math.round((base + bonus) * 1000) / 1000);
}

/**
 * 证据支撑度:产出陈述与本轮各条碎片的平均相似度(0..1)。
 *
 * 语义是「这次抽象守不守得住原文」,不是「这段文本好不好」。所以取平均值而不是
 * 最大值:一簇 5 条里 1 条高度吻合、4 条对不上,平均下来会露馅,最大值会被
 * 那条吻合的掩盖。
 */
export function evidenceSupport(evidence: string[], statement: string): number {
  const list = evidence.filter((e) => typeof e === 'string' && e.length > 0);
  if (list.length === 0) return 0;
  let sum = 0;
  for (const e of list) sum += similarity(statement, e);
  return sum / list.length;
}

/** 中文 2-gram + 空白词的 token 集合(用于轻量相似度聚类,无需 LLM)。 */
const STOP = new Set([
  '用户', '喜欢', '一个', '这个', '那个', '什么', '怎么', '我们', '你们', '他们',
  '因为', '所以', '但是', '如果', '就是', '还是', '已经', '可以', '没有',
  '的', '了', '我', '你', '他', '她', '它', '在', '是', '和', '与', '及', '都',
  '很', '也', '就', '不', '吗', '呢', '啊', '呀', '吧', '哦', '哈', '嗯', '哎',
]);

export function tokenize(s: string): string[] {
  const t = (s ?? '').toLowerCase().trim();
  if (!t) return [];
  const out = new Set<string>();
  for (let i = 0; i < t.length - 1; i++) {
    const g = t.slice(i, i + 2);
    if (g.trim() && !STOP.has(g)) out.add(g);
  }
  for (const w of t.split(/\s+/)) {
    if (w.length > 1 && !STOP.has(w)) out.add(w);
  }
  return [...out];
}

/** Jaccard 相似度。 */
export function similarity(a: string, b: string): number {
  const ta = tokenize(a);
  const tb = tokenize(b);
  if (ta.length === 0 || tb.length === 0) return 0;
  const setB = new Set(tb);
  let inter = 0;
  for (const x of ta) if (setB.has(x)) inter += 1;
  const union = new Set([...ta, ...tb]).size;
  return union === 0 ? 0 : inter / union;
}

/**
 * 包含度(overlap coefficient):较短一侧的 token 有多大比例被较长一侧覆盖。
 *
 * 为什么改口检测不用 Jaccard:两句话只差一个「值」时(「用户住在杭州」vs
 * 「用户住在成都」),Jaccard 只有 0.43 —— 被差异本身稀释;而包含度是 0.6,
 * 因为两句的主体结构完全一致,差异只在那个槽位上。矛盾覆盖要抓的正是这种
 * 「同一句话换了个值」,不是「话题接近」。
 */
export function containment(a: string, b: string): number {
  const ta = tokenize(a);
  const tb = tokenize(b);
  if (ta.length === 0 || tb.length === 0) return 0;
  const small = ta.length <= tb.length ? ta : tb;
  const big = new Set(ta.length <= tb.length ? tb : ta);
  let inter = 0;
  for (const x of small) if (big.has(x)) inter += 1;
  return inter / small.length;
}

/** 字符级最长公共子序列长度(只需长度,不需要回溯路径)。 */
function lcsLength(a: string, b: string): number {
  const s = a.slice(0, 200);
  const t = b.slice(0, 200);
  if (!s || !t) return 0;
  let prev = new Array<number>(t.length + 1).fill(0);
  for (let i = 1; i <= s.length; i++) {
    const cur = new Array<number>(t.length + 1).fill(0);
    for (let j = 1; j <= t.length; j++) {
      cur[j] = s[i - 1] === t[j - 1] ? prev[j - 1]! + 1 : Math.max(prev[j]!, cur[j - 1]!);
    }
    prev = cur;
  }
  return prev[t.length]!;
}

/** 子序列匹配的对齐位置(用于把差异定位成「哪一段被换掉了」)。 */
function lcsMatch(a: string, b: string): [number, number][] {
  const s = a.slice(0, 200);
  const t = b.slice(0, 200);
  const n = s.length;
  const m = t.length;
  if (n === 0 || m === 0) return [];
  const w = m + 1;
  const dp = new Int32Array((n + 1) * w);
  for (let i = 1; i <= n; i++) {
    for (let j = 1; j <= m; j++) {
      dp[i * w + j] =
        s[i - 1] === t[j - 1]
          ? dp[(i - 1) * w + (j - 1)]! + 1
          : Math.max(dp[(i - 1) * w + j]!, dp[i * w + (j - 1)]!);
    }
  }
  const pairs: [number, number][] = [];
  let i = n;
  let j = m;
  while (i > 0 && j > 0) {
    if (s[i - 1] === t[j - 1]) {
      pairs.push([i - 1, j - 1]);
      i -= 1;
      j -= 1;
    } else if (dp[(i - 1) * w + j]! >= dp[i * w + (j - 1)]!) {
      i -= 1;
    } else {
      j -= 1;
    }
  }
  return pairs.reverse();
}

/** 一次改口判定:分数 + 差异形态。 */
export interface SupersedeJudgement {
  /** 子序列比例(0~1)。 */
  score: number;
  /** 差异是否只是「同一模板换一个等长槽位」(或补/省两个字)。 */
  sameTemplate: boolean;
  /** 差异是否只是「同一句话的省略/补充」(用于识别重复观察)。 */
  sameFact: boolean;
  /**
   * 差异是否只是「换了个说法」—— 与 sameFact 同源,但**不去掉** sameTemplate 的情形。
   *
   * 为什么需要第三个字段:sameFact 与 sameTemplate 是互斥的(见下方 sameFact 的注释),
   * 这个互斥让「只差一个虚词」的句子两边都不认 —— findTwin 要 `sameFact && !sameTemplate`,
   * findSupersedePairs 要 `sameTemplate && !sameFact`。存量去重不该受这个互斥约束:
   * 它没有「新证据」可依,只问「这两条是不是同一件事的两种写法」,而「分两条链路」与
   * 「有两条链路」正是同一件事的两种写法。实测三组并存的 HEAD 里,正是这一对被判成
   * sameTemplate=true / sameFact=false 而永远收敛不掉。
   */
  formVariant: boolean;
}

const EMPTY_JUDGEMENT: SupersedeJudgement = { score: 0, sameTemplate: false, sameFact: false, formVariant: false };

/**
 * 判断新旧两句话的差异「长什么样」,而不只是「差多少」。
 *
 * 只用分数会同时犯两种错,而且方向相反:
 * - 「用户的妈妈住在杭州」vs「用户住在杭州」分数 1.0 —— 新句子整句都是旧句子的子序列,
 *   但那是**少了三个字**(换了主语),不是改口;
 * - 「用户的手机是 iPhone 13」vs「…iPhone 15」分数 0.9 以上 —— 差异只有 1 个字,
 *   但那是**换了一个值**,不是重复观察。
 * 所以这里把差异段按子序列对齐切出来,再看每一段是什么形状:
 * 等长的单槽替换(≤4 字)= 改口;纯补/纯省(≤2 字)= 省略或补充;
 * 其他(整块换掉、加了一长串、删了一长串)= 两条不同的事,谁也不该取代谁。
 */
export function judgeSupersede(oldText: string, freshText: string, threshold: number): SupersedeJudgement {
  const x = (oldText ?? '').trim().toLowerCase();
  const y = (freshText ?? '').trim().toLowerCase();
  if (!x || !y) return EMPTY_JUDGEMENT;
  const score = supersedeScore(x, y);
  if (score < threshold) return { score, sameTemplate: false, sameFact: false, formVariant: false };

  const relation = factRelation(x, y);
  if (relation) return { score, sameTemplate: relation === 'conflict', sameFact: false, formVariant: false };
  const pairs = lcsMatch(x, y);
  const gaps: { removed: string; added: string }[] = [];
  let oi = 0;
  let fi = 0;
  for (const [i, j] of pairs) {
    if (i > oi || j > fi) gaps.push({ removed: x.slice(oi, i), added: y.slice(fi, j) });
    oi = i + 1;
    fi = j + 1;
  }
  if (oi < x.length || fi < y.length) gaps.push({ removed: x.slice(oi), added: y.slice(fi) });

  // 同一件事:一字不差,或一方就是另一方的省略(补几个字、省几个字)。
  // 「补/省」必须整句成立——「iPhone 13」→「iPhone 15」也是 1 个字的差异,
  // 但那是换值,不是省略,所以不能靠「差异很短」来判断。
  // 且补上的不能是「的…」这类限定语:「用户的妈妈住在杭州」→「用户住在杭州」
  // 多出来的「的妈妈」换了主语,是两件事,不是同一件事说得更短。
  // 用「的」开头意味着补上的是一个限定语(我的妈妈 / 我的女朋友),换了主语;
  // 出现在句子中间的「的」只是修饰,不影响主语(「…,练的是指弹曲目」)。
  const extra = x === y ? '' : x.includes(y) ? x.replace(y, '') : y.includes(x) ? y.replace(x, '') : null;
  const contained = extra !== null && extra.length <= 10 && !extra.trimStart().startsWith('的');

  // 第二种「同一件事」:两句互不包含(谁也当不了谁的子串),但按子序列对齐后
  // 差异**全部落在同一侧**(纯补或纯省),或者两侧只有近义虚词互换。这是生产
  // 库里近重复条目的主要形状:
  //
  //   走两条独立链路 …两者互不影响。  →  分两条链路 …
  //   只查看插件内的更新时间和规则    →  只查看更新时间和规则
  //
  // 前者是「换一个虚词 + 删一个形容词 + 删句尾一句解释」,后者是「省掉一个修饰词」。
  // 它们字面既不互为子串(contained 拿不到 extra),差异段数又 ≥2 且每段长度不一
  // (sameTemplate 只认单槽等长替换),于是永远既不强化也不取代 —— 每轮巩固都
  // 再造一条近义条目,几轮之后同一件事就有四五个说法并存。
  //
  // 三道保险,防止把「换了值」当成「换了说法」:
  // 1. 两侧都动的那一段,只能是 ≤2 字的虚词互换(走→分、是→为);「杭州→成都」
  //    「iPhone 13→15」这类实词/数值替换一律出局。
  // 2. 单侧差异 ≤8 字,且整体 ≤24 字:超出的多半是新信息,不该合并。
  // 3. 差异里只要出现数字串(含中文数字、版本号、日期),或补上的以「的」开头
  //    (那是限定语,换了主语),一律出局。
  const NUMERAL_SEQ = /^[0-9零一二三四五六七八九十百千万两半.:\-\/]+$/;
  // 近义虚词白名单:判断「换了个说法」时只认这些字,实词一个都不放行。
  const FUNC_CHARS = new Set('走分有是为由把与和及即则就也都还会能要被给对向从到同叫用做说讲看法'.split(''));
  const moved = gaps.filter((g) => g.removed.length + g.added.length > 0);
  let movedChars = 0;
  let movedText = '';
  let formOnly = moved.length > 0;
  for (const g of moved) {
    movedChars += g.removed.length + g.added.length;
    movedText += g.removed || g.added;
    if (g.removed && g.added) {
      const swap =
        g.removed.length <= 2 &&
        g.added.length <= 2 &&
        [...g.removed].every((c) => FUNC_CHARS.has(c)) &&
        [...g.added].every((c) => FUNC_CHARS.has(c));
      if (!swap) formOnly = false;
    } else {
      const side = g.removed || g.added;
      if (side.length > 8 || NUMERAL_SEQ.test(side.trim())) formOnly = false;
    }
  }
  // 改口:至少有一处「槽位被换掉」(删一段又补一段),其余差异只能是补/省两个字。
  // 只删不补是省略(同一件事说得更短),不该把长的那条藏起来。
  // 「十月二十三号」→「十一月二十三号」在子序列对齐里只是插入了一个「一」,
  // 但那是把日期换了个值:纯插入的数字字符算换槽,不算补字。
  //
  // 这段必须排在 sameFact 之前:两个判定是互斥的,谁先成立谁说话。
  // 只差一个虚词(「分两条链路」→「有两条链路」)两句同时满足「换了个说法」与
  // 「换了个值」的形状,若让 sameFact 也认,findTwin 与 findSupersedePairs 会同时
  // 跳过它 —— 那正是这类条目永远不收敛的直接原因。
  const NUMERAL = /^[零一二三四五六七八九十百千万两半]+$/;
  const swapped = gaps.some((g) => (g.removed && g.added) || (g.added && NUMERAL.test(g.added)));
  const sameTemplate =
    swapped &&
    gaps.every((g) => {
      if (g.removed && g.added) return Math.max(g.removed.length, g.added.length) <= 6;
      return Math.max(g.removed.length, g.added.length) <= 2;
    });

  const relaxed =
    formOnly &&
    score >= Math.max(threshold, 0.9) &&
    movedChars <= 24 &&
    !movedText.trimStart().startsWith('的');

  // 「换了说法」不看 sameTemplate 互斥:纯虚词互换(分→有)两句既是「换了说法」,
  // 又长得像「换了个值」,存量去重靠 containment ≥0.85 与 formOnly 两道闸兜底即可。
  const formVariant = contained || relaxed;
  const sameFact = contained || (relaxed && !sameTemplate);

  return { score, sameTemplate, sameFact, formVariant };
}

/**
 * 改口判定分:字符级最长公共子序列 / 较短一方的长度。
 *
 * 为什么不用 Jaccard 或二元组包含度:改口的典型形态是「同一句话换了个值」
 * (用户住在杭州 → 用户住在成都),差异被摊到每一个 2-gram 上,Jaccard 只有 0.25、
 * 包含度只有 0.5;而按字符看,两句话 6 个字里有 4 个字符按序相同 = 0.67。
 * 差异「只占一个槽位」这件事,只有子序列比例能表达。
 */
export function supersedeScore(a: string, b: string): number {
  const x = (a ?? '').trim().toLowerCase();
  const y = (b ?? '').trim().toLowerCase();
  if (!x || !y) return 0;
  return lcsLength(x, y) / Math.min(x.length, y.length);
}

/**
 * 找出「新条目取代旧条目」的对:同一用户、同一类型、内容不同,且改口判定分够高。
 *
 * 门槛(默认 0.6)刻意高于聚类阈值(0.25):聚类只要「话题沾边」,
 * 覆盖要求「几乎同一句话」——误判成取代会藏起一条仍然为真的记忆,
 * 代价比漏判高。二元组包含度(≥0.3)只作廉价预筛,挡住绝大多数无关对,
 * 免得对全库每条记忆都跑一遍 O(n·m) 的子序列计算。
 * 同一条旧记忆一轮最多被取代一次(取分最高的新条目)。
 */
export function findSupersedePairs(
  fresh: { id: string; type: ConsolidatedType; content: string; userKey: string | null }[],
  existing: ConsolidatedMemory[],
  threshold: number,
): [string, string][] {
  const pairs: [string, string][] = [];
  const freshIds = new Set(fresh.map(m => m.id));
  const byId = new Map(existing.map(m => [m.id, m]));
  for (const old of existing) {
    if (old.status === 'superseded') continue;
    let bestId = '';
    let bestScore = 0;
    for (const f of fresh) {
      if (f.id === old.id || f.type !== old.type || f.userKey !== old.userKey) continue;
      if (sameStatement(f.content, old.content)) continue;
      const next = byId.get(f.id);
      if (next?.status === 'superseded') continue;
      // 本轮一起产出的两条不能凭数组顺序互相取代。旧证据重新入队也不能倒灌。
      if (freshIds.has(old.id) || old.evidenceAt !== undefined) {
        if (next?.evidenceAt === undefined || old.evidenceAt === undefined || next.evidenceAt <= old.evidenceAt) continue;
      }
      if (next?.evidenceAt !== undefined && old.evidenceAt !== undefined &&
          factRelation(old.content, f.content) === 'conflict') {
        if (next.evidenceAt > (byId.get(bestId)?.evidenceAt ?? -Infinity)) {
          bestId = f.id;
          bestScore = 1;
        }
        continue;
      }
      if (containment(f.content, old.content) < 0.3) continue; // 预筛:连话题都不沾边
      const j = judgeSupersede(old.content, f.content, threshold);
      // 分数够高还不够:必须是「同一模板换了一个值」。
      // 「用户的妈妈住在杭州」→「用户住在杭州」分数 1.0,但那是换了主语的两件事。
      if (!j.sameTemplate || j.sameFact || j.formVariant) continue;
      const bestTime = byId.get(bestId)?.evidenceAt ?? -Infinity;
      const nextTime = next?.evidenceAt ?? -Infinity;
      if (nextTime > bestTime || (nextTime === bestTime && j.score > bestScore)) {
        bestScore = j.score;
        bestId = f.id;
      }
    }
    if (bestId) {
      pairs.push([bestId, old.id]);
    }
  }
  return pairs;
}

/**
 * 找出「同一件事又被观察了一次」的旧条目(用于强化置信度而不是再造一条重复记忆)。
 *
 * 与改口检测共用子序列分,但门槛更高:改口是「同一句话换个值」(0.6 即可),
 * 强化要求「几乎是同一句话」(默认 0.85),否则「用户住在杭州」会被当成
 * 「用户住在成都」的重复观察,新事实永远进不来。
 * 被取代(superseded)的条目不参与:旧话不能靠重复出现自己翻案。
 */
export function findTwin(
  content: string,
  type: ConsolidatedType,
  userKey: string | null,
  existing: ConsolidatedMemory[],
  threshold: number,
): ConsolidatedMemory | undefined {
  let best: ConsolidatedMemory | undefined;
  let bestScore = 0;
  for (const m of existing) {
    if (m.status === 'superseded') continue;
    if (m.type !== type || m.userKey !== userKey) continue;
    const j = judgeSupersede(m.content, content, threshold);
    // 「同一件事」= 一字不差 / 一方是另一方的省略(补几个字、省几个字),
    // 而不是「换个值的同一模板」——那正是改口,该由 supersede 处理。
    if (!j.sameFact || j.sameTemplate) continue;
    if (j.score > bestScore) {
      bestScore = j.score;
      best = m;
    }
  }
  return best;
}

/**
 * 找出「同一件事存了好几份」的存量重复组(用于一次性收敛,而不是等下一轮产出撞上)。
 *
 * 为什么需要它:findTwin / findSupersedePairs 都只在**新产出**时比对,
 * 存量里已经并存的近义条目没有任何机制会再碰它们 —— 实测 352 条里有 17 个
 * 重复组、涉及 38 条,其中 13 个组仍有 ≥2 条 active。这些变体会同时挤进
 * mergeConsolidated 的配额(maxResults × 2),一条事实的四个说法就能占掉
 * 五个槽位里的四个,把话题多样性挤没。
 *
 * 判定比新产出时更严:包含度 ≥ 0.85 且 judgeSupersede 认定 sameFact。
 * 阈值必须高于 supersedeThreshold(0.6),因为这里没有「新证据」可依,
 * 只凭文本就近合并 —— 误合并会让两条真事实永久丢掉一条,代价远高于漏判。
 *
 * 返回 [保留, 被合并] 对:每个组保留 keepScore 最高的一条(同分取更新的),
 * 其余指向它。调用方负责把「被合并」标成 superseded(可翻案,不物理删除)。
 */
export function findDuplicatePairs(
  memories: ConsolidatedMemory[],
  now: number,
  minContainment = 0.85,
): [string, string][] {
  const pool = memories.filter((m) => m.status !== 'superseded');
  // 先按「该留谁」排序,保证每个组里先被访问到的是更该保留的那条
  const order = pool
    .slice()
    .sort((a, b) => keepScore(b, now) - keepScore(a, now) || b.createdAt - a.createdAt);
  const claimed = new Set<string>();
  const pairs: [string, string][] = [];
  for (const keep of order) {
    if (claimed.has(keep.id)) continue;
    for (const other of order) {
      if (other.id === keep.id || claimed.has(other.id)) continue;
      if (other.type !== keep.type || (other.userKey ?? null) !== (keep.userKey ?? null)) continue;
      if (containment(keep.content, other.content) < minContainment) continue;
      // 用 formVariant 而不是 sameFact:sameFact 与 sameTemplate 互斥,「分两条链路」↔
      // 「有两条链路」这种纯虚词互换会被判成 sameTemplate=true / sameFact=false,
      // 于是 findTwin 与 findSupersedePairs 双双跳过它,存量里就永远留着两个说法。
      const j = judgeSupersede(keep.content, other.content, 0.6);
      if (!j.formVariant) continue;
      claimed.add(other.id);
      pairs.push([keep.id, other.id]);
    }
    claimed.add(keep.id);
  }
  return pairs;
}

/**
 * 贪心聚类:按相似度阈值把碎片分组。
 * 返回下标分组数组,每个碎片最多进入一个簇。
 */
export function clusterize(
  items: { id: string; content: string }[],
  threshold: number,
  maxCluster: number,
): string[][] {
  const clusters: string[][] = [];
  const used = new Set<string>();
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (!item || used.has(item.id)) continue;
    const group: string[] = [item.id];
    used.add(item.id);
    for (let j = 0; j < items.length && group.length < maxCluster; j++) {
      if (i === j) continue;
      const other = items[j];
      if (!other || used.has(other.id)) continue;
      if (similarity(item.content, other.content) >= threshold) {
        group.push(other.id);
        used.add(other.id);
      }
    }
    if (group.length > 1 || item.content.length >= 12) clusters.push(group);
  }
  return clusters;
}

/** 口头引述框架:「用户说他……」「用户提到……」说的是「怎么说的」,不是「说的什么」。 */
const SPEECH_OPENERS = new Set(['说', '讲', '问', '答', '称', '喊']);

/**
 * 模板开头词:它们是「句式」而不是「话题」,不剥掉的话所有条目都会挤在「用户倾向」上。
 *
 * 表里全是实测出现频率最高的几个(「用户倾向」25 条、「用户维护」19、「用户希望」16、
 * 「用户偏好」12、「用户要求」14)—— 这些词本身不携带话题,真正的主题从它们之后才开始。
 * 顺序有意从长到短:先匹配「经常/总是」这类双字词,避免被单字词抢先切错。
 */
const TEMPLATE_OPENERS = [
  '倾向', '习惯', '希望', '偏好', '要求', '正在', '经常', '通常', '偶尔', '总是',
  '打算', '计划', '喜欢', '想要', '目前', '最近', '一般', '每天',
];

/**
 * 取「主题前缀」:剥掉主语「用户」与模板开头词后,真正话题的前 4 个字。
 *
 * 这样取而不是直接拿前 4 个字的原因(实测):生产库里 99 条记忆只共享 7 个裸前缀,
 * 而裸前缀是「用户倾向」「用户维护」这种**句式**,按它合并会把「倾向早睡」和
 * 「倾向咖啡因敏感」揉进一次 LLM 调用,抽象出一条谁都不是的含混记忆。
 * 剥掉模板词后,「早睡早起」与「咖啡因敏感」前缀不同、不会被合并;而
 * 「维护 dotfiles 仓库」与「维护 dotfiles 配置」前缀同为「dotf」、正确合并。
 *
 * 引述框架(「用户说他……」)无法判断话题,直接返回空串表示「不可用于合并」——
 * 宁可少合并,也不要把不相干的话题揉在一起。剥完不足 4 字同样返回空串。
 */
export function topicPrefix(content: string, n = 4): string {
  let t = (content ?? '').replace(/\s+/g, '');
  if (!t) return '';
  if (t.startsWith('用户')) t = t.slice(2);
  if (SPEECH_OPENERS.has(t[0] ?? '')) return '';
  // 最多剥两层(「用户»倾向»…」/「用户»经常»…」),再多就是在删正文了
  for (let i = 0; i < 2; i++) {
    const hit = TEMPLATE_OPENERS.find((w) => t.startsWith(w));
    // 剥完至少要留下一个完整的 4 字话题,否则说明整条就是个套话
    if (!hit || t.length - hit.length < n) break;
    t = t.slice(hit.length);
  }
  if (SPEECH_OPENERS.has(t[0] ?? '')) return '';
  return t.length < n ? '' : t.slice(0, n);
}

/** 两条内容是否共享主题前缀(供测试与调用方判断)。 */
export function sharedPrefix(a: string, b: string, n = 4): boolean {
  const x = topicPrefix(a, n);
  return x !== '' && x === topicPrefix(b, n);
}

/**
 * 同前缀聚类合并(5.3)。
 *
 * 为什么不能只靠 similarity:tokenize 用 2-gram 且把「用户」当停用词,于是
 * 「用户倾向早睡」与「用户倾向咖啡因敏感」只剩「倾向」一个共同 token,Jaccard 远
 * 低于 clusterThreshold(0.25)—— 它们各自成簇、各调一次 LLM、各产一条 50 字短句。
 * 实测 325 条里有 99 条只共享 7 个前缀(「用户倾向」25、「用户维护」19 …),
 * 这正是「数量膨胀、信息稀释」的来源。
 *
 * 所以这里补一条与相似度正交的判据:前缀相同即视为同一主题,只要该前缀下的簇数
 * 达到 minCount 就并成一簇,交给同一次 LLM 抽象(配合 prompt 的「同主题合并」要求)。
 * minCount 是防误伤的下限:两个同前缀的簇很可能只是措辞巧合,不值得为它放宽。
 *
 * 返回新的簇数组;合并后的簇落在原顺序首次出现的位置,maxCluster 是硬上限。
 */
export function mergePrefixClusters(
  clusters: string[][],
  items: { id: string; content: string }[],
  minCount: number,
  maxCluster: number,
): string[][] {
  if (minCount <= 0 || clusters.length < 2) return clusters;
  const byId = new Map(items.map((i) => [i.id, i.content]));
  const slots: { prefix: string; groups: number[] }[] = [];
  for (let gi = 0; gi < clusters.length; gi++) {
    const g = clusters[gi] ?? [];
    // 一个簇的代表 = 首条碎片;簇内本来就同主题,不必逐条比前缀
    const head = byId.get(g[0] ?? '');
    if (!head) continue;
    const prefix = topicPrefix(head);
    // 空前缀 = 引述框架开头或过短,不参与合并(见 topicPrefix 的说明)
    if (!prefix) continue;
    const slot = slots.find((s) => s.prefix === prefix);
    if (slot) slot.groups.push(gi);
    else slots.push({ prefix, groups: [gi] });
  }
  const absorbed = new Set<number>();
  const out: string[][] = [];
  for (let gi = 0; gi < clusters.length; gi++) {
    if (absorbed.has(gi)) continue;
    const g = clusters[gi] ?? [];
    const head = byId.get(g[0] ?? '');
    const prefix = head ? topicPrefix(head) : '';
    const slot = prefix ? slots.find((s) => s.prefix === prefix) : undefined;
    const ids = slot && slot.groups.length >= minCount ? slot.groups : [gi];
    if (ids.length === 1) {
      out.push(g);
      continue;
    }
    const merged: string[] = [];
    for (const j of ids) {
      for (const id of clusters[j] ?? []) {
        if (merged.length >= maxCluster) break;
        merged.push(id);
      }
      absorbed.add(j);
    }
    out.push(merged);
  }
  return out;
}

/**
 * 语义近似连边(6.1):给定一批「刚被观察到的」条目,在已有条目里找语义最近的几条补边。
 *
 * 为什么需要:生产链路只在**同轮产出**之间连边,跨轮、跨主题的关联永远建立不起来 ——
 * 实测 325 条里 150 条(46%)是孤立节点,「联想扩散」对近一半记忆完全不生效。
 * 这里按相似度补跨轮边,让「上周提过的偏好」和「今天的同类偏好」连得上。
 *
 * 返回 [a, b, weight] 三元组,weight 直接取相似度(0.35–1):边权不再恒为 1,
 * 越像的一对连得越紧密,衰减后仍能压过偶然共现。
 */
export function pickSemanticLinks(
  observed: { id: string; content: string; userKey: string | null }[],
  candidates: ConsolidatedMemory[],
  threshold: number,
  maxPerItem: number,
): [string, string, number][] {
  if (threshold <= 0 || observed.length === 0 || candidates.length === 0) return [];
  const self = new Set(observed.map((o) => o.id));
  const pairs: [string, string, number][] = [];
  for (const o of observed) {
    const scored: { id: string; sim: number }[] = [];
    for (const c of candidates) {
      if (c.id === o.id || self.has(c.id)) continue;
      if (c.status === 'superseded') continue;
      // 同一用户才连边:跨用户的相似内容只是说法巧合,连上会污染隔离
      if (c.userKey !== o.userKey) continue;
      const sim = similarity(o.content, c.content);
      if (sim >= threshold) scored.push({ id: c.id, sim });
    }
    scored.sort((a, b) => b.sim - a.sim);
    for (const s of scored.slice(0, maxPerItem)) pairs.push([o.id, s.id, s.sim]);
  }
  return pairs;
}

/** 边权半衰期:30 天掉一半,与 dormantDays 同量级(联想也该随记忆一起变淡)。 */
export const LINK_HALF_LIFE_DAYS = 30;

/**
 * 边的有效权重:weight × 0.5^(ageDays / 30)。
 * 没有 at 的老边视为「刚刚强化过」—— 升级不该凭空抹掉用户已有的联想。
 */
export function effectiveWeight(edge: LinkEdge, now: number): number {
  if (!edge.at) return edge.weight;
  const ageDays = Math.max(0, (now - edge.at) / DAY_MS);
  return edge.weight * Math.pow(0.5, ageDays / LINK_HALF_LIFE_DAYS);
}

/** 反复被命中的条目不再遗忘(用过的记忆越用越稳)。 */
const PIN_TOUCH_COUNT = 3;

/**
 * 每次命中给置信度的增量:让「越用越稳」有真实梯度,而不是只靠 touchCount 硬扛。
 *
 * 取 0.02 而不是 0.05(实测教训):0.05 时从 0.85 起命中 2 次就封顶 0.95,生产库
 * 325 条里 241 条(74%)顶在同一个数字 —— 置信度作为「稳定性信号」对绝大多数条目
 * 完全失去区分能力,遗忘机制只对最初就低分的少数条目生效。
 * 现在 0.35 起要连续命中 30 次才爬到 0.95,「命中次数」能真正拉开条目之间的差距。
 * 代价是脆弱条目爬到过线(0.40)需要 3 次命中而不是 1 次 —— 这正是想要的:
 * 一次偶然命中不该把临时观察到的东西变成长期记忆。
 */
export const TOUCH_CONFIDENCE_GAIN = 0.02;

/**
 * 每次「重复观察」给置信度的增量。
 * 高于召回命中的 TOUCH_CONFIDENCE_GAIN(0.05):用户又亲口说了一遍同一件事,
 * 比「检索系统又匹配到它」是更强的证据;但仍需多次才能从脆弱(0.35)爬到 0.95 封顶。
 */
export const REINFORCE_CONFIDENCE_GAIN = 0.1;

/** 顶格线:touch 的上限就是它,达到即视为「这个信号对这条已经没有分辨力」。 */
export const SATURATION_CEILING = 0.95;

/**
 * 顶格比例的上限。超过就说明置信度又一次退化成常数了。
 *
 * 为什么是 0.3 而不是更高:0.02 的单次增益下,一条从 0.35 起步的记忆要连续命中 30 次
 * 才摸到 0.95 —— 正常使用里能顶格的只该是少数被反复验证的条目。如果三成以上都顶格,
 * 多半是增益又调大了、或者加固路径在无差别 touch,两者都会让遗忘机制整体失效。
 */
export const SATURATION_MAX_RATIO = 0.3;

/** 一个记忆集合的置信度分布快照(诊断用,不参与打分)。 */
export interface ConfidenceStats {
  count: number;
  /** 达到顶格线的条数。 */
  saturated: number;
  /** 顶格条数 / 总数(空集合为 0)。 */
  ratio: number;
  median: number;
  min: number;
  max: number;
}

/**
 * 算置信度分布。存在的意义是让「信号饱和」这件事有个可断言的数:
 * 生产库曾经 325 条里 241 条(74%)顶在 0.95,而当时没有任何指标会因此报警。
 */
export function confidenceStats(
  memories: { confidence: number }[],
  ceiling = SATURATION_CEILING,
): ConfidenceStats {
  const values = memories.map((m) => m.confidence).filter((v) => Number.isFinite(v));
  if (values.length === 0) return { count: 0, saturated: 0, ratio: 0, median: 0, min: 0, max: 0 };
  const sorted = [...values].sort((a, b) => a - b);
  const saturated = values.filter((v) => v >= ceiling).length;
  return {
    count: values.length,
    saturated,
    ratio: saturated / values.length,
    // 偶数个取中间两个的均值:像 [0.4,0.5,0.95,0.95] 这种双峰分布,
    // 直接取 sorted[n/2] 会报 0.95,把「一半条目其实很低」这个事实盖掉。
    median:
      sorted.length % 2 === 1
        ? (sorted[(sorted.length - 1) / 2] ?? 0)
        : ((sorted[sorted.length / 2 - 1] ?? 0) + (sorted[sorted.length / 2] ?? 0)) / 2,
    min: sorted[0] ?? 0,
    max: sorted[sorted.length - 1] ?? 0,
  };
}

/**
 * 休眠窗口(天):一条记忆要沉默多久才算「想不起来了」。
 *
 * 为什么不是一个恒定的 dormantDays:
 * 0.1.32 实测 339 条 active 里 284 条(84%)会在 2026-12-27 ~ 12-31 这五天里
 * 集体休眠 —— 因为它们都是 11-27 ~ 12-01 那几天集中巩固出来的,而旧判据只看
 * 「沉默有没有超过 30 天」,与条目自己的证据强度无关。于是「遗忘」不是逐条发生的,
 * 而是一次性悬崖:同一天 84% 的记忆一起睡着,而每轮唤醒上限只有 2 条。
 *
 * 现在窗口由置信度决定:高出 confidenceThreshold 越多,给的沉默期越长
 * (0.4 → 1 倍,0.65 → 2 倍,0.9 → 3 倍)。0.35 的条目窗口最短,这不是惩罚,
 * 而是如实反映「它只有一次观察支撑」—— 但它是**留得短**,不是**统一处死**。
 * 命中过 PIN_TOUCH_COUNT 次以上直接不睡,这条硬钉留在 isDormant 里。
 *
 * 光有渐变窗口还不够:生产库 281/339 条置信度都是 0.35,同一批在同一个窗口里
 * 到期,仍然会在同一周集体睡着。真正的解法在扫描侧 —— consolidate.ts 每轮
 * 最多让一批(按 keepScore 从低到高)入睡,把悬崖摊成缓坡,见 forgetSleepBudget。
 *
 * 注意窗口是「沉默多久」而不是「创建多久」:lastRecalledAt 优先,命中一次就重置。
 */
export function dormancyWindowDays(
  m: Pick<ConsolidatedMemory, 'confidence'>,
  opts: ForgetOpts,
): number {
  const base = Math.max(1, opts.dormantDays);
  // 置信度系数:高出阈值越多越难睡。阈值本身是拐点,不是闸门。
  const above = Math.max(0, (m.confidence ?? 0) - opts.confidenceThreshold);
  return base * (1 + above * 4);
}

/**
 * 单轮遗忘预算:一次巩固最多让多少条入睡。
 *
 * 为什么要设上限:0.1.32 实测 284/339 条(84%)的沉默期会在 2026-12-27 ~ 12-31
 * 这五天里同时到期。于是一次巩固扫描就把 84% 的记忆一起改写成 dormant ——
 * 这不是「逐渐遗忘」,是同一天的系统性脑梗:候选池瞬间缩到 16%,而每轮唤醒
 * 上限只有 2 条,回不来。
 *
 * 一次只睡一批(按 keepScore 从低到高,最该忘的先忘),剩下的下次再来。这样
 * 「遗忘」重新变成分布在多轮里的过程,而不是一个时间点上的批量操作,而且
 * 评分高的条目天然最后才睡。
 *
 * 下限 4 条:库很大时 10% 已经很多,库很小(比如 10 条)时 10% 就是 1 条,
 * 那样一次巩固只睡 1 条会拖太久。上限不设 —— 库越小 10% 越小,但 4 条兜底
 * 已经足够让 10 条的库在两三轮内完成。
 */
export function forgetSleepBudget(activeCount: number): number {
  return Math.max(4, Math.ceil(Math.max(0, activeCount) * 0.1));
}

/**
 * 遗忘判定:沉默超过自己的窗口 **且** 没被真正用过 → dormant。
 *
 * 顺序还是有讲究:
 * 1. 先看使用强度 —— 命中过 PIN_TOUCH_COUNT 次以上的条目视为「用过」,不睡;
 * 2. 再看沉默时长 —— 与 dormancyWindowDays 算出的**自己的**窗口比,而不是与
 *    全库同一个 dormantDays 比。这一条是 0.1.33 的改动:旧实现第一行是
 *    `if (m.confidence >= opts.confidenceThreshold) return false;`,于是 339 条里
 *    295 条(84%)因为都卡在 0.35 而共享同一条生死判据,同一周集体睡着。
 *    把阈值从「闸门」改成「拐点」之后,置信度才真的在决定「还能留多久」。
 *
 * 高置信条目不再是**永不**遗忘,而是窗口极长(0.9 → 3 倍)。没有任何一条记忆
 * 该是永久免疫的:4 个月没被提起的高置信条目,允许它睡着,被提及时靠
 * reviveSimilarity 醒回来 —— 这比「永占候选名额」诚实。
 *
 * status 不参与判定。这里曾经第一行是 `if (m.status === 'dormant') return true;`,
 * 它把休眠变成单向的:睡着之后这里永远返回 true,而召回侧又只遍历 active 条目,
 * 休眠条目再也拿不到 touch —— 永远醒不过来,连用户手动 edit 都救不回来。
 * 现在 dormant 只是「上次扫描算出的缓存结论」,每次按当前证据重算,
 * 睡着之后被重新提起(命中 / 编辑)就能醒。
 */
export function isDormant(
  m: ConsolidatedMemory,
  now: number,
  opts: { confidenceThreshold: number; dormantDays: number },
): boolean {
  if (m.touchCount >= PIN_TOUCH_COUNT) return false;
  const last = m.lastRecalledAt ?? m.createdAt;
  return now - last > dormancyWindowDays(m, opts) * DAY_MS;
}

/** 单条巩固条目在本轮召回里的处置结论(纯函数,便于验证)。 */
export interface InjectionDecision {
  inject: boolean;
  /** 本轮因「又被提起」而唤醒(原为 dormant)。 */
  revived: boolean;
  reason: 'active' | 'revived' | 'revived-capped' | 'dormant' | 'irrelevant' | 'superseded';
  /** 与本轮证据(召回碎片)的最高相似度:排序权重与日志都用它,不是常量。 */
  best: number;
}

/**
 * 决定一条巩固条目本轮是否注入、是否需要唤醒。
 *
 * 三种状态的处理必须分开:
 * - superseded 永不注入,也绝不能被「话题相似」唤醒 —— 被取代的旧事实
 *   (「用户住在杭州」)与新事实(「用户搬到成都」)恰恰是高度相似的,
 *   用相似度复活它等于把刚纠正的错话重新说一遍;
 * - dormant 靠证据复活:本轮召回碎片与它足够相似 = 它又被提起了;
 * - active 也必须与证据相关才注入(activeMinSimilarity,取 0 退回旧的无条件注入)。
 *
 * 为什么 active 也要过相关性闸门:巩固层里存的是「恒定的高置信通用条目」,
 * 它们与当前话题无关却是最高分 —— 无条件注入等于每轮都把同一批老话塞进提示词,
 * 同时把真正切题的碎片挤出 maxResults*2 的窗外。实测 79 轮日志里巩固条目被引用
 * 524 次、底层碎片仅 146 次(3.6:1),而对话内容几乎碰不到其中九成条目。
 * 0.2 是用真实日志回放标定的:339 条 active × 每轮真实碎片,平均 7.3 条过线
 * (p90 15),正好与 10 个候选槽位同量级;0.1 平均 37.8 条 ≈ 等于不筛。
 *
 * 唤醒的「生效」与「注入」是两件事:被提起的休眠条目都会 touch(于是醒),
 * 但一轮最多附带注入 maxInject 条,免得一堆沾边旧记忆稀释重建质量。
 *
 * 返回的 best 是这条条目与本轮证据的最高相似度:调用方拿它当排序权重
 * (原先一律 priority 10),日志里也拿它解释「为什么这条进来了」。
 */
export function decideInjection(
  m: ConsolidatedMemory,
  evidence: string[],
  opts: { reviveSimilarity: number; maxInject: number; activeMinSimilarity?: number },
  revivedSoFar: number,
): InjectionDecision {
  if (m.status === 'superseded') return { inject: false, revived: false, reason: 'superseded', best: 0 };
  // best 只算一次:active 的相关性闸门与 dormant 的唤醒判定用的是同一个证据强度。
  let best = 0;
  for (const e of evidence) best = Math.max(best, similarity(m.content, e));
  if (m.status === 'active') {
    const gate = opts.activeMinSimilarity ?? 0;
    if (gate > 0 && best < gate) return { inject: false, revived: false, reason: 'irrelevant', best };
    return { inject: true, revived: false, reason: 'active', best };
  }
  if (best < opts.reviveSimilarity) return { inject: false, revived: false, reason: 'dormant', best };
  const inject = revivedSoFar < opts.maxInject;
  return { inject, revived: true, reason: inject ? 'revived' : 'revived-capped', best };
}

/**
 * 容量淘汰:超出上限时保留谁。
 *
 * 为什么不能只「丢最老的」(v0.1.25 的做法):那等价于假设「老 = 不重要」,但巩固层
 * 里恰恰是早期的稳定偏好与长期规律分值最高 —— 按时间淘汰会先把最有价值的记忆扔掉,
 * 留下最近几天的一堆碎片。实测 325 条 / 114 条每天,约 8 天就会撞上默认 1200 上限。
 *
 * 现在的评分是「置信度 × 使用强度 × 新鲜度」:
 * - confidence:来源碎片支持的稳定度(TOUCH_CONFIDENCE_GAIN 调小后这一维重新有了区分力);
 * - touchCount:被召回命中过几次(乘对数,避免单次命中就压过一切);
 * - 新鲜度:90 天半衰,只作为同分时的次序依据,不主导淘汰。
 * 同分时**先丢最老的** —— 保留原策略作为兜底次序,让输出对同一份数据可复现。
 *
 * 定义在存储层而不是 web.ts:淘汰从「渲染投影时顺手做」变成了「落盘前必须做」,
 * 否则 memories.json 会无限增长(投影层淘汰只影响画布,不影响磁盘)。
 */
export function keepScore(m: ConsolidatedMemory, now: number): number {
  const touches = Math.log1p(Math.max(0, m.touchCount ?? 0));
  const ageDays = Math.max(0, (now - (m.updatedAt ?? m.createdAt)) / DAY_MS);
  const freshness = Math.pow(0.5, ageDays / 90);
  const statusFactor = m.status === 'superseded' ? 0.3 : m.status === 'dormant' ? 0.6 : 1;
  return (m.confidence ?? 0) * (1 + touches) * (0.5 + 0.5 * freshness) * statusFactor;
}

/** 按 keepScore 淘汰到 maxNodes 条,返回的数组仍按 createdAt 升序(渲染器契约)。 */
export function evictByScore(
  memories: ConsolidatedMemory[],
  maxNodes: number,
  now = Date.now(),
): ConsolidatedMemory[] {
  if (maxNodes <= 0 || memories.length <= maxNodes) return memories;
  const ranked = memories
    .map((m) => ({ m, s: keepScore(m, now) }))
    .sort((a, b) => (b.s - a.s) || (b.m.createdAt - a.m.createdAt));
  const keep = new Set(ranked.slice(0, maxNodes).map((r) => r.m.id));
  return memories.filter((m) => keep.has(m.id));
}

/** 按快照读取的巩固层存储(内存态 + 原子落盘)。 */
export class ConsolidatedStore {
  private readonly dir: string;
  private readonly logger: LoggerLike;
  private memories: Map<string, ConsolidatedMemory> = new Map();
  private links: LinkGraph = {};
  private meta: ConsolidateMeta = { lastRunAt: 0, runCount: 0 };
  private readonly files = {
    memories: 'memories.json',
    links: 'links.json',
    meta: 'meta.json',
    pending: 'pending.json',
  };

  constructor(dir: string, logger: LoggerLike) {
    this.dir = dir;
    this.logger = logger;
  }

  ensureDir(): void {
    try {
      fs.mkdirSync(this.dir, { recursive: true });
    } catch (err) {
      this.logger.warn(
        `[recall-rebuild] 巩固层目录创建失败: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  private readJson<T>(file: string, fallback: T): T {
    try {
      const raw = fs.readFileSync(path.join(this.dir, file), 'utf8');
      return JSON.parse(raw) as T;
    } catch {
      return fallback;
    }
  }

  private writeJson(file: string, data: unknown): boolean {
    try {
      const p = path.join(this.dir, file);
      const tmp = `${p}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
      fs.renameSync(tmp, p);
      return true;
    } catch (err) {
      this.logger.warn(
        `[recall-rebuild] 巩固层写 ${file} 失败: ${err instanceof Error ? err.message : String(err)}`,
      );
      return false;
    }
  }

  /** 上一次加载时执行的数据迁移结果(没迁移过就为 undefined)。 */
  lastMigration?: { from: number; to: number; changed: number; backup: string };

  /** 从磁盘加载(容错:文件缺失/损坏 → 空)。加载后会做一次数据版本迁移。 */
  load(opts: Partial<ForgetOpts> = {}): void {
    this.ensureDir();
    const mems = this.readJson<ConsolidatedMemory[]>(this.files.memories, []);
    this.memories = new Map(mems.map((m) => [m.id, m]));
    this.links = this.readJson<LinkGraph>(this.files.links, {});
    this.meta = this.readJson<ConsolidateMeta>(this.files.meta, { lastRunAt: 0, runCount: 0 });
    this.normalizeOnLoad(Date.now(), opts);
  }

  /**
   * 无视版本号强制重算一遍(给用户一个手动兜底:例如怀疑旧版本又写坏了数据)。
   * 与自动迁移共用同一套口径与备份逻辑。
   */
  forceNormalize(opts: Partial<ForgetOpts> = {}, now = Date.now()): void {
    this.meta.schemaVersion = 1;
    this.normalizeOnLoad(now, opts);
  }

  /**
   * 数据版本迁移:把被 bug 写坏的派生字段(confidence / touchCount / lastRecalledAt)
   * 按**真实证据**重算一遍。
   *
   * 为什么必须做、且必须在加载时做:
   * - confidence 与 touchCount 都是派生量,不是用户输入。旧实现每轮把整份 active
   *   列表都 touch 一遍,于是 339 条条目的 touchCount 一起涨到 6~58,confidence
   *   一起顶到 0.95。修代码只改未来的行为,**改不了已经写进文件的假数据**。
   * - 假数据的后果不是「数字难看」:isDormant 第一行判 confidence >= 0.4 直接放行,
   *   于是全员永不休眠 —— 遗忘机制在这批数据上等于没有;同时 keepScore 让它们以
   *   10 倍以上的分数压过新记忆,容量淘汰一旦触发就先扔最新的。
   *
   * 重算口径(只用文件里本来就有的信息,不编造):
   * - confidence = calcConfidence(sourceIds.length)。碎片数才是「这条记忆被几次
   *   独立观察支撑过」的真实证据。1 条 → 0.35(脆弱),2 条 → 0.45(过线)。
   * - touchCount = 0、lastRecalledAt 清空。原来的计数已经无法区分「真用上」和
   *   「被批量误触」,继续沿用等于把噪音当信号;从 0 重新累计,损失只有几天的
   *   真实命中记录,换来的是遗忘与淘汰从此可用。
   * - superseded 条目只重算 confidence(它们不参与注入与淘汰排序的主体),
   *   status 保持 superseded 不变 —— 「曾经这么记过」本身就是价值。
   *
   * 只迁移一次:迁移写完 meta.schemaVersion,之后每次加载直接跳过,不会把用户
   * 后续正常使用攒出来的真实 touchCount 反复抹掉。
   */
  private normalizeOnLoad(now: number, opts: Partial<ForgetOpts> = {}): void {
    const forgetOpts: ForgetOpts = {
      confidenceThreshold: opts.confidenceThreshold ?? 0.4,
      dormantDays: opts.dormantDays ?? 30,
    };
    const from = this.meta.schemaVersion ?? 1;
    if (from >= SCHEMA_VERSION) return;
    if (this.memories.size === 0) {
      // 空库(新装)不需要迁移,只补版本号,免得以后误判成「待迁移的老数据」。
      this.meta.schemaVersion = SCHEMA_VERSION;
      this.writeJson(this.files.meta, this.meta);
      return;
    }

    // 迁移前留一份原样备份。这是用户攒了几天的真实记忆,重算口径再怎么保守,
    // 也不该是「不可回退」的操作。
    const backup = `${this.files.memories}.v${from}.bak`;
    try {
      fs.copyFileSync(
        path.join(this.dir, this.files.memories),
        path.join(this.dir, backup),
      );
    } catch (err) {
      // 备份失败就不动数据:宁可这次不迁移,也不能在没有退路的情况下改写记忆库。
      this.logger.warn(
        `[recall-rebuild] 巩固层迁移备份失败,本次跳过迁移: ${err instanceof Error ? err.message : String(err)}`,
      );
      return;
    }

    let changed = 0;
    for (const m of this.memories.values()) {
      const support = Math.max(1, (m.sourceIds ?? []).length);
      const next = calcConfidence(support);
      if (m.status !== 'superseded') {
        m.confidence = next;
        m.touchCount = 0;
        delete m.lastRecalledAt;
        m.status = isDormant(m, now, forgetOpts) ? 'dormant' : 'active';
      } else {
        m.confidence = next;
      }
      changed += 1;
    }

    this.meta.schemaVersion = SCHEMA_VERSION;
    this.writeJson(this.files.memories, [...this.memories.values()]);
    this.writeJson(this.files.meta, this.meta);
    this.lastMigration = { from, to: SCHEMA_VERSION, changed, backup };

    this.logger.info(
      `[recall-rebuild] 巩固层数据迁移 v${from} → v${SCHEMA_VERSION}:` +
        ` 重算 ${changed} 条条目的置信度与命中次数(备份 ${backup})。` +
        ` 起因:旧版每轮误触全部条目,置信度普遍虚高到 0.95、休眠永不触发。`,
    );
  }

  saveAll(): boolean {
    const memories = this.writeJson(this.files.memories, [...this.memories.values()]);
    const links = this.writeJson(this.files.links, this.links);
    const meta = this.writeJson(this.files.meta, this.meta);
    return memories && links && meta;
  }

  list(): ConsolidatedMemory[] {
    return [...this.memories.values()];
  }

  get(id: string): ConsolidatedMemory | undefined {
    return this.memories.get(id);
  }

  /** 新增或合并条目(同 id 更新)。 */
  upsert(m: ConsolidatedMemory): void {
    this.upsertMany([m]);
  }

  /** 批量新增/合并:一次落盘(一轮巩固产出多条时避免逐条全量重写)。 */
  upsertMany(items: ConsolidatedMemory[]): void {
    if (items.length === 0) return;
    for (const m of items) this.memories.set(m.id, m);
    this.writeJson(this.files.memories, [...this.memories.values()]);
  }

  /** 命中一次:计数 +1、更新 lastRecalledAt;同时按遗忘规则降权。 */
  touch(id: string, now: number, opts: { confidenceThreshold: number; dormantDays: number }): void {
    this.touchMany([id], now, opts);
  }

  /**
   * 批量命中:同一轮召回里命中的所有条目**只落盘一次**。
   *
   * 原先 mergeConsolidated 对每条 active 条目单独 touch,而 touch 每次都把整份
   * memories.json 重写一遍 —— 一轮召回 N 条记忆就写 N 次全量 JSON(写放大),
   * 在记忆库大的机器上是明显的 IO 抖动。批量写把 N 次降到 1 次,语义完全不变。
   */
  touchMany(ids: string[], now: number, opts: { confidenceThreshold: number; dormantDays: number }): number {
    let changed = 0;
    for (const id of ids) {
      const m = this.memories.get(id);
      if (!m) continue;
      // 被取代的旧记忆不再参与召回,自然也不该被 touch 复活
      if (m.status === 'superseded') continue;
      m.touchCount += 1;
      m.lastRecalledAt = now;
      // 命中 = 这条记忆又「被用了一次」:置信度小幅上调,休眠条目由此复活
      m.confidence = Math.min(0.95, m.confidence + TOUCH_CONFIDENCE_GAIN);
      m.status = isDormant(m, now, opts) ? 'dormant' : 'active';
      changed += 1;
    }
    if (changed > 0) this.writeJson(this.files.memories, [...this.memories.values()]);
    return changed;
  }

  /**
   * 用户手动修正一条记忆:替换内容、把置信度抬到「用户亲口确认」档、状态回 active。
   *
   * 为什么单独一个方法:命中(touch)是「间接证据」——这条记忆又被检索到了,
   * 所以只给 TOUCH_CONFIDENCE_GAIN 的小幅上调;而 edit 是「直接证据」——
   * 用户看着这条记忆说「它应该这么记」。直接证据不该再因为「很久没被提起」
   * 被判休眠,否则用户越是想救回一条记错的记忆,它越可能在下一次扫描里睡着。
   */
  revise(
    id: string,
    content: string,
    opts: { confidenceThreshold: number; dormantDays: number },
  ): ConsolidatedMemory | undefined {
    const m = this.memories.get(id);
    if (!m) return undefined;
    const now = Date.now();
    m.content = content;
    m.evidenceAt = now;
    m.confidence = Math.max(m.confidence, Math.min(0.95, opts.confidenceThreshold + 0.3));
    m.updatedAt = now;
    // 用户手改 = 重新主张这条记忆:沉默期归零(与 reinforceMany 同理),否则
    // 一条 createdAt 很老、用户刚刚亲手修正的记忆会在下一轮扫描里立刻睡着。
    m.lastRecalledAt = now;
    // 曾被取代的也翻案,不再背 superseded 的包袱
    delete m.supersededBy;
    delete m.supersededAt;
    m.status = isDormant(m, now, opts) ? 'dormant' : 'active';
    this.writeJson(this.files.memories, [...this.memories.values()]);
    return m;
  }

  /**
   * 强化:同一件事又被观察到 n 次 → 置信度按次上调,条目回到 active。
   *
   * 这是「置信度动态化」的入口:confidence 不再只在创建时算一次、之后只靠召回
   * 命中微调;真实世界里的重复观察(用户又提了一次同一件事)本身就是证据。
   * 每次强化给 REINFORCE_CONFIDENCE_GAIN(0.1),高于召回命中的 0.05 ——
   * 又听用户说了一遍,比「检索系统又匹配到它」强得多。
   */
  reinforceMany(ids: string[], now: number, opts: { confidenceThreshold: number; dormantDays: number }): number {
    let changed = 0;
    for (const id of ids) {
      const m = this.memories.get(id);
      if (!m || m.status === 'superseded') continue;
      m.confidence = Math.min(0.95, m.confidence + REINFORCE_CONFIDENCE_GAIN);
      m.updatedAt = now;
      // 又被观察到了 = 沉默期归零。不重置的话,一条刚刚被重新确认的老记忆
      // 仍然按它的 createdAt 计算沉默天数:置信度从 0.35 涨到 0.45 也救不回来
      // (窗口 30 → 36 天,而它已经沉默 40 天),「重复观察抬高置信度」就成了空转。
      m.lastRecalledAt = now;
      m.status = isDormant(m, now, opts) ? 'dormant' : 'active';
      changed += 1;
    }
    if (changed > 0) this.writeJson(this.files.memories, [...this.memories.values()]);
    return changed;
  }

  /**
   * 新记忆取代旧记忆(用户改口/搬家/换工作):旧条目标记 superseded 并指向新条目。
   *
   * 为什么不直接删掉旧条目:记忆的价值不只在「当前为真」,还在「曾经这么记过」——
   * 用户后来说「我记错了」时,那条被取代的记忆就是证据。删了就不可翻案。
   * 联想边迁到新条目:被取代的是内容,不是它在联想图里的位置。
   */
  supersedeMany(pairs: [string, string][], now: number): number {
    let changed = 0;
    for (const [newId, oldId] of pairs) {
      const fresh = this.memories.get(newId);
      const old = this.memories.get(oldId);
      if (!fresh || !old || newId === oldId || fresh.status === 'superseded' || fresh.userKey !== old.userKey) continue;
      if (old.status === 'superseded') continue; // 已被取代,不叠加指针
      old.status = 'superseded';
      old.supersededBy = newId;
      old.supersededAt = now;
      old.updatedAt = now;
      for (const [neighbor, edge] of Object.entries(this.links[oldId] ?? {})) {
        if (neighbor === newId) continue;
        if (!this.links[newId]) this.links[newId] = {};
        const cur = this.links[newId][neighbor];
        if (!cur || cur.weight < edge.weight) this.links[newId][neighbor] = { ...edge };
      }
      delete this.links[oldId];
      changed += 1;
    }
    if (changed > 0) {
      this.writeJson(this.files.memories, [...this.memories.values()]);
      this.writeJson(this.files.links, this.links);
    }
    return changed;
  }

  /** 用户主动删除:物理移除条目及全部联想边(与被动遗忘不同,这是显式操作)。 */
  remove(id: string): boolean {
    if (!this.memories.has(id)) return false;
    this.memories.delete(id);
    delete this.links[id];
    for (const k of Object.keys(this.links)) {
      delete this.links[k]?.[id];
      if (Object.keys(this.links[k] ?? {}).length === 0) delete this.links[k];
    }
    this.writeJson(this.files.memories, [...this.memories.values()]);
    this.writeJson(this.files.links, this.links);
    return true;
  }

  /**
   * 存储层容量治理:条目数超上限时按 keepScore 淘汰,连同其联想边一起清掉。
   *
   * 为什么必须在落盘前做(而不只是投影时做):投影层淘汰只决定「画布上显示哪些」,
   * memories.json 本身仍在无限增长。实测 99 条/天,默认上限 1200,十来天就撑满;
   * 一旦撑满,旧逻辑(截断丢最老)又会先扔掉最有价值的早期稳定记忆。
   *
   * 与 remove() 的区别:这里是批量、按分数、且**不落盘**(由调用方统一 saveAll 一次),
   * 避免 1200 次全量 JSON 重写。返回被淘汰的条目 id。
   */
  evictToLimit(maxEntries: number, now = Date.now()): string[] {
    if (maxEntries <= 0) return [];
    const all = [...this.memories.values()];
    if (all.length <= maxEntries) return [];
    const keep = new Set(
      all
        .slice()
        .sort((a, b) => keepScore(b, now) - keepScore(a, now) || b.createdAt - a.createdAt)
        .slice(0, maxEntries)
        .map((m) => m.id),
    );
    const dropped: string[] = [];
    for (const m of all) {
      if (keep.has(m.id)) continue;
      this.memories.delete(m.id);
      delete this.links[m.id];
      for (const k of Object.keys(this.links)) {
        delete this.links[k]?.[m.id];
        if (Object.keys(this.links[k] ?? {}).length === 0) delete this.links[k];
      }
      dropped.push(m.id);
    }
    return dropped;
  }

  /** 联想扩散:给一对条目加关联边(weight 累加)。 */
  addLink(a: string, b: string, label: string): void {
    this.addLinks([[a, b]], label);
  }

  /** 批量加边:只落盘一次(同轮巩固的 n 条产出会形成 n²/2 对边)。 */
  addLinks(pairs: [string, string][], label: string, now = Date.now()): void {
    let changed = 0;
    for (const [a, b] of pairs) {
      if (!a || !b || a === b) continue;
      if (!this.links[a]) this.links[a] = {};
      const edge = this.links[a][b];
      if (edge) {
        edge.weight += 1;
        edge.at = now;
      } else {
        this.links[a][b] = { weight: 1, label, at: now };
      }
      changed += 1;
    }
    if (changed > 0) this.writeJson(this.files.links, this.links);
  }

  /**
   * 批量加**带权**边(语义近似连边用,6.1/6.2)。
   *
   * 与 addLinks 的区别:那里的 +1 表示「又共现了一次」,强度只有次数一个维度;
   * 这里按相似度累加(0–1),于是「几乎一样的两条」连一次就比「勉强沾边的一对」
   * 连三次更紧 —— 生产数据里边权恒为 1 正是因为它只有共现这一个来源。
   * 权重仍会被 effectiveWeight 的半衰期衰减,不会因为一次高相似就永久压倒一切。
   */
  addWeightedLinks(pairs: [string, string, number][], label: string, now = Date.now()): void {
    let changed = 0;
    for (const [a, b, w] of pairs) {
      if (!a || !b || a === b) continue;
      const delta = Number.isFinite(w) && w > 0 ? w : 0;
      if (delta <= 0) continue;
      if (!this.links[a]) this.links[a] = {};
      const edge = this.links[a][b];
      if (edge) {
        edge.weight += delta;
        edge.at = now;
      } else {
        this.links[a][b] = { weight: delta, label, at: now };
      }
      changed += 1;
    }
    if (changed > 0) this.writeJson(this.files.links, this.links);
  }

  /**
   * 取某条目的强关联(有效权重 ≥ minWeight),按有效权重降序。
   *
   * 「有效权重」= 累计权重 × 半衰期衰减。为什么要衰减:同轮巩固会给簇内
   * 所有条目两两连边,一次「同一批碎片」就能造出一堆 weight 很高的边;
   * 若权重只增不减,半年前一次偶然的共同出现会和昨天的反复共现一样强,
   * 联想扩散就会被陈旧边占满。
   */
  strongLinks(
    id: string,
    minWeight: number,
    max: number,
    now = Date.now(),
  ): { id: string; weight: number; effective: number }[] {
    const edges = this.links[id] ?? {};
    return Object.entries(edges)
      .map(([tid, e]) => ({ id: tid, weight: e.weight, effective: effectiveWeight(e, now) }))
      // 留 1e-9 容差:刚写入的边 effective 是 1.9999999…,别被浮点误差挡在门槛外
      .filter((e) => e.effective >= minWeight - 1e-9)
      .sort((x, y) => y.effective - x.effective)
      .slice(0, max);
  }

  /**
   * 联想图快照(只读,给「记忆识海」可视化用)。
   *
   * 返回**深拷贝的边值**:调用方(web 层)会把 weight 拿去衰减/归一化,
   * 直接给内部对象就等于把存储层交给渲染代码改,迟早出错。
   * 不返回 Map/私有字段,是因为渲染层只需要「谁连着谁、多强」。
   */
  linkGraph(): LinkGraph {
    const out: LinkGraph = {};
    for (const [a, adj] of Object.entries(this.links)) {
      const copy: Record<string, LinkEdge> = {};
      for (const [b, e] of Object.entries(adj)) copy[b] = { ...e };
      out[a] = copy;
    }
    return out;
  }

  /**
   * 两跳联想扩散:从命中条目出发,一跳邻居 + 二跳邻居(按有效权重衰减)。
   *
   * 一跳是「同轮一起被巩固过」(强共现);二跳是「我联想到的人,又联想到的事」,
   * 只在两跳都很强时才带出来 —— 二跳分 = w1 × w2 / 阈值²,低于 minScore 的丢弃。
   * 这样「A 常和 B 一起出现、B 常和 C 一起出现」能带出 C,但弱链拼不出假联想。
   */
  diffuse(
    id: string,
    opts: { hop1Min: number; hop2Min: number; minScore: number; maxHop1: number; maxHop2: number },
    now = Date.now(),
  ): { id: string; hop: 1 | 2; score: number }[] {
    const out: { id: string; hop: 1 | 2; score: number }[] = [];
    const seen = new Set<string>([id]);
    const origin = this.memories.get(id);
    const visible = (target: string) => {
      if (!origin) return true; // 允许对独立构建的纯图进行离线计算
      const node = this.memories.get(target);
      return node?.status === 'active' && node.userKey === origin.userKey;
    };
    const hop1 = this.strongLinks(id, opts.hop1Min, opts.maxHop1, now);
    for (const e of hop1) {
      if (seen.has(e.id) || !visible(e.id)) continue;
      seen.add(e.id);
      out.push({ id: e.id, hop: 1, score: e.effective });
    }
    for (const e of hop1) {
      if (!visible(e.id)) continue;
      const second = this.strongLinks(e.id, opts.hop2Min, opts.maxHop2, now);
      for (const s of second) {
        if (seen.has(s.id) || !visible(s.id)) continue;
        const score = (e.effective * s.effective) / (opts.hop2Min * opts.hop2Min);
        if (score < opts.minScore) continue;
        seen.add(s.id);
        out.push({ id: s.id, hop: 2, score });
        if (out.filter((x) => x.hop === 2).length >= opts.maxHop2) break;
      }
    }
    return out;
  }

  // ── 待巩固碎片缓冲(pending) ────────────────────────────────
  /** 读 pending 碎片(容错)。 */
  pending(): { id: string; content: string; userKey: string | null; evidenceAt?: number; ts: number }[] {
    return this.readJson(this.files.pending, []);
  }

  /** 追加 pending 碎片(去重,限量防膨胀)。 */
  addPending(items: { id: string; content: string; userKey: string | null; evidenceAt?: number }[], max: number): void {
    const cur = this.pending();
    const key = (p: { id: string; userKey: string | null }) => JSON.stringify([p.userKey, p.id]);
    const byKey = new Map(cur.map((p) => [key(p), p]));
    const now = Date.now();
    let changed = false;
    for (const it of items) {
      const prior = byKey.get(key(it));
      if (prior) {
        if (prior.evidenceAt !== undefined && (it.evidenceAt ?? -Infinity) < prior.evidenceAt) continue;
        if (prior.content === it.content && prior.evidenceAt === it.evidenceAt) continue;
        prior.evidenceAt = it.evidenceAt;
        prior.content = it.content;
        prior.ts = now;
      } else {
        if (cur.length >= max) continue;
        const entry = { ...it, ts: now };
        cur.push(entry);
        byKey.set(key(entry), entry);
      }
      changed = true;
    }
    if (changed) this.writeJson(this.files.pending, cur);
  }

  /** 仅确认本次成功的快照，保留模型运行期间同 ID 的改写和其他用户的碎片。 */
  acknowledgePending(done: ReturnType<ConsolidatedStore['pending']>): boolean {
    const key = (p: typeof done[number]) => JSON.stringify([p.userKey, p.id, p.ts, p.content, p.evidenceAt]);
    const completed = new Set(done.map(key));
    return this.writeJson(this.files.pending, this.pending().filter((p) => !completed.has(key(p))));
  }

  /**
   * 清空 pending(巩固完成/放弃)。
   * @param doneIds 若给出,只移除这些 id(本轮实际处理过的碎片),其余保留待下次;
   *                省略则整份清空。
   */
  clearPending(doneIds?: string[]): void {
    if (!doneIds) {
      this.writeJson(this.files.pending, []);
      return;
    }
    const done = new Set(doneIds);
    const rest = this.pending().filter((p) => !done.has(p.id));
    this.writeJson(this.files.pending, rest);
  }

  /** 更新 meta(lastRunAt/runCount)。 */
  markRun(now: number): void {
    this.meta.lastRunAt = now;
    this.meta.runCount += 1;
    this.writeJson(this.files.meta, this.meta);
  }

  metaInfo(): ConsolidateMeta {
    return { ...this.meta };
  }

  /**
   * 触发判定:pending 数量达标 且 距上次巩固超过最短间隔。
   *
   * pendingMaxAgeMs 是「碎片不许烂在队列里」的兜底。0.1.32 实测 pending 长期停在
   * 27~31 条,而门槛是 40 —— 差 9 条就一轮都不跑,于是巩固停了,连带遗忘扫描
   * 也一起停了(遗忘原先只挂在巩固轮上),队列里最老的碎片在那儿躺了好几天。
   * 碎片的时效性是有价的:一条上周的观察,这周才被抽象成「稳定事实」,中间那
   * 段对话早就没有上下文了。
   *
   * 所以除了「够多」,再给一条「够久」:队首碎片超过 pendingMaxAgeMs 就放行,
   * 哪怕只有几条。不传(或传 0)退回只按数量判定。
   */
  shouldRun(
    opts: { minFragments: number; minIntervalMs: number; pendingMaxAgeMs?: number },
    now: number,
  ): boolean {
    const pending = this.pending();
    if (pending.length === 0) return false;
    if (now - this.meta.lastRunAt <= opts.minIntervalMs) return false;
    if (pending.length >= opts.minFragments) return true;
    const maxAge = opts.pendingMaxAgeMs ?? 0;
    if (maxAge <= 0) return false;
    const oldest = pending.reduce((min, p) => (p.ts < min ? p.ts : min), Number.POSITIVE_INFINITY);
    return Number.isFinite(oldest) && now - oldest > maxAge;
  }
}

/** 给 verify 用的纯函数:从 LLM 原始输出解析巩固 JSON。 */
export function parseConsolidationOutput(
  raw: string,
): { type: ConsolidatedType; content: string }[] {
  try {
    const m = raw.match(/\{[\s\S]*\}/);
    if (!m) return [];
    const obj = JSON.parse(m[0]) as { memories?: { type?: string; content?: string }[] };
    if (!Array.isArray(obj.memories)) return [];
    const valid: ConsolidatedType[] = ['stable-fact', 'pattern', 'preference', 'relationship', 'mood'];
    return obj.memories
      .filter((x) => x && typeof x.content === 'string' && x.content.trim())
      .map((x) => ({
        type: valid.includes(x.type as ConsolidatedType) ? (x.type as ConsolidatedType) : 'stable-fact',
        content: x.content!.trim().slice(0, 400),
      }));
  } catch {
    return [];
  }
}
