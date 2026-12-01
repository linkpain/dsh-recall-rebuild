/**
 * 插件配置:Schemastery schema + 类型。
 *
 * 默认数据目录:复用 dsh-prime-memory 的 $DSH_HOME/memory(用官方 dshHomePath 解析,
 * DSH_HOME 缺省 ~/.dsh)。键名/默认值/取值范围是部署面契约
 * (cordis.patch.yml 按"整行替换,不深合并"覆盖),不可更名。
 */
import Schema from '@deepseek-ai/schemastery';
export const recallRebuildSchema = Schema.object({
    enabled: Schema.boolean().default(true),
    dataDir: Schema.string().default(''),
    // 不锁死枚举:新增记忆源适配只改 src/sources/registry.ts,配置面无需同步发版
    source: Schema.string().default('auto'),
    sourceRefreshMs: Schema.number().min(0).max(3_600_000).default(60_000),
    rebuild: Schema.object({
        enabled: Schema.boolean().default(true),
        maxResults: Schema.number().min(1).max(20).default(5),
        maxMemoryChars: Schema.number().min(50).max(2000).default(400),
        maxTotalChars: Schema.number().min(200).max(8000).default(2000),
        maxOutputChars: Schema.number().min(40).max(4000).default(800),
        temperature: Schema.number().min(0).max(1.5).default(0.7),
        maxTokens: Schema.number().min(64).max(4096).default(1024),
        timeoutMs: Schema.number().min(500).max(30000).default(8000),
        prefetch: Schema.boolean().default(true),
        // 预取未命中时的兜底:true = 当轮阻塞式重建(最多等 timeoutMs,但这一轮一定有记忆);
        // false = 跳过本轮注入,只排后台预取(0 等待,但新话题/首轮会空一轮)。
        prefetchFallback: Schema.boolean().default(true),
        prefetchFallbackTimeoutMs: Schema.number().min(0).max(30000).default(3500),
    }).default({}),
    inject: Schema.object({
        strategy: Schema.union(['replace', 'append']).default('replace'),
        maxChars: Schema.number().min(100).max(8000).default(1200),
        includeSources: Schema.boolean().default(true),
    }).default({}),
    query: Schema.object({
        tailMessages: Schema.number().min(1).max(30).default(8),
        maxChars: Schema.number().min(100).max(4000).default(1200),
    }).default({}),
    user: Schema.object({
        isolation: Schema.union(['off', 'auto', 'strict']).default('auto'),
        isolationDir: Schema.string().default(''),
        sourceTagPattern: Schema.string().default(''),
    }).default({}),
    observability: Schema.object({
        logEnabled: Schema.boolean().default(true),
        logDir: Schema.string().default(''),
        includeFragments: Schema.boolean().default(true),
        statsEnabled: Schema.boolean().default(true),
        retainDays: Schema.number().min(0).max(3650).default(30),
    }).default({}),
    consolidate: Schema.object({
        enabled: Schema.boolean().default(true),
        dir: Schema.string().default(''),
        // 巩固一次要花的碎片数:抬高到 40 + 间隔 8 小时,是为了压住产出速率
        // (实测 20/6h 的组合跑出 114 条/天,8 天就撞 sea.maxNodes 上限,且 p50 只有 50 字)。
        minFragments: Schema.number().min(5).max(200).default(40),
        minIntervalMs: Schema.number().min(60000).max(86400000 * 7).default(28800000),
        checkIntervalMs: Schema.number().min(60000).max(86400000).default(3600000),
        maxFragmentsPerRun: Schema.number().min(10).max(200).default(50),
        clusterThreshold: Schema.number().min(0.05).max(0.9).default(0.25),
        maxCluster: Schema.number().min(2).max(20).default(8),
        mergePrefixMin: Schema.number().min(0).max(20).default(2),
        semanticLinkThreshold: Schema.number().min(0).max(0.9).default(0.2),
        semanticLinkMax: Schema.number().min(1).max(10).default(3),
        maxOutputChars: Schema.number().min(40).max(2000).default(400),
        temperature: Schema.number().min(0).max(1.5).default(0.4),
        maxTokens: Schema.number().min(64).max(4096).default(1024),
        timeoutMs: Schema.number().min(1000).max(120000).default(20000),
        confidenceThreshold: Schema.number().min(0.1).max(0.9).default(0.4),
        dormantDays: Schema.number().min(3).max(365).default(30),
        reviveSimilarity: Schema.number().min(0.05).max(0.9).default(0.15),
        activeMinSimilarity: Schema.number().min(0).max(0.9).default(0.2),
        maxEntries: Schema.number().min(100).max(3000).default(1200),
        supersedeThreshold: Schema.number().min(0.3).max(0.95).default(0.6),
        reinforceThreshold: Schema.number().min(0.5).max(0.99).default(0.85),
    }).default({}),
    commands: Schema.object({
        enabled: Schema.boolean().default(true),
        name: Schema.string().default('recall-rebuild'),
    }).default({}),
    // 900 条以内 Canvas 2D 仍能稳定 60fps(见 docs/memory-sea-brain.md 第十二节);
    // 超过这个量级不是画不动,而是「一个屏上全是点」已经没有信息量。
    sea: Schema.object({
        enabled: Schema.boolean().default(true),
        maxNodes: Schema.number().min(50).max(3000).default(1200),
        // 默认看原始记忆:巩固层要等一轮「睡眠巩固」跑过才有产物,新装用户打开就是空图;
        // 原始层库里有什么就画什么,开箱即见。想只看聚类后的稳定记忆,面板上点一下即可。
        source: Schema.union(['consolidated', 'raw']).default('raw'),
        rawLinkThreshold: Schema.number().min(0).max(0.9).default(0.12),
        // 默认 2D:老用户升级后打开还是那张图,3D 是要主动点的。
        view: Schema.union(['2d', '3d']).default('2d'),
        depth: Schema.number().min(0.3).max(0.9).default(0.6),
        autoRotate: Schema.boolean().default(false),
        perspective: Schema.union(['soft', 'strong']).default('soft'),
        fissure: Schema.boolean().default(true),
    }).default({}),
}).default({});
