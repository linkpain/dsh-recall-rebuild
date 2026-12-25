/**
 * 设置页的「运行时覆盖层」。
 *
 * 为什么需要它:插件配置由宿主在挂载时从 cordis.patch.yml 注入,插件自己没有
 * 写回宿主配置的通道。想「在界面里改一下、下次起来按新的跑」,唯一稳妥的做法
 * 是插件在自己的目录里存一份覆盖文件,apply 开头把它合并进配置。
 *
 * 三条设计约束:
 * 1. 只覆盖**白名单字段**(SETTING_FIELDS)。整份 config 随便写会让一条错值
 *    把插件打瘫(例如 maxResults: 0 直接不检索),而白名单加上区间校验,
 *    最坏情况只是某一项不生效。
 * 2. 保存即落盘、**重启生效**。界面如实标注,不假装实时生效 —— 插件对象是
 *    按配置一次性装配的,中途热改配置有一半的地方不会跟着变。
 * 3. 文件损坏/字段非法一律当作「没有覆盖」,而不是抛错:设置页写坏了一个字符
 *    不该让整个插件起不来。
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { RecallRebuildConfig } from './config.js';
import type { LoggerLike } from './store.js';

/** 覆盖文件名(放在 `<DSH_HOME>/recall-rebuild/` 下)。 */
export const OVERRIDE_FILE = 'override.json';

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
  choices?: { value: string; label: string }[];
  unit?: string;
}

/**
 * 设置页暴露的字段。刻意只收「改了有意义、改错也不致命」的那些:
 * 检索条数、模型温度、超时这类要么影响面太大,要么需要配合日志才能判断,
 * 留给 cordis.patch.yml。
 */
export const SETTING_FIELDS: readonly SettingField[] = [
  {
    key: 'observability.previewText',
    kind: 'boolean',
    label: '预览回忆正文',
    hint: '仅在内存中保留最近一轮桌面对话的回忆。重启后生效，不写入日志，已识别的 IM 对话始终隐藏正文。',
  },
  {
    key: 'rebuild.enabled',
    kind: 'boolean',
    label: '生成式重建',
    hint: '关掉后不再调用模型把碎片重写成回忆,只注入原文碎片。省 token、延迟更低,但回忆会变得生硬。',
  },
  {
    key: 'rebuild.prefetch',
    kind: 'boolean',
    label: '后台预取',
    hint: '后台重建回忆。问题、上下文和候选记忆一致时可直接复用，关闭后每轮都等待重建。',
  },
  {
    key: 'rebuild.prefetchFallbackMode',
    kind: 'enum',
    label: '预取未命中时',
    hint: '预取没命中本轮候选时怎么办。原文直出:0 等待,把检索到的碎片直接注入(默认);等待重建:这一轮阻塞现算,最多等下面那个毫秒数;跳过:这一轮不注入。',
    choices: [
      { value: 'raw', label: '原文直出(0 等待)' },
      { value: 'wait', label: '等待重建(更连贯,但要等)' },
      { value: 'skip', label: '跳过本轮' },
    ],
  },
  {
    key: 'rebuild.prefetchFallbackTimeoutMs',
    kind: 'number',
    label: '补算最长等待',
    hint: '0 表示用完整超时(8 秒)。调小可以压低卡顿,代价是更容易降级成原文碎片。',
    min: 0,
    max: 30000,
    step: 250,
    unit: 'ms',
  },
  {
    key: 'rebuild.ttfbTimeoutMs',
    kind: 'number',
    label: '等模型开口',
    hint: '从发出请求到第一个字到达的上限。超了就本轮不注入(0 等待)。实测超时的轮次多半是「还没开口」而不是「写不完」,所以它比总超时更值得调。',
    min: 0,
    max: 30000,
    step: 500,
    unit: 'ms',
  },
  {
    key: 'rebuild.maxOutputChars',
    kind: 'number',
    label: '回忆字数上限',
    hint: '提示词里要求的篇幅。写太长会稀释上下文,太短会一句带过。',
    min: 120,
    max: 4000,
    step: 40,
    unit: '字',
  },
  {
    key: 'inject.strategy',
    kind: 'enum',
    label: '注入方式',
    hint: 'replace:把上一轮的回忆替换掉(上下文更干净)。append:追加,历史都留着。',
    choices: [
      { value: 'replace', label: '替换上一轮' },
      { value: 'append', label: '追加' },
    ],
  },
  {
    key: 'inject.maxChars',
    kind: 'number',
    label: '注入总字数上限',
    hint: '回忆正文加来源列表的硬上限,超了直接截断。',
    min: 200,
    max: 8000,
    step: 100,
    unit: '字',
  },
  {
    key: 'consolidate.enabled',
    kind: 'boolean',
    label: '睡眠巩固',
    hint: '关掉后不再把碎片整理成长期记忆,只剩原始记忆可用。',
  },
  {
    key: 'consolidate.minFragments',
    kind: 'number',
    label: '触发巩固的碎片数',
    hint: '攒够这么多碎片才跑一轮。调大跑得更稀、每条更扎实;调小更勤,但产出更碎。',
    min: 5,
    max: 200,
    step: 1,
    unit: '条',
  },
  {
    key: 'consolidate.activeMinSimilarity',
    kind: 'number',
    label: '相关性门槛',
    hint: '活跃记忆与当前问题的字面相似度低于此值就不注入。调高更省上下文,但换种说法就可能漏。0 = 不看相关性。',
    min: 0,
    max: 0.9,
    step: 0.05,
  },
  {
    key: 'consolidate.supersedeThreshold',
    kind: 'number',
    label: '改口判定阈值',
    hint: '同一件事新旧两条的相似度超过它,才认为「新说法取代旧说法」。调低更容易收敛,也更可能误判。',
    min: 0.3,
    max: 0.95,
    step: 0.05,
  },
  {
    key: 'consolidate.maxEntries',
    kind: 'number',
    label: '巩固层容量上限',
    hint: '超过就按「重要度 × 新鲜度」淘汰最弱的条目。调大占内存与磁盘,调小会丢掉长期记忆。',
    min: 100,
    max: 3000,
    step: 50,
    unit: '条',
  },
  {
    key: 'sea.enabled',
    kind: 'boolean',
    label: '记忆识海',
    hint: '关掉后不再挂载 Web 面板与数据路由。',
  },
] as const;

