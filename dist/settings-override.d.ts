import type { RecallRebuildConfig } from './config.js';
import type { LoggerLike } from './store.js';
/** 覆盖文件名(放在 `<DSH_HOME>/recall-rebuild/` 下)。 */
export declare const OVERRIDE_FILE = "override.json";
export type SettingKind = 'boolean' | 'number' | 'enum';
export interface SettingField {
    /** 点分路径,与 config 结构一一对应。 */
    key: string;
    kind: SettingKind;
    label: string;
    /** 一句话说明「改了会怎样」,直接显示在设置页上。 */
    hint: string;
    min?: number;
    max?: number;
    step?: number;
    /** kind === 'enum' 时的取值与文案。 */
    choices?: {
        value: string;
        label: string;
    }[];
    unit?: string;
}
/**
 * 设置页暴露的字段。刻意只收「改了有意义、改错也不致命」的那些:
 * 检索条数、模型温度、超时这类要么影响面太大,要么需要配合日志才能判断,
 * 留给 cordis.patch.yml。
 */
export declare const SETTING_FIELDS: readonly SettingField[];
/** 按点分路径读一个值;不存在时返回 undefined。 */
export declare function getByPath(obj: unknown, key: string): unknown;
/** 按点分路径写一个值(沿途对象不存在就补一个空对象)。 */
export declare function setByPath(target: any, key: string, value: unknown): void;
export interface OverrideValidation {
    patch: Record<string, boolean | number | string>;
    errors: string[];
}
/**
 * 校验一份待写入的覆盖值。
 * 只挑 SETTING_FIELDS 里有的键,其余键原样丢弃(不报错:前端多带字段不算罪)。
 */
export declare function validateOverride(raw: unknown): OverrideValidation;
/** 读覆盖文件;缺失/损坏/非对象一律返回空对象(绝不抛)。 */
export declare function readOverride(dir: string, logger?: LoggerLike): Record<string, boolean | number | string>;
/** 原子写覆盖文件(临时文件 + rename),返回写入的键数。 */
export declare function writeOverride(dir: string, values: Record<string, boolean | number | string>): number;
/**
 * 把覆盖层并进配置,返回**新的**配置对象(不改入参)。
 *
 * 浅合并到「段」一级:覆盖 rebuild.enabled 只动 rebuild 里的这一项,
 * 同段其它字段保持宿主给的值。
 */
export declare function applyOverride<T extends RecallRebuildConfig>(config: T, override: Record<string, boolean | number | string>): T;
