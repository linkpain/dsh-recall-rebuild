import type { LoggerLike, MemoryStore } from '../store.js';
/** 空源占位(统一构造,避免各处重复)。 */
export declare function emptyStore(label: string, logger: LoggerLike, why: string): MemoryStore;
/** @jipika/dsh-memory:~/.dsh/memory/topics/*.md 分片(每行 "- [日期] 事实")。 */
export declare function openJipikaSource(logger: LoggerLike, refreshMs?: number): MemoryStore;
/** @furongjun1999/dsh-memory(灵枢):~/.dsh/.dsh-memory/data/mdcg 下的节点 Markdown。 */
export declare function openLingshuSource(logger: LoggerLike, refreshMs?: number): MemoryStore;
/** dsh-mnemon:~/.mnemon/runtime/{MEMORY.md,USER.md} + ~/.mnemon/documents/active/*.md。 */
export declare function openMnemonSource(logger: LoggerLike, refreshMs?: number): MemoryStore;
/** dsh-longterm-memory:Obsidian 兼容 vault(vaultPath 由用户配置,这里探测常见位置)。 */
export declare function openLongtermSource(cwd: string, logger: LoggerLike, refreshMs?: number): MemoryStore;
/** dsh-memory-hub:~/.dsh/memory-hub/{knowledge,records,pending} 下的 Markdown 记录。 */
export declare function openHubSource(logger: LoggerLike, refreshMs?: number): MemoryStore;
/** dsh-memory-engine / @wilshi/dsh-memory-engine:<DSH_HOME>/memory-engine/memories.json。 */
export declare function openMemoryEngineSource(logger: LoggerLike, refreshMs?: number): MemoryStore;
/** dsh-memory-tiers:<DSH_HOME>/storages/memory 的六层文件(L1/L2/L3/DL1/DL2/DL3)。 */
export declare function openMemoryTiersSource(logger: LoggerLike, refreshMs?: number): MemoryStore;
/** dsh-auto-memory 的记忆根:默认 <DSH_HOME>/memory(上游可用 config.memoryDir 覆盖)。 */
export declare function autoMemoryRoot(): string;
/** 该目录下是否有 auto-memory 的作用域目录(`_user` 或 `--<slug>--`)。 */
export declare function hasAutoMemoryScopes(root: string): boolean;
/** dsh-auto-memory:<DSH_HOME>/memory 的 `_user/` 与 `--<slug>--/` 目录。 */
export declare function openAutoMemorySource(logger: LoggerLike, refreshMs?: number): MemoryStore;
/**
 * @restregular/dsh-memory 的正文与向量边车在哪。
 *
 * 这里原先只认 `<DSH_HOME>/memory-vector`,但那其实是上游的**运行时/模型安装根**
 * (installRoot),不是记忆库。上游真正的 `storeDir` 默认是 `.dsh-memory`(相对启动
 * 目录),里面是 `global.jsonl` 与 `projects/<sha1>.jsonl`,边车 `projects/<sha1>.vec`
 * 就放在同一层。路径指错的后果不是「读少一点」,而是**整个源探不到** —— 这也解释了
 * 「整机扫不出一个 .vec」:一半是上游默认不开向量后端,另一半是这里根本没往里看。
 *
 * 因此按优先级列出候选根:显式绝对路径的 storeDir 由用户配置决定,这里只覆盖
 * 「装在默认位置」的情况。顺序按「越可能是真实库」排,取第一个存在且非空的。
 *
 * 注意**不能**把 `<DSH_HOME>/.dsh-memory` 当候选:那个目录属于 @furongjun1999/dsh-memory
 * (灵枢)的 MDCG 库,里面全是 `_audit.jsonl` `_recent.jsonl` 之类的内部日志。按「有没有
 * jsonl」判存在会把别人的审计日志当记忆读进来 —— 所以判定必须认上游自己的文件形态:
 * `global.jsonl` 或 `projects/<sha1>.jsonl`,而且 `_` 开头的内部文件一律不算。
 */
export declare function vectorStoreRoots(cwd?: string): string[];
/** 任一候选根下是否有正文 jsonl(供 auto 探测用,不读内容)。 */
export declare function hasVectorJsonl(cwd?: string): boolean;
/** @restregular/dsh-memory:storeDir 下的 *.jsonl(按 scope 分文件),向量在 .vec 边车。 */
export declare function openVectorJsonlSource(logger: LoggerLike, refreshMs?: number, cwd?: string): MemoryStore;
/** dsh-memledger 的只读召回导出路径(默认在工作区 docs/ 下)。 */
export declare function memledgerExportPath(cwd?: string): string;
/** 当前工作区是否存在 dsh-memledger 的只读召回导出。 */
export declare function hasMemledgerExport(cwd?: string): boolean;
/** dsh-memledger:读取 `docs/记忆导出.jsonl`(只读)。 */
export declare function openMemledgerSource(logger: LoggerLike, refreshMs?: number, cwd?: string): MemoryStore;
