export interface MemoryRecord {
    /** 适配器的稳定名称，不含用户目录。 */
    source?: string;
    id: string;
    content: string;
    type: string;
    sceneName: string;
    family: string;
    priority: number;
    timestampStr: string;
}
export interface LoggerLike {
    debug?(m: string): void;
    info(m: string): void;
    warn(m: string): void;
    error(m: string): void;
}
export interface MemoryStore {
    /** 是否成功挂载记忆库。false 时 search 恒空,插件按只观察模式运行。 */
    ok: boolean;
    label: string;
    search(query: string, limit: number): MemoryRecord[];
    /**
     * 枚举库里的条目(识海「原始记忆」视图用)。
     *
     * 为什么必须单独一个原语:search 要求一个 query,而「把库里所有点摆出来」没有
     * query 可给。可选:能整库枚举的源才实现它,没有就返回 undefined,调用方按
     * 「该源不支持投影」降级 —— 而不是拿空 query 硬调 search 拿到一堆噪声。
     * 只读,不改任何状态。
     */
    list?(limit?: number): MemoryRecord[];
    close(): void;
}
/**
 * 查询分词(检索侧核心):
 * - 拉丁/数字:按非字母数字切分,过滤停用词;
 * - 中文:CJK 连续段切 2-gram(与 consolidated.ts 的聚类分词同源)。
 *
 * 为什么必须切 2-gram:SQLite FTS5 的 unicode61 分词器把一整串无边空格的中文
 * 当成 **一个** 词元,所以「冰美式咖啡」永远匹配不到「用户喜欢喝冰美式咖啡」。
 * 切 2-gram 后同一句话变成 冰美/美式/式咖/咖啡,检索侧(无论底层索引是整词
 * 还是分词)都能落到子串匹配上;这正是此前中文召回几乎必然 0 命中的根因。
 * 返回顺序 = 查询中出现顺序(调用方可按长度/预算自行取舍)。
 */
export declare function tokenizeQuery(query: string): string[];
/**
 * 单字覆盖通道的查询特征:CJK 单字(去高频虚字)+ 拉丁词。
 *
 * 为什么需要它:2-gram 分词在「查询词与记忆正文没有共同二元组」时彻底失明。
 * 「我家猫最近掉毛厉害」切出 我家/家猫/猫最/最近/近掉/掉毛/毛厉/厉害,
 * 而记忆是「用户养了一只叫煤球的黑色英短猫」—— 二元组一个都不重合,却明明
 * 讲的是同一只猫。退到单字粒度后「猫」立刻接上。单字精度低,故只作补充通道,
 * 权重低于词元通道(见通用源 W_CHAR)。
 */
export declare function queryCharTerms(query: string): string[];
/**
 * 宽松 MATCH 表达式:词元 OR 连接(召回优先)。
 *
 * 为什么 AND 之外还要一路 OR:中文 2-gram 词元一多,AND 几乎必然 0 命中,
 * 整条 FTS 通道就白跑了;OR 虽然精度低,但把它作为一个**排名列表**交给
 * RRF 融合,精度由严格通道和 LIKE 打分兜住,召回却实打实拿到了。
 */
export declare function sanitizeFtsRelaxed(query: string): string;
export declare function sanitizeFts(query: string): string;
export declare const DECAY_HALF_LIFE_DAYS = 30;
export declare const DECAY_FLOOR = 0.5;
/**
 * 记忆时间 → 排序权重系数(1 = 今天,最低 DECAY_FLOOR)。
 * 时间戳无法解析时返回 1(信息缺失不惩罚,与「无时间」同义)。
 */
export declare function decayFactor(timestampStr: string, now: number): number;
/** 不打折的正文长度(字)。 */
export declare const LENGTH_REF = 120;
/** 归一化系数下限:再长的正文也保留 40% 分,避免长文档被一刀切埋掉。 */
export declare const LENGTH_FLOOR = 0.4;
/** 正文长度 → 打分系数(≤1)。 */
export declare function lengthFactor(bodyLen: number): number;
/**
 * 按「优先级 × 时效衰减」重排并截断:检索侧统一出口。
 * 无论底层是 FTS、LIKE 打分还是巩固层条目,进入重建前都过这一道,
 * 保证「昨天的好记忆」不会被「五年前的同等记忆」压住。
 */
export declare function rankMemories(list: MemoryRecord[], limit: number, now: number): MemoryRecord[];
export declare const RRF_K = 60;
/**
 * 把多路排好序的候选融合成一条序列(按 id 去重,保留首次出现的记录内容)。
 * @param lists 每路已按相关度排序的候选
 * @param limit 输出条数上限
 * @param weights 每路权重(缺省 1);精度高的通道给高权重,召回通道给低权重
 */
