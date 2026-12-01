/**
 * SQLite 系记忆插件的适配器。
 *
 * 生态里一大半记忆插件把数据落进一个 SQLite 库,表名与列名各不相同,但读取方式完全一样。
 * 这里每个插件只描述三件事:库在哪、优先读哪张表、算哪一类记忆 —— 剩下交给 kit.ts。
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import type { LoggerLike, MemoryStore } from '../store.js';
/** 一个 SQLite 记忆源:候选库文件 + 优先表名。 */
export interface SqliteSourceSpec {
    /** 稳定 id,用于日志与 source 枚举。 */
    id: string;
    label: string;
    type: string;
    /** 候选库文件(按顺序尝试,取第一个能读到记忆行的)。 */
    files: string[];
    /** 优先读取的表名;空 = 所有含正文列的表。 */
    tables: string[];
}
/**
 * 依次尝试候选库,返回第一个成功读到记忆行的源。
 * 全部失败时返回 ok:false 的占位源 —— 调用方据此继续降级,绝不抛错。
 */
export declare function resolveSqliteSource(spec: SqliteSourceSpec, logger: LoggerLike, refreshMs?: number): MemoryStore;
/** dsh-prime-memory:用户级 memory.db,单表 memories + FTS5。 */
export declare function openPrimeSqliteSource(dataDir: string, logger: LoggerLike, refreshMs?: number): MemoryStore;
/** dsh-loci:<DSH_HOME>/memory/loci/memory.db,主表 memory(修订行不可变,读全部历史版本)。 */
export declare function openLociSource(logger: LoggerLike, refreshMs?: number): MemoryStore;
/** dsh-living-memory:~/.dsh/dsh-living-memory/memory.sqlite3(MEMORY_DB_PATH 可覆盖)。 */
export declare function openLivingMemorySource(logger: LoggerLike, refreshMs?: number): MemoryStore;
/** @tr1v3r/dsh-ltm:工作区或用户级 memory/ltm.db。 */
export declare function openLtmSource(cwd: string, logger: LoggerLike, refreshMs?: number): MemoryStore;
/** dsh-memory(无 scope 的早期版本):memory/memory.db,表 memories。 */
export declare function openPlainDshMemorySource(cwd: string, logger: LoggerLike, refreshMs?: number): MemoryStore;
/**
 * dsh-memory-nebula:本体库是各工作区的 .dsh-meow/memory.db(nebula.db 只存连边,不存正文)。
 * 因此同时探测当前工作区与 DSH_HOME 下的 meow 库。
 */
export declare function openNebulaSource(cwd: string, logger: LoggerLike, refreshMs?: number): MemoryStore;
/**
 * dsh-memory-gate:`$DSH_HOME/memory/cbdc.sqlite`,核心表 `claims`。
 *
 * 这条源是**零解析成本**接上的典型:列名 `content` / `tags_json` / `state` /
 * `valid_from` / `valid_until` 全部落在 kit.ts 的嗅探候选里(content → TEXT_KEYS,
 * tags_json → TAG_KEYS,state → DEAD_STATUS 判定,valid_from → TIME_KEYS),
 * 所以不需要为它写任何专用解析。它的语义还正好和本插件对齐:
 * `state` 的三态 active/superseded/tombstoned 就是「在用 / 被覆盖 / 已删」,
 * 后两种必须过滤掉 —— 否则召回会把用户已经推翻的说法当事实。
 *
 * 表名只给 `claims`:库里的 `claim_fts` 是 FTS5 虚表(影子表 `claim_fts_*` 也会被
 * listTables 排除),正文与它重复,读进来只会让同一条记忆占两个候选位。
 */
export declare function openGateSource(logger: LoggerLike, refreshMs?: number): MemoryStore;
/** 供 auto 探测:某个插件是否「看起来装了」(库文件存在)。 */
export declare function looksInstalled(spec: SqliteSourceSpec): boolean;
/** 列出库里所有表名(调试/诊断用,失败返回空数组)。 */
export declare function inspectSqlite(file: string): Array<{
    table: string;
    columns: string[];
}>;
/** 供 auto 探测:在若干候选库里数出记忆行数(不建索引,只看有没有)。 */
export declare function countDocsIn(file: string, tables: string[]): number;
/** 未使用的导入占位,保证 fs/os 在需要时可用(避免打包器裁剪误报)。 */
export declare const _fs: typeof fs;
export declare const _os: typeof os;
