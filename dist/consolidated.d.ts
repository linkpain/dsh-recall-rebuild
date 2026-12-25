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
export declare const SCHEMA_VERSION = 2;
/** 遗忘判定的两个参数(与 ConsolidateOptions 里同名项一致,这里避免循环依赖)。 */
export interface ForgetOpts {
    confidenceThreshold: number;
    dormantDays: number;
}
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
export declare function calcConfidence(fragmentCount: number, support?: number): number;
/**
 * 证据支撑度:产出陈述与本轮各条碎片的平均相似度(0..1)。
 *
 * 语义是「这次抽象守不守得住原文」,不是「这段文本好不好」。所以取平均值而不是
 * 最大值:一簇 5 条里 1 条高度吻合、4 条对不上,平均下来会露馅,最大值会被
 * 那条吻合的掩盖。
 */
export declare function evidenceSupport(evidence: string[], statement: string): number;
export declare function tokenize(s: string): string[];
/** Jaccard 相似度。 */
export declare function similarity(a: string, b: string): number;
/**
 * 包含度(overlap coefficient):较短一侧的 token 有多大比例被较长一侧覆盖。
 *
 * 为什么改口检测不用 Jaccard:两句话只差一个「值」时(「用户住在杭州」vs
 * 「用户住在成都」),Jaccard 只有 0.43 —— 被差异本身稀释;而包含度是 0.6,
 * 因为两句的主体结构完全一致,差异只在那个槽位上。矛盾覆盖要抓的正是这种
 * 「同一句话换了个值」,不是「话题接近」。
 */
export declare function containment(a: string, b: string): number;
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
export declare function judgeSupersede(oldText: string, freshText: string, threshold: number): SupersedeJudgement;
/**
 * 改口判定分:字符级最长公共子序列 / 较短一方的长度。
 *
 * 为什么不用 Jaccard 或二元组包含度:改口的典型形态是「同一句话换了个值」
 * (用户住在杭州 → 用户住在成都),差异被摊到每一个 2-gram 上,Jaccard 只有 0.25、
 * 包含度只有 0.5;而按字符看,两句话 6 个字里有 4 个字符按序相同 = 0.67。
 * 差异「只占一个槽位」这件事,只有子序列比例能表达。
 */
export declare function supersedeScore(a: string, b: string): number;
/**
 * 找出「新条目取代旧条目」的对:同一用户、同一类型、内容不同,且改口判定分够高。
 *
 * 门槛(默认 0.6)刻意高于聚类阈值(0.25):聚类只要「话题沾边」,
 * 覆盖要求「几乎同一句话」——误判成取代会藏起一条仍然为真的记忆,
 * 代价比漏判高。二元组包含度(≥0.3)只作廉价预筛,挡住绝大多数无关对,
 * 免得对全库每条记忆都跑一遍 O(n·m) 的子序列计算。
 * 同一条旧记忆一轮最多被取代一次(取分最高的新条目)。
 */
export declare function findSupersedePairs(fresh: {
    id: string;
    type: ConsolidatedType;
    content: string;
    userKey: string | null;
}[], existing: ConsolidatedMemory[], threshold: number): [string, string][];
/**
 * 找出「同一件事又被观察了一次」的旧条目(用于强化置信度而不是再造一条重复记忆)。
 *
 * 与改口检测共用子序列分,但门槛更高:改口是「同一句话换个值」(0.6 即可),
 * 强化要求「几乎是同一句话」(默认 0.85),否则「用户住在杭州」会被当成
 * 「用户住在成都」的重复观察,新事实永远进不来。
 * 被取代(superseded)的条目不参与:旧话不能靠重复出现自己翻案。
 */
export declare function findTwin(content: string, type: ConsolidatedType, userKey: string | null, existing: ConsolidatedMemory[], threshold: number): ConsolidatedMemory | undefined;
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
export declare function findDuplicatePairs(memories: ConsolidatedMemory[], now: number, minContainment?: number): [string, string][];
/**
 * 贪心聚类:按相似度阈值把碎片分组。
 * 返回下标分组数组,每个碎片最多进入一个簇。
 */