export declare function fuseRanked(lists: MemoryRecord[][], limit: number, weights?: number[]): MemoryRecord[];
export declare const NGRAM_LATIN_WEIGHT = 1;
export declare const NGRAM_CJK_BIGRAM_WEIGHT = 1;
export declare const NGRAM_CJK_CHAR_WEIGHT = 0.4;
/** 余弦低于此值的候选视为「毫不相干」,不进入语义通道(防止噪声污染 RRF)。
 * 阈值刻意压得极低:实测 0.03 会把同义改写挡在门外(65.0%),降到 0.005 后
 * 才拿到 70.0%。真正做过滤的是权重与精排,不是这道门槛。 */
export declare const SEMANTIC_MIN_SIM = 0.005;
/**
 * 文本 → 字符 n-gram 稀疏向量(维度即特征串,值即权重累加)。
 * 同时保留拉丁词、CJK 2-gram 与 CJK 单字三类特征:前两类保精度,单字保召回。
 */
export declare function buildCharNgramVector(text: string): Map<string, number>;
/** 稀疏向量余弦相似度;任一侧为空时返回 0(不惩罚,只是没有相似性)。 */
export declare function cosineSimilarity(a: Map<string, number>, b: Map<string, number>): number;
/** 精排混合系数:实测 0.8 最优(MRR 0.615),0.3 时语义信号太弱(0.600)。
 * 大于 1 会让余弦盖过名次,长尾里"字多"的记录反而上浮,故收敛在 0.8。 */
export declare const SEMANTIC_RERANK_ALPHA = 0.8;
/**
 * 对已按 RRF 排序的候选做语义精排。
 * 前 POOL 条用「RRF 名次分 + α × 余弦」重排,其余保持原序追加 ——
 * 既不丢候选,又不会让长尾的低相似度记录抢到前排。
 */
export declare function rerankBySemantic(list: MemoryRecord[], query: string, alpha?: number): MemoryRecord[];
/** 通用检索的条目形状:正文与高价值字段都已归一化,展示字段原样。 */
export interface RankItem {
    id: string;
    /** 展示用原文(不归一化)。 */
    content: string;
    /** 归一化正文(检索打分用)。 */
    body: string;
    /** 归一化高价值字段(标题/关键词/章节),命中时加权。 */
    hints: string;
    type: string;
    scene: string;
    family: string;
    ts: string;
    /** 预建的字符 n-gram 特征;缺省时现算(大语料由调用方预建,避免每次检索重解析)。 */
    gram?: Map<string, number>;
    /** 上游算好的稠密向量(可选)。 */
    vec?: Float32Array;
    vecModel?: string;
}
/**
 * 稠密余弦:上游向量是「模型原样输出」,本插件不保证它已归一化
 * (实测有的边车是 L2 归一化的,有的不是),所以两侧都现算模长。
 * 维度不一致直接返回 0 —— 那是两个模型,不是两个向量。
 */
export declare function denseCosine(a: Float32Array, b: Float32Array): number;
/** 归一化正文:检索打分统一用它,避免同一句话因空白/大小写不同被判成两条。 */
export declare const normBody: (s: string) => string;
/**
 * 通用源的检索出口(单一实现):三路候选 + RRF 融合 + 语义精排 + 稠密邻居扩展。
 *
 * 为什么抽出来:palace 与 dsh-memory 两个适配器原先各自抄了一份「命中词数」打分,
 * 于是 v0.1.15 给通用源补的三路融合 + 语义精排它们一点没吃到 —— 16 个源里
 * 只有 14 个享受了检索质量提升,而 README 的通篇叙述看起来像 17 个都有。
 * 现在它们把解析好的条目交给这里打分,和通用源走同一套方法论。
 *
 * @param items 已解析的条目(归一化正文 + 高价值字段 + 展示字段)
 * @param query 用户查询原文
 * @param limit 返回条数
 * @param now 当前时间(毫秒),供时效衰减使用
 */
export declare function rankDocHits(items: ReadonlyArray<RankItem>, query: string, limit: number, now: number): MemoryRecord[];
/**
 * 打开 dsh-prime-memory 的只读记忆库。
 * @param dataDir prime-memory 的数据目录(默认 $DSH_HOME/memory)
 */
export declare function openPrimeMemoryStore(dataDir: string, logger: LoggerLike): MemoryStore;
/** 打开 dsh-memory-palace 的只读记忆源(cwd = DSH 工作目录,用于定位工作区记忆)。 */
export declare function openPalaceStore(cwd: string, logger: LoggerLike): MemoryStore;
/**
 * 打开 @max-null/dsh-memory 的只读记忆源。
 * @param cwd DSH 工作目录(用于定位 project 记忆)
 */
export declare function openDshMemoryStore(cwd: string, logger: LoggerLike): MemoryStore;
/** 记忆来源路由:auto 探测 prime → dsh-memory → palace,或按 source 显式指定。 */
export declare function openMemorySource(source: 'auto' | 'prime' | 'dsh-memory' | 'palace', opts: {
    dataDir: string;
    cwd: string;
    logger: LoggerLike;
}): MemoryStore;