/** 按点分路径读一个值;不存在时返回 undefined。 */
export function getByPath(obj: unknown, key: string): unknown {
  let cur: any = obj;
  for (const seg of key.split('.')) {
    if (cur === null || cur === undefined || typeof cur !== 'object') return undefined;
    cur = cur[seg];
  }
  return cur;
}

/** 按点分路径写一个值(沿途对象不存在就补一个空对象)。 */
export function setByPath(target: any, key: string, value: unknown): void {
  const segs = key.split('.');
  let cur: any = target;
  for (let i = 0; i < segs.length - 1; i++) {
    const seg = segs[i] as string;
    if (cur[seg] === null || typeof cur[seg] !== 'object') cur[seg] = {};
    cur = cur[seg];
  }
  cur[segs[segs.length - 1] as string] = value;
}

export interface OverrideValidation {
  patch: Record<string, boolean | number | string>;
  errors: string[];
}

/**
 * 校验一份待写入的覆盖值。
 * 只挑 SETTING_FIELDS 里有的键,其余键原样丢弃(不报错:前端多带字段不算罪)。
 */
export function validateOverride(raw: unknown): OverrideValidation {
  const patch: Record<string, boolean | number | string> = {};
  const errors: string[] = [];
  if (raw === null || typeof raw !== 'object') return { patch, errors };
  const src = raw as Record<string, unknown>;
  for (const field of SETTING_FIELDS) {
    if (!(field.key in src)) continue;
    const value = src[field.key];
    if (field.kind === 'boolean') {
      if (typeof value !== 'boolean') {
        errors.push(`${field.key} 需要布尔值`);
        continue;
      }
      patch[field.key] = value;
      continue;
    }
    if (field.kind === 'number') {
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        errors.push(`${field.key} 需要数字`);
        continue;
      }
      const min = field.min ?? -Infinity;
      const max = field.max ?? Infinity;
      if (value < min || value > max) {
        errors.push(`${field.key} 需要在 ${min} 与 ${max} 之间`);
        continue;
      }
      patch[field.key] = value;
      continue;
    }
    // enum
    const ok = (field.choices ?? []).some((c) => c.value === value);
    if (!ok) {
      errors.push(`${field.key} 取值不在允许范围内`);
      continue;
    }
    patch[field.key] = String(value);
  }
  return { patch, errors };
}

/** 读覆盖文件;缺失/损坏/非对象一律返回空对象(绝不抛)。 */
export function readOverride(dir: string, logger?: LoggerLike): Record<string, boolean | number | string> {
  const file = path.join(dir, OVERRIDE_FILE);
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return {};
  }
  try {
    const parsed: unknown = JSON.parse(text);
    if (parsed === null || typeof parsed !== 'object') return {};
    const { patch, errors } = validateOverride((parsed as any).values ?? parsed);
    if (errors.length > 0) {
      logger?.warn(`[recall-rebuild] 设置覆盖文件有 ${errors.length} 项无效,已忽略: ${errors.join('; ')}`);
    }
    return patch;
  } catch (err) {
    logger?.warn(
      `[recall-rebuild] 设置覆盖文件无法解析,按未覆盖运行: ${err instanceof Error ? err.message : String(err)}`,
    );
    return {};
  }
}

/** 原子写覆盖文件(临时文件 + rename),返回写入的键数。 */
export function writeOverride(
  dir: string,
  values: Record<string, boolean | number | string>,
): number {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, OVERRIDE_FILE);
  const tmp = `${file}.${process.pid}.tmp`;
  const body = JSON.stringify({ schemaVersion: 1, updatedAt: new Date().toISOString(), values }, null, 2);
  fs.writeFileSync(tmp, body, 'utf8');
  fs.renameSync(tmp, file);
  return Object.keys(values).length;
}

/**
 * 把覆盖层并进配置,返回**新的**配置对象(不改入参)。
 *
 * 浅合并到「段」一级:覆盖 rebuild.enabled 只动 rebuild 里的这一项,
 * 同段其它字段保持宿主给的值。
 */
export function applyOverride<T extends RecallRebuildConfig>(
  config: T,
  override: Record<string, boolean | number | string>,
): T {
  const keys = Object.keys(override);
  if (keys.length === 0) return config;
  const out: any = { ...config };
  for (const key of keys) {
    const segs = key.split('.');
    const head = segs[0] as string;
    if (segs.length === 1) {
      out[head] = override[key];
      continue;
    }
    // 段一级做深拷贝:浅拷贝会让 setByPath 改到宿主传进来的那份配置对象
    // (同段里更深一层的字段会被就地改写),而调用方仍以为配置没变。
    const branch = out[head];
    out[head] = branch && typeof branch === 'object' ? JSON.parse(JSON.stringify(branch)) : {};
    setByPath(out, key, override[key]);
  }
  return out as T;
}