export declare function clusterize(items: {
    id: string;
    content: string;
}[], threshold: number, maxCluster: number): string[][];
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
export declare function topicPrefix(content: string, n?: number): string;
/** 两条内容是否共享主题前缀(供测试与调用方判断)。 */
export declare function sharedPrefix(a: string, b: string, n?: number): boolean;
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
export declare function mergePrefixClusters(clusters: string[][], items: {
    id: string;
    content: string;
}[], minCount: number, maxCluster: number): string[][];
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
export declare function pickSemanticLinks(observed: {
    id: string;
    content: string;
    userKey: string | null;
}[], candidates: ConsolidatedMemory[], threshold: number, maxPerItem: number): [string, string, number][];
/** 边权半衰期:30 天掉一半,与 dormantDays 同量级(联想也该随记忆一起变淡)。 */
export declare const LINK_HALF_LIFE_DAYS = 30;
/**
 * 边的有效权重:weight × 0.5^(ageDays / 30)。
 * 没有 at 的老边视为「刚刚强化过」—— 升级不该凭空抹掉用户已有的联想。
 */
export declare function effectiveWeight(edge: LinkEdge, now: number): number;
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
export declare const TOUCH_CONFIDENCE_GAIN = 0.02;
/**
 * 每次「重复观察」给置信度的增量。
 * 高于召回命中的 TOUCH_CONFIDENCE_GAIN(0.05):用户又亲口说了一遍同一件事,
 * 比「检索系统又匹配到它」是更强的证据;但仍需多次才能从脆弱(0.35)爬到 0.95 封顶。
 */
export declare const REINFORCE_CONFIDENCE_GAIN = 0.1;
/** 顶格线:touch 的上限就是它,达到即视为「这个信号对这条已经没有分辨力」。 */
export declare const SATURATION_CEILING = 0.95;
/**
 * 顶格比例的上限。超过就说明置信度又一次退化成常数了。
 *
 * 为什么是 0.3 而不是更高:0.02 的单次增益下,一条从 0.35 起步的记忆要连续命中 30 次
 * 才摸到 0.95 —— 正常使用里能顶格的只该是少数被反复验证的条目。如果三成以上都顶格,
 * 多半是增益又调大了、或者加固路径在无差别 touch,两者都会让遗忘机制整体失效。
 */
