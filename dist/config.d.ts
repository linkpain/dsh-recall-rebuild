/**
 * 插件配置:Schemastery schema + 类型。
 *
 * 默认数据目录:复用 dsh-prime-memory 的 $DSH_HOME/memory(用官方 dshHomePath 解析,
 * DSH_HOME 缺省 ~/.dsh)。键名/默认值/取值范围是部署面契约
 * (cordis.patch.yml 按"整行替换,不深合并"覆盖),不可更名。
 */
import Schema from '@deepseek-ai/schemastery';
/** 重建式回忆引擎选项。 */
export interface RebuildOptions {
    /**
     * 重建总开关。false = 跳过 LLM 重建,**只关重建**,检索/巩固/原文注入照旧:
     * 直接把检索到的碎片原文拼成注入消息(与重建注入同一条链路、同一位置)。
     * 关掉它不会让插件静默 —— 只是把「生成式回忆」降级为「原文回忆」。
     */
    enabled: boolean;
    /** 每轮检索的记忆条数。 */
    maxResults: number;
    /** 单条记忆进重建 prompt 的字符上限。 */
    maxMemoryChars: number;
    /** 全部记忆进重建 prompt 的总字符上限。 */
    maxTotalChars: number;
    /** 重建片段输出字符上限。 */
    maxOutputChars: number;
    /** 重建调用温度。 */
    temperature: number;
    /** 重建调用输出 token 上限。 */
    maxTokens: number;
    /**
     * 重建总超时(ms)。
     *
     * 实测(72 轮真实日志)阻塞式重建 p50 6.4s、p10 4.9s —— 默认值必须覆盖这个量级,
     * 否则「本来能成功」的重建会被自己掐断(旧的 2800 让 41/41 次重建全部超时)。
     * 超时后当轮跳过注入,但仍会把重建留给下一轮预取,绝不阻塞对话。
     */
    timeoutMs: number;
    /**
     * 首字预算(ms):从发起请求到第一个字到达的最大等待。**总超时的子闸,不是第二段预算。**
     *
     * 依据:线上 25 轮带计时的日志里,失败的两次(4194ms 只出 97 字、4186ms 只出 86 字)
     * 按实测 130~170 字/秒,写完 97 字只要 0.6 秒 —— 那 3.6 秒全花在首字之前;
     * 而完整成功的两次是 4323/5005ms 产出 558~725 字。一个总闸门对这两种情况一视同仁,
     * 于是「模型排队、首字迟迟不来」的轮次也要等满 timeoutMs 才被告知「本轮没有记忆」。
     * 加这道子闸之后,最坏等待从 timeoutMs 砍到 ttfbTimeoutMs;首字到了只是撤闸,
     * 生成仍受 timeoutMs 这个总上限约束,最坏总时长一分钟都不多。
     * 0 = 用内置默认(4000);上限不会超过 timeoutMs。日志 timedOutPhase 会写明清在哪段。
     */
    ttfbTimeoutMs: number;
    /**
     * 后台预取，仅在问题和依据完全匹配时复用。关闭则当轮等待模型。
     */
    prefetch: boolean;
    /**
     * 预取未命中时怎么办。
     * 'raw'  = 0 等待,直接用本轮检索到的原文碎片注入,同时后台为下一轮预取(默认);
     * 'wait' = 当轮阻塞重建,最多等 prefetchFallbackTimeoutMs;
     * 'skip' = 不注入,只排后台预取。
     */
    prefetchFallbackMode: 'raw' | 'wait' | 'skip';
    /**
     * 阻塞补做时最多等多久(ms),独立于 timeoutMs。
     *
     * 为什么需要单独一个上限:timeoutMs 是「一次重建最多花多久」,默认 8000 是为了让
     * 本来能成功的重建别被自己掐断;但那 8 秒是用户真实在等的时长。实测注入轮 p50
     * 5.2 秒 —— 每一轮都这样,主观上就是「这个助手反应很慢」。
     *
     * 折中:阻塞补做最多等这么久,超时后走两段降级(超时抢救的半截正文 → 原文碎片),
     * 这一轮依然有记忆,只是不如慢慢重建的完整。要恢复旧的「等满 timeoutMs」,
     * 把它设成 >= timeoutMs 即可;设 0 表示不额外限制。
     */
    prefetchFallbackTimeoutMs: number;
}
/** 注入策略与预算。 */
export interface InjectOptions {
    /**
     * 注入位置固定为「消息批次末尾」—— 提示词缓存按逐字节前缀命中,插头部或改写历史中部
     * 都会在注入点切断前缀,让整段历史缓存每轮全废。两种策略的差别只在末尾:
     * - replace = 本 step 批次里已有本插件自己的注入(同 step 重试)时原位替换,避免重复;
     * - append  = 无条件追加一条新的重建消息。
     * 其它插件的原文召回在任何策略下都不再被改写(改写历史中部是缓存杀手)。
     */
    strategy: 'replace' | 'append';
    /** 注入正文单条字符上限。 */
    maxChars: number;
    /** 注入时附记忆来源 id 标注。 */
    includeSources: boolean;
}
/** 召回查询构建选项。 */
export interface QueryOptions {
    /** 召回查询取会话末尾消息条数。 */
    tailMessages: number;
    /** 召回查询字符上限。 */
    maxChars: number;
}
/** IM 用户级命名空间隔离选项。 */
export interface UserIsolationOptions {
    /**
     * 隔离模式:
     * - 'off':不过滤(所有用户共享全部记忆,旧行为);
     * - 'auto':剔除「明确属于其他用户」的记忆,无主记忆默认可见(命中后归位);
     * - 'strict':只注入「已归属当前用户」的记忆,新用户需先建立归属索引。
     * 桌面直接对话(识别不到 IM 用户)时任何模式都不过滤。
     */
    isolation: 'off' | 'auto' | 'strict';
    /** 归属索引目录;空 = <DSH_HOME>/recall-rebuild/namespaces(缺省 ~/.dsh/...)。 */
    isolationDir: string;
    /** 覆盖内置 <dsh_im_source> 解析正则(不同桥接插件字段不同时可自定义);空 = 内置。 */
    sourceTagPattern: string;
}
/** 重建质量可观测选项。 */
export interface ObservabilityOptions {
    /** 设置页仅在内存中保留最近一次桌面回忆的正文。 */
    previewText: boolean;
    /** 每轮重建审计日志开关(JSON Lines,按天滚动)。 */
    logEnabled: boolean;
    /** 日志目录;空 = <DSH_HOME>/recall-rebuild/logs。 */
    logDir: string;
    /** 日志是否记录原始检索碎片(与重建片段同屏对比);false 只记重建结果。 */
    includeFragments: boolean;
    /** 是否写统计文件 stats.json(30s 节流)。 */
    statsEnabled: boolean;
    /** 日志保留天数:更早的按天日志文件在写日志时顺手删除;0 = 永不删除。 */
    retainDays: number;
}
/** 记忆识海(可视化)选项。 */
export interface SeaOptions {
    /** 识海总开关;false = 不挂载 /recall-rebuild/sea/ 路由(纯对话部署本就不挂)。 */
    enabled: boolean;
    /** 单次投影最多画多少个节点;超出时丢最老的(识海要看得见最近在想什么)。 */
    maxNodes: number;
    /**
     * 默认数据源。consolidated = 巩固层产物(聚类后的稳定记忆,默认);
     * raw = 记忆库原始条目(不过巩固层,库里有什么就画什么)。
     * 面板上仍可随时切换,这里只决定首次打开看哪一路。
     */
    source: 'consolidated' | 'raw';
    /** 原始层的连边阈值(字符 n-gram 余弦);调低线更密,调高更疏。 */
    rawLinkThreshold: number;
    /**
     * 首次打开用哪种视图。2d = 平面星云(默认,和旧版完全一致);
     * 3d = 可 360° 拖拽的立体点云;nebula = 有旋臂的星系(第三态)。
     * 面板上仍可随时切换,并记住用户自己的选择。
     */
    view: '2d' | '3d' | 'nebula';
    /** 3D 厚度比(厚 / 宽):0.42 扁平 / 0.60 默认 / 0.85 饱满。 */
    depth: number;
    /** 3D 闲置自转;默认关闭(静置画面更适合长时间挂在后台)。 */
    autoRotate: boolean;
    /** 3D 透视强度:soft = 温和(dist 5.0),strong = 强烈(dist 1.8,鱼眼感)。 */
    perspective: 'soft' | 'strong';
    /** 3D 纵向裂(左右半球之间的缝隙);关掉是完整椭球。 */
    fissure: boolean;
}
/** 巩固层交互命令选项(/recall-rebuild list | now | edit | forget)。 */
export interface CommandsOptions {
    /** 命令总开关;false = 不注册任何命令。 */
    enabled: boolean;
    /** 注册的命令名(不含前导 /);与其它插件冲突时改名。 */
    name: string;
}
/** 睡眠巩固(长期记忆子系统)选项。 */
export interface ConsolidateOptions {
    /** 巩固总开关。 */
    enabled: boolean;
    /** 巩固层目录;空 = <DSH_HOME>/recall-rebuild/consolidated。 */
    dir: string;
    /** 待巩固碎片累积达到多少条才触发一次巩固。 */
    minFragments: number;
    /** 距上次巩固的最短间隔(ms);防止巩固过于频繁。 */
    minIntervalMs: number;
    /** 定时检查间隔(ms)。 */
    checkIntervalMs: number;
    /** 单次巩固最多处理的碎片条数。 */
    maxFragmentsPerRun: number;
    /** 聚类相似度阈值(0-1);同主题碎片 ≥ 阈值归为一簇。 */
    clusterThreshold: number;
    /** 单簇最多碎片条数。 */
    maxCluster: number;
    /**
     * 同前缀簇的合并门槛:同一主题前缀(首 4 字)下有多少个簇时才合并。
     * 2 表示「只要有两个簇同前缀就并」;设 0 关闭同前缀合并。
     */
    mergePrefixMin: number;
    /**
     * 语义近似补边阈值(Jaccard):巩固产出与**已有**条目相似度 ≥ 该值时补一条带权联想边。
     * 0 关闭跨轮补边。取 0.2 与 clusterThreshold(0.25)接近 —— 补边是「同一话题」,
     * 门槛略松于聚类是对的:多连一条边只是多一个扩散入口,不新建条目。
     */
    semanticLinkThreshold: number;
    /** 每条新条目最多补几条跨轮边(防止热点条目被连成星形,扩散时淹没一切)。 */
    semanticLinkMax: number;
    /** 单条巩固输出字符上限。 */
    maxOutputChars: number;
    /** 巩固调用温度(巩固要稳,默认低于重建)。 */
    temperature: number;
    /** 巩固调用输出 token 上限。 */
    maxTokens: number;
    /** 单簇巩固超时(ms);离线任务可放宽。 */
    timeoutMs: number;
    /** 遗忘阈值:置信度低于它且长期未命中 → dormant(召回降权)。 */
    confidenceThreshold: number;
    /** 多少天未命中(且低置信)进入 dormant。 */
    dormantDays: number;
    /**
     * 休眠条目的复活阈值:当前召回碎片与它的相似度 ≥ 该值 → 视为「又被提起」,唤醒。
     * 0.15 比 clusterThreshold(0.25)松 —— 复活只需要「话题沾边」,
     * 而巩固聚类要求「同一件事」,两者标准本就不该一样。
     */
    reviveSimilarity: number;
    /**
     * 活跃条目的注入门槛:与本轮召回碎片的相似度 ≥ 该值才进重建候选。
     *
     * 为什么必须加这一关:active 原先**无条件**注入,而巩固层有 300+ 条、每轮全量参与,
     * 再加上 priority 10 的排序权重,真实检索结果被整体挤出 —— 实测 79 轮日志里
     * c_* 巩固条目出现 524 次 vs 底层碎片 146 次(3.6:1),注入的「回忆」由一批恒定的
     * 通用条目主导,和当前话题无关。这与「重建式回忆」的承诺直接冲突。
     *
     * 0.2 用真实数据标定(339 条 active × 每轮真实碎片算 Jaccard):平均每轮 7.3 条过线、
     * p90 15 条,与 maxResults*2 的槽位量级匹配;0.1 会放进 37.8 条(等于不筛),0.15 偏松。
     * 取 0 即可退回旧行为(全量注入)。
     */
    activeMinSimilarity: number;
    /**
     * 巩固层条目上限(存储层容量)。超出时按 keepScore 淘汰最低分条目及其联想边。
     *
     * 为什么必须放在存储层:原先 evictByScore 只在识海**投影**时调用,磁盘上的
     * memories.json 没有任何上限 —— 实测 99 条/天、且截断是「丢最老的」。
     * 淘汰按 keepScore(置信度×使用强度×新鲜度)而不是时间,才不会先扔掉最有价值的
     * 长期偏好。0 关闭。
     */
    maxEntries: number;
    /**
     * 改口覆盖阈值(字符子序列比例,非 Jaccard):新条目与旧条目「几乎同一句话、
     * 只差一个值」时把旧的标记为 superseded。0.6 刻意高于 clusterThreshold ——
     * 误判覆盖会藏起一条仍然为真的记忆,代价比漏判高。
     */
    supersedeThreshold: number;
    /**
     * 重复观察强化阈值(字符子序列比例)。新观察与已有条目「几乎是同一句话」时,
     * 不新建条目,而是把那条已有记忆的置信度上调。0.85 刻意高于 supersedeThreshold ——
     * 改口只差一个值就算同一件事,强化则要求几乎一字不差,否则「用户住在成都」
     * 会被当成「用户住在杭州」的重复观察,新事实永远进不来。
     */
    reinforceThreshold: number;
}
export interface RecallRebuildConfig {
    /** 总开关。 */
    enabled: boolean;
    /** prime-memory 数据目录;空 = $DSH_HOME/memory(默认)。 */
    dataDir: string;
    /**
     * 记忆来源(插件市场适配层,见 src/sources/registry.ts):
     * - 'auto'(默认):探测本机所有已知记忆插件,命中的源**全部打开**并做 RRF 融合(按正文去重),装了多个也不会互相遮蔽;
     * - 显式指定则只读那一个,读不到会在日志里说清楚原因。
     *
     * 已适配的源 id:
     * - 'prime'           dsh-prime-memory        SQLite $dataDir/memory.db
     * - 'loci'            dsh-loci                SQLite $DSH_HOME/memory/loci/memory.db
     * - 'living'          dsh-living-memory       SQLite $DSH_HOME/dsh-living-memory/memory.sqlite3
     * - 'ltm'             @tr1v3r/dsh-ltm         SQLite memory/ltm.db
     * - 'nebula'          dsh-memory-nebula       SQLite .dsh-meow/memory.db
     * - 'dsh-memory-sqlite' dsh-memory            SQLite memory/memory.db
     * - 'lingshu'         @furongjun1999/dsh-memory  Markdown $DSH_HOME/.dsh-memory/data/mdcg
     * - 'mnemon'          dsh-mnemon              Markdown ~/.mnemon/runtime + documents
     * - 'palace'          dsh-memory-palace       Markdown ~/.deepseek-harness/MEMORY.md
     * - 'jipika'          @jipika/dsh-memory      Markdown $DSH_HOME/memory/topics
     * - 'hub'             dsh-memory-hub          Markdown $DSH_HOME/memory-hub
     * - 'longterm'        dsh-longterm-memory     Markdown Obsidian vault
     * - 'dsh-memory'      @max-null/dsh-memory    JSON $DSH_HOME/storages/memory.json
     * - 'memory-engine'   dsh-memory-engine       JSON $DSH_HOME/memory-engine/memories.json
     * - 'tiers'           dsh-memory-tiers        JSON $DSH_HOME/storages/memory/L1..DL3.json
     * - 'memory-vector'   @restregular/dsh-memory JSONL <storeDir>/{global,projects/*}.jsonl(默认 .dsh-memory)
     * - 'gate'            dsh-memory-gate         SQLite $DSH_HOME/memory/cbdc.sqlite(表 claims)
     * - 'auto-memory'     dsh-auto-memory         Markdown <DSH_HOME>/memory 与工作区 memory/ 下带作用域的条目
     */
    source: string;
    /**
     * 通用记忆源(prime 之外的全部适配器)的重读间隔(ms)。
     *
     * prime 是每次检索实时查库,新记忆立刻可见;其余源把条目读进内存换检索速度,
     * 读一次就定住意味着插件启动后新写入的记忆要重启才召回得到。给个间隔就让它们
     * 在检索路径上按需重读。0 = 关闭(回到「只读一次」的旧行为)。
     */
    sourceRefreshMs: number;
    rebuild: RebuildOptions;
    inject: InjectOptions;
    query: QueryOptions;
    user: UserIsolationOptions;
    observability: ObservabilityOptions;
    consolidate: ConsolidateOptions;
    commands: CommandsOptions;
    sea: SeaOptions;
}
export declare const recallRebuildSchema: Schema<Schemastery.ObjectS<NoInfer<{
    enabled: Schema<boolean, boolean, "defined">;
    dataDir: Schema<string, string, "defined">;
    source: Schema<string, string, "defined">;
    sourceRefreshMs: Schema<number, number, "defined">;
    rebuild: Schema<Schemastery.ObjectS<NoInfer<{
        enabled: Schema<boolean, boolean, "defined">;
        maxResults: Schema<number, number, "defined">;
        maxMemoryChars: Schema<number, number, "defined">;
        maxTotalChars: Schema<number, number, "defined">;
        maxOutputChars: Schema<number, number, "defined">;
        temperature: Schema<number, number, "defined">;
        maxTokens: Schema<number, number, "defined">;
        timeoutMs: Schema<number, number, "defined">;
        ttfbTimeoutMs: Schema<number, number, "defined">;
        prefetch: Schema<boolean, boolean, "defined">;
        prefetchFallbackMode: Schema<"raw" | "wait" | "skip", "raw" | "wait" | "skip", "defined">;
        prefetchFallbackTimeoutMs: Schema<number, number, "defined">;
    }>>, Schemastery.ObjectT<NoInfer<{
        enabled: Schema<boolean, boolean, "defined">;
        maxResults: Schema<number, number, "defined">;
        maxMemoryChars: Schema<number, number, "defined">;
        maxTotalChars: Schema<number, number, "defined">;
        maxOutputChars: Schema<number, number, "defined">;
        temperature: Schema<number, number, "defined">;
        maxTokens: Schema<number, number, "defined">;
        timeoutMs: Schema<number, number, "defined">;
        ttfbTimeoutMs: Schema<number, number, "defined">;
        prefetch: Schema<boolean, boolean, "defined">;
        prefetchFallbackMode: Schema<"raw" | "wait" | "skip", "raw" | "wait" | "skip", "defined">;
        prefetchFallbackTimeoutMs: Schema<number, number, "defined">;
    }>>, "defined">;
    inject: Schema<Schemastery.ObjectS<NoInfer<{
        strategy: Schema<"replace" | "append", "replace" | "append", "defined">;
        maxChars: Schema<number, number, "defined">;
        includeSources: Schema<boolean, boolean, "defined">;
    }>>, Schemastery.ObjectT<NoInfer<{
        strategy: Schema<"replace" | "append", "replace" | "append", "defined">;
        maxChars: Schema<number, number, "defined">;
        includeSources: Schema<boolean, boolean, "defined">;
    }>>, "defined">;
    query: Schema<Schemastery.ObjectS<NoInfer<{
        tailMessages: Schema<number, number, "defined">;
        maxChars: Schema<number, number, "defined">;
    }>>, Schemastery.ObjectT<NoInfer<{
        tailMessages: Schema<number, number, "defined">;
        maxChars: Schema<number, number, "defined">;
    }>>, "defined">;
    user: Schema<Schemastery.ObjectS<NoInfer<{
        isolation: Schema<"off" | "auto" | "strict", "off" | "auto" | "strict", "defined">;
        isolationDir: Schema<string, string, "defined">;
        sourceTagPattern: Schema<string, string, "defined">;
    }>>, Schemastery.ObjectT<NoInfer<{
        isolation: Schema<"off" | "auto" | "strict", "off" | "auto" | "strict", "defined">;
        isolationDir: Schema<string, string, "defined">;
        sourceTagPattern: Schema<string, string, "defined">;
    }>>, "defined">;
    observability: Schema<Schemastery.ObjectS<NoInfer<{
        previewText: Schema<boolean, boolean, "defined">;
        logEnabled: Schema<boolean, boolean, "defined">;
        logDir: Schema<string, string, "defined">;
        includeFragments: Schema<boolean, boolean, "defined">;
        statsEnabled: Schema<boolean, boolean, "defined">;
        retainDays: Schema<number, number, "defined">;
    }>>, Schemastery.ObjectT<NoInfer<{
        previewText: Schema<boolean, boolean, "defined">;
        logEnabled: Schema<boolean, boolean, "defined">;
        logDir: Schema<string, string, "defined">;
        includeFragments: Schema<boolean, boolean, "defined">;
        statsEnabled: Schema<boolean, boolean, "defined">;
        retainDays: Schema<number, number, "defined">;
    }>>, "defined">;
    consolidate: Schema<Schemastery.ObjectS<NoInfer<{
        enabled: Schema<boolean, boolean, "defined">;
        dir: Schema<string, string, "defined">;
        minFragments: Schema<number, number, "defined">;
        pendingMaxAgeMs: Schema<number, number, "defined">;
        minIntervalMs: Schema<number, number, "defined">;
        checkIntervalMs: Schema<number, number, "defined">;
        maxFragmentsPerRun: Schema<number, number, "defined">;
        clusterThreshold: Schema<number, number, "defined">;
        maxCluster: Schema<number, number, "defined">;
        mergePrefixMin: Schema<number, number, "defined">;
        semanticLinkThreshold: Schema<number, number, "defined">;
        semanticLinkMax: Schema<number, number, "defined">;
        maxOutputChars: Schema<number, number, "defined">;
        temperature: Schema<number, number, "defined">;
        maxTokens: Schema<number, number, "defined">;
        timeoutMs: Schema<number, number, "defined">;
        confidenceThreshold: Schema<number, number, "defined">;
        dormantDays: Schema<number, number, "defined">;
        reviveSimilarity: Schema<number, number, "defined">;
        activeMinSimilarity: Schema<number, number, "defined">;
        maxEntries: Schema<number, number, "defined">;
        supersedeThreshold: Schema<number, number, "defined">;
        reinforceThreshold: Schema<number, number, "defined">;
    }>>, Schemastery.ObjectT<NoInfer<{
        enabled: Schema<boolean, boolean, "defined">;
        dir: Schema<string, string, "defined">;
        minFragments: Schema<number, number, "defined">;
        pendingMaxAgeMs: Schema<number, number, "defined">;
        minIntervalMs: Schema<number, number, "defined">;
        checkIntervalMs: Schema<number, number, "defined">;
        maxFragmentsPerRun: Schema<number, number, "defined">;
        clusterThreshold: Schema<number, number, "defined">;
        maxCluster: Schema<number, number, "defined">;
        mergePrefixMin: Schema<number, number, "defined">;
        semanticLinkThreshold: Schema<number, number, "defined">;
        semanticLinkMax: Schema<number, number, "defined">;
        maxOutputChars: Schema<number, number, "defined">;
        temperature: Schema<number, number, "defined">;
        maxTokens: Schema<number, number, "defined">;
        timeoutMs: Schema<number, number, "defined">;
        confidenceThreshold: Schema<number, number, "defined">;
        dormantDays: Schema<number, number, "defined">;
        reviveSimilarity: Schema<number, number, "defined">;
        activeMinSimilarity: Schema<number, number, "defined">;
        maxEntries: Schema<number, number, "defined">;
        supersedeThreshold: Schema<number, number, "defined">;
        reinforceThreshold: Schema<number, number, "defined">;
    }>>, "defined">;
    commands: Schema<Schemastery.ObjectS<NoInfer<{
        enabled: Schema<boolean, boolean, "defined">;
        name: Schema<string, string, "defined">;
    }>>, Schemastery.ObjectT<NoInfer<{
        enabled: Schema<boolean, boolean, "defined">;
        name: Schema<string, string, "defined">;
    }>>, "defined">;
    sea: Schema<Schemastery.ObjectS<NoInfer<{
        enabled: Schema<boolean, boolean, "defined">;
        maxNodes: Schema<number, number, "defined">;
        source: Schema<"raw" | "consolidated", "raw" | "consolidated", "defined">;
        rawLinkThreshold: Schema<number, number, "defined">;
        view: Schema<"2d" | "3d" | "nebula", "2d" | "3d" | "nebula", "defined">;
        depth: Schema<number, number, "defined">;
        autoRotate: Schema<boolean, boolean, "defined">;
        perspective: Schema<"soft" | "strong", "soft" | "strong", "defined">;
        fissure: Schema<boolean, boolean, "defined">;
    }>>, Schemastery.ObjectT<NoInfer<{
        enabled: Schema<boolean, boolean, "defined">;
        maxNodes: Schema<number, number, "defined">;
        source: Schema<"raw" | "consolidated", "raw" | "consolidated", "defined">;
        rawLinkThreshold: Schema<number, number, "defined">;
        view: Schema<"2d" | "3d" | "nebula", "2d" | "3d" | "nebula", "defined">;
        depth: Schema<number, number, "defined">;
        autoRotate: Schema<boolean, boolean, "defined">;
        perspective: Schema<"soft" | "strong", "soft" | "strong", "defined">;
        fissure: Schema<boolean, boolean, "defined">;
    }>>, "defined">;
}>>, Schemastery.ObjectT<NoInfer<{
    enabled: Schema<boolean, boolean, "defined">;
    dataDir: Schema<string, string, "defined">;
    source: Schema<string, string, "defined">;
    sourceRefreshMs: Schema<number, number, "defined">;
    rebuild: Schema<Schemastery.ObjectS<NoInfer<{
        enabled: Schema<boolean, boolean, "defined">;
        maxResults: Schema<number, number, "defined">;
        maxMemoryChars: Schema<number, number, "defined">;
        maxTotalChars: Schema<number, number, "defined">;
        maxOutputChars: Schema<number, number, "defined">;
        temperature: Schema<number, number, "defined">;
        maxTokens: Schema<number, number, "defined">;
        timeoutMs: Schema<number, number, "defined">;
        ttfbTimeoutMs: Schema<number, number, "defined">;
        prefetch: Schema<boolean, boolean, "defined">;
        prefetchFallbackMode: Schema<"raw" | "wait" | "skip", "raw" | "wait" | "skip", "defined">;
        prefetchFallbackTimeoutMs: Schema<number, number, "defined">;
    }>>, Schemastery.ObjectT<NoInfer<{
        enabled: Schema<boolean, boolean, "defined">;
        maxResults: Schema<number, number, "defined">;
        maxMemoryChars: Schema<number, number, "defined">;
        maxTotalChars: Schema<number, number, "defined">;
        maxOutputChars: Schema<number, number, "defined">;
        temperature: Schema<number, number, "defined">;
        maxTokens: Schema<number, number, "defined">;
        timeoutMs: Schema<number, number, "defined">;
        ttfbTimeoutMs: Schema<number, number, "defined">;
        prefetch: Schema<boolean, boolean, "defined">;
        prefetchFallbackMode: Schema<"raw" | "wait" | "skip", "raw" | "wait" | "skip", "defined">;
        prefetchFallbackTimeoutMs: Schema<number, number, "defined">;
    }>>, "defined">;
    inject: Schema<Schemastery.ObjectS<NoInfer<{
        strategy: Schema<"replace" | "append", "replace" | "append", "defined">;
        maxChars: Schema<number, number, "defined">;
        includeSources: Schema<boolean, boolean, "defined">;
    }>>, Schemastery.ObjectT<NoInfer<{
        strategy: Schema<"replace" | "append", "replace" | "append", "defined">;
        maxChars: Schema<number, number, "defined">;
        includeSources: Schema<boolean, boolean, "defined">;
    }>>, "defined">;
    query: Schema<Schemastery.ObjectS<NoInfer<{
        tailMessages: Schema<number, number, "defined">;
        maxChars: Schema<number, number, "defined">;
    }>>, Schemastery.ObjectT<NoInfer<{
        tailMessages: Schema<number, number, "defined">;
        maxChars: Schema<number, number, "defined">;
    }>>, "defined">;
    user: Schema<Schemastery.ObjectS<NoInfer<{
        isolation: Schema<"off" | "auto" | "strict", "off" | "auto" | "strict", "defined">;
        isolationDir: Schema<string, string, "defined">;
        sourceTagPattern: Schema<string, string, "defined">;
    }>>, Schemastery.ObjectT<NoInfer<{
        isolation: Schema<"off" | "auto" | "strict", "off" | "auto" | "strict", "defined">;
        isolationDir: Schema<string, string, "defined">;
        sourceTagPattern: Schema<string, string, "defined">;
    }>>, "defined">;
    observability: Schema<Schemastery.ObjectS<NoInfer<{
        previewText: Schema<boolean, boolean, "defined">;
        logEnabled: Schema<boolean, boolean, "defined">;
        logDir: Schema<string, string, "defined">;
        includeFragments: Schema<boolean, boolean, "defined">;
        statsEnabled: Schema<boolean, boolean, "defined">;
        retainDays: Schema<number, number, "defined">;
    }>>, Schemastery.ObjectT<NoInfer<{
        previewText: Schema<boolean, boolean, "defined">;
        logEnabled: Schema<boolean, boolean, "defined">;
        logDir: Schema<string, string, "defined">;
        includeFragments: Schema<boolean, boolean, "defined">;
        statsEnabled: Schema<boolean, boolean, "defined">;
        retainDays: Schema<number, number, "defined">;
    }>>, "defined">;
    consolidate: Schema<Schemastery.ObjectS<NoInfer<{
        enabled: Schema<boolean, boolean, "defined">;
        dir: Schema<string, string, "defined">;
        minFragments: Schema<number, number, "defined">;
        pendingMaxAgeMs: Schema<number, number, "defined">;
        minIntervalMs: Schema<number, number, "defined">;
        checkIntervalMs: Schema<number, number, "defined">;
        maxFragmentsPerRun: Schema<number, number, "defined">;
        clusterThreshold: Schema<number, number, "defined">;
        maxCluster: Schema<number, number, "defined">;
        mergePrefixMin: Schema<number, number, "defined">;
        semanticLinkThreshold: Schema<number, number, "defined">;
        semanticLinkMax: Schema<number, number, "defined">;
        maxOutputChars: Schema<number, number, "defined">;
        temperature: Schema<number, number, "defined">;
        maxTokens: Schema<number, number, "defined">;
        timeoutMs: Schema<number, number, "defined">;
        confidenceThreshold: Schema<number, number, "defined">;
        dormantDays: Schema<number, number, "defined">;
        reviveSimilarity: Schema<number, number, "defined">;
        activeMinSimilarity: Schema<number, number, "defined">;
        maxEntries: Schema<number, number, "defined">;
        supersedeThreshold: Schema<number, number, "defined">;
        reinforceThreshold: Schema<number, number, "defined">;
    }>>, Schemastery.ObjectT<NoInfer<{
        enabled: Schema<boolean, boolean, "defined">;
        dir: Schema<string, string, "defined">;
        minFragments: Schema<number, number, "defined">;
        pendingMaxAgeMs: Schema<number, number, "defined">;
        minIntervalMs: Schema<number, number, "defined">;
        checkIntervalMs: Schema<number, number, "defined">;
        maxFragmentsPerRun: Schema<number, number, "defined">;
        clusterThreshold: Schema<number, number, "defined">;
        maxCluster: Schema<number, number, "defined">;
        mergePrefixMin: Schema<number, number, "defined">;
        semanticLinkThreshold: Schema<number, number, "defined">;
        semanticLinkMax: Schema<number, number, "defined">;
        maxOutputChars: Schema<number, number, "defined">;
        temperature: Schema<number, number, "defined">;
        maxTokens: Schema<number, number, "defined">;
        timeoutMs: Schema<number, number, "defined">;
        confidenceThreshold: Schema<number, number, "defined">;
        dormantDays: Schema<number, number, "defined">;
        reviveSimilarity: Schema<number, number, "defined">;
        activeMinSimilarity: Schema<number, number, "defined">;
        maxEntries: Schema<number, number, "defined">;
        supersedeThreshold: Schema<number, number, "defined">;
        reinforceThreshold: Schema<number, number, "defined">;
    }>>, "defined">;
    commands: Schema<Schemastery.ObjectS<NoInfer<{
        enabled: Schema<boolean, boolean, "defined">;
        name: Schema<string, string, "defined">;
    }>>, Schemastery.ObjectT<NoInfer<{
        enabled: Schema<boolean, boolean, "defined">;
        name: Schema<string, string, "defined">;
    }>>, "defined">;
    sea: Schema<Schemastery.ObjectS<NoInfer<{
        enabled: Schema<boolean, boolean, "defined">;
        maxNodes: Schema<number, number, "defined">;
        source: Schema<"raw" | "consolidated", "raw" | "consolidated", "defined">;
        rawLinkThreshold: Schema<number, number, "defined">;
        view: Schema<"2d" | "3d" | "nebula", "2d" | "3d" | "nebula", "defined">;
        depth: Schema<number, number, "defined">;
        autoRotate: Schema<boolean, boolean, "defined">;
        perspective: Schema<"soft" | "strong", "soft" | "strong", "defined">;
        fissure: Schema<boolean, boolean, "defined">;
    }>>, Schemastery.ObjectT<NoInfer<{
        enabled: Schema<boolean, boolean, "defined">;
        maxNodes: Schema<number, number, "defined">;
        source: Schema<"raw" | "consolidated", "raw" | "consolidated", "defined">;
        rawLinkThreshold: Schema<number, number, "defined">;
        view: Schema<"2d" | "3d" | "nebula", "2d" | "3d" | "nebula", "defined">;
        depth: Schema<number, number, "defined">;
        autoRotate: Schema<boolean, boolean, "defined">;
        perspective: Schema<"soft" | "strong", "soft" | "strong", "defined">;
        fissure: Schema<boolean, boolean, "defined">;
    }>>, "defined">;
}>>, "defined">;