export declare const SATURATION_MAX_RATIO = 0.3;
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
export declare function confidenceStats(memories: {
    confidence: number;
}[], ceiling?: number): ConfidenceStats;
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
export declare function dormancyWindowDays(m: Pick<ConsolidatedMemory, 'confidence'>, opts: ForgetOpts): number;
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
export declare function forgetSleepBudget(activeCount: number): number;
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
export declare function isDormant(m: ConsolidatedMemory, now: number, opts: {
    confidenceThreshold: number;
    dormantDays: number;
}): boolean;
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
export declare function decideInjection(m: ConsolidatedMemory, evidence: string[], opts: {
    reviveSimilarity: number;
    maxInject: number;
    activeMinSimilarity?: number;
}, revivedSoFar: number): InjectionDecision;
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
export declare function keepScore(m: ConsolidatedMemory, now: number): number;
/** 按 keepScore 淘汰到 maxNodes 条,返回的数组仍按 createdAt 升序(渲染器契约)。 */
export declare function evictByScore(memories: ConsolidatedMemory[], maxNodes: number, now?: number): ConsolidatedMemory[];
/** 按快照读取的巩固层存储(内存态 + 原子落盘)。 */
export declare class ConsolidatedStore {
    private readonly dir;
    private readonly logger;
    private memories;
    private links;
    private meta;
    private readonly files;
    constructor(dir: string, logger: LoggerLike);
    ensureDir(): void;
    private readJson;
    private writeJson;
    /** 上一次加载时执行的数据迁移结果(没迁移过就为 undefined)。 */
    lastMigration?: {
        from: number;
        to: number;
        changed: number;
        backup: string;
    };
    /** 从磁盘加载(容错:文件缺失/损坏 → 空)。加载后会做一次数据版本迁移。 */
    load(opts?: Partial<ForgetOpts>): void;
    /**
     * 无视版本号强制重算一遍(给用户一个手动兜底:例如怀疑旧版本又写坏了数据)。
     * 与自动迁移共用同一套口径与备份逻辑。
     */
    forceNormalize(opts?: Partial<ForgetOpts>, now?: number): void;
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
    private normalizeOnLoad;
    saveAll(): boolean;
    list(): ConsolidatedMemory[];
    get(id: string): ConsolidatedMemory | undefined;
    /** 新增或合并条目(同 id 更新)。 */
    upsert(m: ConsolidatedMemory): void;
    /** 批量新增/合并:一次落盘(一轮巩固产出多条时避免逐条全量重写)。 */
    upsertMany(items: ConsolidatedMemory[]): void;
    /** 命中一次:计数 +1、更新 lastRecalledAt;同时按遗忘规则降权。 */
    touch(id: string, now: number, opts: {
        confidenceThreshold: number;
        dormantDays: number;
    }): void;
    /**
     * 批量命中:同一轮召回里命中的所有条目**只落盘一次**。
     *
     * 原先 mergeConsolidated 对每条 active 条目单独 touch,而 touch 每次都把整份
     * memories.json 重写一遍 —— 一轮召回 N 条记忆就写 N 次全量 JSON(写放大),
     * 在记忆库大的机器上是明显的 IO 抖动。批量写把 N 次降到 1 次,语义完全不变。
     */
    touchMany(ids: string[], now: number, opts: {
        confidenceThreshold: number;
        dormantDays: number;
    }): number;
    /**
     * 用户手动修正一条记忆:替换内容、把置信度抬到「用户亲口确认」档、状态回 active。
     *
     * 为什么单独一个方法:命中(touch)是「间接证据」——这条记忆又被检索到了,
     * 所以只给 TOUCH_CONFIDENCE_GAIN 的小幅上调;而 edit 是「直接证据」——
     * 用户看着这条记忆说「它应该这么记」。直接证据不该再因为「很久没被提起」
     * 被判休眠,否则用户越是想救回一条记错的记忆,它越可能在下一次扫描里睡着。
     */
    revise(id: string, content: string, opts: {
        confidenceThreshold: number;
        dormantDays: number;
    }): ConsolidatedMemory | undefined;
    /**
     * 强化:同一件事又被观察到 n 次 → 置信度按次上调,条目回到 active。
     *
     * 这是「置信度动态化」的入口:confidence 不再只在创建时算一次、之后只靠召回
     * 命中微调;真实世界里的重复观察(用户又提了一次同一件事)本身就是证据。
     * 每次强化给 REINFORCE_CONFIDENCE_GAIN(0.1),高于召回命中的 0.05 ——
     * 又听用户说了一遍,比「检索系统又匹配到它」强得多。
     */
    reinforceMany(ids: string[], now: number, opts: {
        confidenceThreshold: number;
        dormantDays: number;
    }): number;
    /**
     * 新记忆取代旧记忆(用户改口/搬家/换工作):旧条目标记 superseded 并指向新条目。
     *
     * 为什么不直接删掉旧条目:记忆的价值不只在「当前为真」,还在「曾经这么记过」——
     * 用户后来说「我记错了」时,那条被取代的记忆就是证据。删了就不可翻案。
     * 联想边迁到新条目:被取代的是内容,不是它在联想图里的位置。
     */
    supersedeMany(pairs: [string, string][], now: number): number;
    /** 用户主动删除:物理移除条目及全部联想边(与被动遗忘不同,这是显式操作)。 */
    remove(id: string): boolean;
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
    evictToLimit(maxEntries: number, now?: number): string[];
    /** 联想扩散:给一对条目加关联边(weight 累加)。 */
    addLink(a: string, b: string, label: string): void;
    /** 批量加边:只落盘一次(同轮巩固的 n 条产出会形成 n²/2 对边)。 */
    addLinks(pairs: [string, string][], label: string, now?: number): void;
    /**
     * 批量加**带权**边(语义近似连边用,6.1/6.2)。
     *
     * 与 addLinks 的区别:那里的 +1 表示「又共现了一次」,强度只有次数一个维度;
     * 这里按相似度累加(0–1),于是「几乎一样的两条」连一次就比「勉强沾边的一对」
     * 连三次更紧 —— 生产数据里边权恒为 1 正是因为它只有共现这一个来源。
     * 权重仍会被 effectiveWeight 的半衰期衰减,不会因为一次高相似就永久压倒一切。
     */
    addWeightedLinks(pairs: [string, string, number][], label: string, now?: number): void;
    /**
     * 取某条目的强关联(有效权重 ≥ minWeight),按有效权重降序。
     *
     * 「有效权重」= 累计权重 × 半衰期衰减。为什么要衰减:同轮巩固会给簇内
     * 所有条目两两连边,一次「同一批碎片」就能造出一堆 weight 很高的边;
     * 若权重只增不减,半年前一次偶然的共同出现会和昨天的反复共现一样强,
     * 联想扩散就会被陈旧边占满。
     */
    strongLinks(id: string, minWeight: number, max: number, now?: number): {
        id: string;
        weight: number;
        effective: number;
    }[];
    /**
     * 联想图快照(只读,给「记忆识海」可视化用)。
     *
     * 返回**深拷贝的边值**:调用方(web 层)会把 weight 拿去衰减/归一化,
     * 直接给内部对象就等于把存储层交给渲染代码改,迟早出错。
     * 不返回 Map/私有字段,是因为渲染层只需要「谁连着谁、多强」。
     */
    linkGraph(): LinkGraph;
    /**
     * 两跳联想扩散:从命中条目出发,一跳邻居 + 二跳邻居(按有效权重衰减)。
     *
     * 一跳是「同轮一起被巩固过」(强共现);二跳是「我联想到的人,又联想到的事」,
     * 只在两跳都很强时才带出来 —— 二跳分 = w1 × w2 / 阈值²,低于 minScore 的丢弃。
     * 这样「A 常和 B 一起出现、B 常和 C 一起出现」能带出 C,但弱链拼不出假联想。
     */
    diffuse(id: string, opts: {
        hop1Min: number;
        hop2Min: number;
        minScore: number;
        maxHop1: number;
        maxHop2: number;
    }, now?: number): {
        id: string;
        hop: 1 | 2;
        score: number;
    }[];
    /** 读 pending 碎片(容错)。 */
    pending(): {
        id: string;
        content: string;
        userKey: string | null;
        evidenceAt?: number;
        ts: number;
    }[];
    /** 追加 pending 碎片(去重,限量防膨胀)。 */
    addPending(items: {
        id: string;
        content: string;
        userKey: string | null;
        evidenceAt?: number;
    }[], max: number): void;
    /** 仅确认本次成功的快照，保留模型运行期间同 ID 的改写和其他用户的碎片。 */
    acknowledgePending(done: ReturnType<ConsolidatedStore['pending']>): boolean;
    /**
     * 清空 pending(巩固完成/放弃)。
     * @param doneIds 若给出,只移除这些 id(本轮实际处理过的碎片),其余保留待下次;
     *                省略则整份清空。
     */
    clearPending(doneIds?: string[]): void;
    /** 更新 meta(lastRunAt/runCount)。 */
    markRun(now: number): void;
    metaInfo(): ConsolidateMeta;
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
    shouldRun(opts: {
        minFragments: number;
        minIntervalMs: number;
        pendingMaxAgeMs?: number;
    }, now: number): boolean;
}
/** 给 verify 用的纯函数:从 LLM 原始输出解析巩固 JSON。 */
export declare function parseConsolidationOutput(raw: string): {
    type: ConsolidatedType;
    content: string;
}[];
