/**
 * 文件系记忆插件(Markdown / JSON / JSONL)的适配器。
 *
 * 与 sqlite-sources.ts 同一思路:每个插件只描述「数据在哪、长什么样」,
 * 解析与检索全部复用 kit.ts 的原语。
 *
 * 每个 open* 都收一个 refreshMs:传 0(缺省)表示「打开时读一次,之后不再变」;
 * 传正数表示每隔这么久在检索路径上重读一次 —— 文件系记忆库是「边聊边写」的,
 * 读一次就定住会让启动后新记的东西永远召回不到,只能重启 DSH 才生效。
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { dshHome, userHome, isFile, isDir, walkFiles, readText, mtimeDate, epochToDate, parseFrontmatter, fmString, fmList, readMarkdownDocs, readJsonDocs, readJsonlDocs, readVecSidecar, makeTextStore, } from './kit.js';
/** 空源占位(统一构造,避免各处重复)。 */
export function emptyStore(label, logger, why) {
    logger.warn('[recall-rebuild] ' + label + ':跳过(' + why + ')');
    return { ok: false, label: label + '(' + why + ')', search: () => [], close: () => { } };
}
/** 把一个目录下的 Markdown 全量读成 Doc[]。 */
function collectMarkdown(root, type, opts = {}) {
    if (!isDir(root))
        return [];
    const files = walkFiles(root, {
        exts: opts.exts ?? ['.md', '.markdown'],
        maxFiles: opts.maxFiles ?? 3000,
        skipDirs: opts.skipDirs,
    });
    const out = [];
    for (const file of files) {
        const rel = (opts.relPrefix ? opts.relPrefix + '/' : '') + path.relative(root, file).replace(/\\/g, '/');
        out.push(...readMarkdownDocs(file, rel, type));
    }
    return out;
}
/** @jipika/dsh-memory:~/.dsh/memory/topics/*.md 分片(每行 "- [日期] 事实")。 */
export function openJipikaSource(logger, refreshMs = 0) {
    const root = path.join(dshHome(), 'memory', 'topics');
    const collect = () => collectMarkdown(root, 'jipika', { relPrefix: 'topics', maxFiles: 2000 });
    const docs = collect();
    if (docs.length === 0)
        return emptyStore('@jipika/dsh-memory', logger, '未找到 topics 分片');
    return makeTextStore('@jipika/dsh-memory', docs, logger, { reload: collect, refreshMs });
}
/** @furongjun1999/dsh-memory(灵枢):~/.dsh/.dsh-memory/data/mdcg 下的节点 Markdown。 */
export function openLingshuSource(logger, refreshMs = 0) {
    const roots = [
        process.env.MDCG_DATA_ROOT?.trim(),
        path.join(dshHome(), '.dsh-memory', 'data', 'mdcg'),
        path.join(userHome(), '.dsh-memory', 'data', 'mdcg'),
    ].filter((x) => Boolean(x));
    const collect = () => {
        const docs = [];
        for (const root of roots) {
            if (!isDir(root))
                continue;
            // 节点散在各层子目录(contextual/、anchor/ 等),跳过索引与预热缓存目录
            docs.push(...collectMarkdown(root, 'lingshu', { maxFiles: 4000, skipDirs: ['_hot', '_index', '_trash', 'archive'] }));
            if (docs.length > 0)
                break;
        }
        return docs;
    };
    const docs = collect();
    if (docs.length === 0)
        return emptyStore('@furongjun1999/dsh-memory', logger, '未找到 mdcg 节点');
    return makeTextStore('@furongjun1999/dsh-memory', docs, logger, { reload: collect, refreshMs });
}
/** dsh-mnemon:~/.mnemon/runtime/{MEMORY.md,USER.md} + ~/.mnemon/documents/active/*.md。 */
export function openMnemonSource(logger, refreshMs = 0) {
    const root = path.join(userHome(), '.mnemon');
    const collect = () => {
        const docs = [];
        for (const name of ['MEMORY.md', 'USER.md']) {
            const file = path.join(root, 'runtime', name);
            if (isFile(file))
                docs.push(...readMarkdownDocs(file, 'runtime/' + name, 'mnemon'));
        }
        docs.push(...collectMarkdown(path.join(root, 'documents', 'active'), 'mnemon', { relPrefix: 'documents' }));
        return docs;
    };
    const docs = collect();
    if (docs.length === 0)
        return emptyStore('dsh-mnemon', logger, '未找到 runtime/documents');
    return makeTextStore('dsh-mnemon', docs, logger, { reload: collect, refreshMs });
}
/** dsh-longterm-memory:Obsidian 兼容 vault(vaultPath 由用户配置,这里探测常见位置)。 */
export function openLongtermSource(cwd, logger, refreshMs = 0) {
    const candidates = [
        process.env.DSH_LONGTERM_VAULT?.trim(),
        path.join(cwd, '.dsh-longterm-memory'),
        path.join(dshHome(), 'longterm-memory'),
        path.join(dshHome(), 'vault'),
        path.join(userHome(), 'Memory', 'ObsidianVault'),
    ].filter((x) => Boolean(x));
    let usedRoot = '';
    const collect = () => {
        // 刷新时沿用首次选中的 vault:用户新建一个空目录不该让检索悄悄换库
        if (usedRoot)
            return collectMarkdown(usedRoot, 'longterm', { maxFiles: 3000, skipDirs: ['.obsidian', '.trash'] });
        for (const root of candidates) {
            if (!isDir(root))
                continue;
            const docs = collectMarkdown(root, 'longterm', { maxFiles: 3000, skipDirs: ['.obsidian', '.trash'] });
            if (docs.length > 0) {
                usedRoot = root;
                return docs;
            }
        }
        return [];
    };
    const docs = collect();
    if (docs.length === 0)
        return emptyStore('dsh-longterm-memory', logger, '未配置 vaultPath');
    return makeTextStore('dsh-longterm-memory', docs, logger, { reload: collect, refreshMs });
}
/** dsh-memory-hub:~/.dsh/memory-hub/{knowledge,records,pending} 下的 Markdown 记录。 */
export function openHubSource(logger, refreshMs = 0) {
    const root = path.join(dshHome(), 'memory-hub');
    const collect = () => {
        const docs = [];
        for (const sub of ['knowledge', 'records', 'pending']) {
            docs.push(...collectMarkdown(path.join(root, sub), 'hub', { relPrefix: sub, maxFiles: 2000 }));
        }
        return docs;
    };
    const docs = collect();
    if (docs.length === 0)
        return emptyStore('dsh-memory-hub', logger, '未找到 knowledge/records');
    return makeTextStore('dsh-memory-hub', docs, logger, { reload: collect, refreshMs });
}
/** 把若干 JSON 文件读成 Doc[](不存在的文件自动跳过)。 */
function collectJson(files, type) {
    const out = [];
    for (const { file, rel } of files) {
        if (!isFile(file))
            continue;
        out.push(...readJsonDocs(file, rel, type));
    }
    return out;
}
/** dsh-memory-engine / @wilshi/dsh-memory-engine:<DSH_HOME>/memory-engine/memories.json。 */
export function openMemoryEngineSource(logger, refreshMs = 0) {
    const dir = path.join(dshHome(), 'memory-engine');
    const collect = () => collectJson([
        { file: path.join(dir, 'memories.json'), rel: 'memories.json' },
        { file: path.join(dir, 'archive.json'), rel: 'archive.json' },
    ], 'memory-engine');
    const docs = collect();
    if (docs.length === 0)
        return emptyStore('dsh-memory-engine', logger, '未找到 memories.json');
    return makeTextStore('dsh-memory-engine', docs, logger, { reload: collect, refreshMs });
}
/** dsh-memory-tiers:<DSH_HOME>/storages/memory 的六层文件(L1/L2/L3/DL1/DL2/DL3)。 */
export function openMemoryTiersSource(logger, refreshMs = 0) {
    const dir = path.join(dshHome(), 'storages', 'memory');
    const layers = ['L1.json', 'L2.json', 'L3.json', 'DL1.json', 'DL2.json', 'DL3.json'];
    const collect = () => collectJson(layers.map((name) => ({ file: path.join(dir, name), rel: name.replace('.json', '') })), 'tiers');
    const docs = collect();
    if (docs.length === 0)
        return emptyStore('dsh-memory-tiers', logger, '未找到六层记忆文件');
    return makeTextStore('dsh-memory-tiers', docs, logger, { reload: collect, refreshMs });
}
/* ── dsh-auto-memory(纯 Markdown,一个记忆一个文件)────────────────
 * 落盘形态:<DSH_HOME>/memory/ 下 `_user/`(用户级)+ `--<slug>--/`(项目级,
 * slug 是 cwd 的可读编码),每个作用域目录里「一条记忆一个 .md」,外加一个
 * 派生的 MEMORY.md 索引。文件是 YAML frontmatter + 正文:
 *   name(必填)/ description(必填)/ type / title / created / updated / reads /
 *   pinned / importance / disabled / status / keywords / supersededBy / validUntil
 * MEMORY.md 是索引、audit.jsonl 是审计日志,两者都不是记忆本身,跳过。
 * 与其它源一致:墓碑(superseded)、显式 disabled、已过 validUntil 的条目不参与召回。 */
/** dsh-auto-memory 的记忆根:默认 <DSH_HOME>/memory(上游可用 config.memoryDir 覆盖)。 */
export function autoMemoryRoot() {
    return path.join(dshHome(), 'memory');
}
/** 该目录下是否有 auto-memory 的作用域目录(`_user` 或 `--<slug>--`)。 */
export function hasAutoMemoryScopes(root) {
    if (!isDir(root))
        return false;
    let names = [];
    try {
        names = fs.readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
    }
    catch {
        return false;
    }
    return names.some((n) => n === '_user' || (n.startsWith('--') && n.endsWith('--')));
}
/** 解析一个记忆文件;不是合法记忆(缺 name/description、墓碑、已禁用、已过期)返回 null。 */
function parseAutoMemoryFile(file, rel, now) {
    const text = readText(file);
    if (!text)
        return null;
    const { data, body } = parseFrontmatter(text);
    const name = fmString(data['name']).trim();
    const description = fmString(data['description']).trim();
    // 上游 parseMemory 的硬条件:没有 name 或 description 就不是一条记忆
    if (!name || !description)
        return null;
    if (fmString(data['status']).trim() === 'superseded')
        return null;
    if (fmString(data['disabled']).trim() === 'true')
        return null;
    const validUntil = Number(fmString(data['validUntil']));
    if (Number.isFinite(validUntil) && validUntil > 0 && validUntil < now)
        return null;
    const title = fmString(data['title']).trim();
    const keywords = fmList(data['keywords']);
    const type = fmString(data['type']).trim() || 'reference';
    const bodyText = body.trim();
    const content = [title, description, bodyText].filter(Boolean).join(' — ');
    const stamp = Number(fmString(data['updated']) || fmString(data['created']));
    return {
        id: rel + '#' + name,
        text: content.length > 4000 ? content.slice(0, 4000) : content,
        // description 是上游写的「一句话摘要」,检索价值等同标题
        hints: [title, description, ...keywords].filter(Boolean),
        scene: type,
        family: rel,
        type: 'auto-memory',
        ts: Number.isFinite(stamp) && stamp > 0 ? epochToDate(stamp) : mtimeDate(file),
        scope: rel.split('/')[0] === '_user' ? 'user' : 'project',
    };
}
/** dsh-auto-memory:<DSH_HOME>/memory 的 `_user/` 与 `--<slug>--/` 目录。 */
export function openAutoMemorySource(logger, refreshMs = 0) {
    const root = autoMemoryRoot();
    if (!isDir(root))
        return emptyStore('dsh-auto-memory', logger, '未找到 memory 目录');
    const collect = () => {
        const now = Date.now();
        const docs = [];
        for (const file of walkFiles(root, { exts: ['.md'], maxFiles: 400, skipDirs: ['archive', 'graveyard'] })) {
            const rel = path.relative(root, file).replace(/\\/g, '/');
            // 索引与归档不是记忆本身;只收作用域目录下一层的 .md
            if (rel.split('/').length !== 2)
                continue;
            if (/^MEMORY\.md$/i.test(path.basename(file)))
                continue;
            const doc = parseAutoMemoryFile(file, rel, now);
            if (doc)
                docs.push(doc);
        }
        return docs;
    };
    const docs = collect();
    if (docs.length === 0)
        return emptyStore('dsh-auto-memory', logger, '没有可读的记忆文件');
    return makeTextStore('dsh-auto-memory', docs, logger, { reload: collect, refreshMs });
}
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
export function vectorStoreRoots(cwd) {
    const roots = [
        path.join(cwd || process.cwd(), '.dsh-memory'),
        path.join(userHome(), '.dsh-memory'),
        // 旧位置:上游把 installRoot 与 storeDir 混用过一段时间,留着做兼容探测。
        path.join(dshHome(), 'memory-vector'),
    ];
    return [...new Set(roots)];
}
/** 某个具体目录下是否真有 @restregular 的正文库里(不读内容,只认文件形态)。 */
function hasVectorJsonlIn(root) {
    if (!isDir(root))
        return false;
    if (isFile(path.join(root, 'global.jsonl')))
        return true;
    const projects = path.join(root, 'projects');
    if (!isDir(projects))
        return false;
    const files = walkFiles(projects, { exts: ['.jsonl'], maxFiles: 8 });
    return files.some((f) => !path.basename(f).startsWith('_'));
}
/** 任一候选根下是否有正文 jsonl(供 auto 探测用,不读内容)。 */
export function hasVectorJsonl(cwd) {
    return vectorStoreRoots(cwd).some((root) => hasVectorJsonlIn(root));
}
/** @restregular/dsh-memory:storeDir 下的 *.jsonl(按 scope 分文件),向量在 .vec 边车。 */
export function openVectorJsonlSource(logger, refreshMs = 0, cwd) {
    const root = vectorStoreRoots(cwd).find((r) => isDir(r) && hasVectorJsonlIn(r));
    if (!root) {
        return emptyStore('@restregular/dsh-memory', logger, '未找到 .dsh-memory 记忆库');
    }
    const collect = () => {
        const files = walkFiles(root, { exts: ['.jsonl'], maxFiles: 200 }).filter((f) => !/approvals\.jsonl$/i.test(f) && !path.basename(f).startsWith('_'));
        const docs = [];
        let vecHits = 0;
        for (const file of files) {
            const rel = path.relative(root, file).replace(/\\/g, '/');
            const batch = readJsonlDocs(file, rel, 'memory-vector');
            /* 上游把向量落在同名的 .vec 边车里(<name>.jsonl → <name>.vec)。
             * 有就挂上:检索时拿它做稠密邻居扩展;没有就退回字符 n-gram,行为不变。
             * 边车身份(模型+维度)挂在 Doc.vecModel 上,不同模型之间绝不互相比较。 */
            const sidecar = readVecSidecar(file.replace(/\.jsonl$/i, '.vec'));
            if (sidecar) {
                for (const doc of batch) {
                    if (!doc.id.startsWith(rel + '#'))
                        continue;
                    const vec = sidecar.byId.get(doc.id.slice(rel.length + 1));
                    if (!vec)
                        continue;
                    doc.vec = vec;
                    doc.vecModel = sidecar.model;
                    vecHits += 1;
                }
                if (vecHits > 0) {
                    logger.debug?.('[recall-rebuild] memory-vector: ' + rel + ' 读到 ' + sidecar.model + ' 稠密向量 ' +
                        sidecar.byId.size + ' 条');
                }
            }
            docs.push(...batch);
        }
        return docs;
    };
    const docs = collect();
    if (docs.length === 0)
        return emptyStore('@restregular/dsh-memory', logger, 'jsonl 为空');
    return makeTextStore('@restregular/dsh-memory', docs, logger, { reload: collect, refreshMs });
}
/* ── dsh-memledger(只读历史决策台账)─────────────────────────
 * dsh-memledger 在工作区 `docs/` 下维护派生导出 `docs/记忆导出.jsonl`。
 * 每行一条 `{ id, title, text, status, type, evidenceGrade, anchor, date, why, signals }`,
 * 其中 `text` 已包含 id/status/title/anchor/why 的自包含片段；已被取代的条目在导出
 * 前就已折叠，行号锚点已剥离，疑似凭据也已中和。这里只读该导出，不写原台账。 */
/** dsh-memledger 的只读召回导出路径(默认在工作区 docs/ 下)。 */
export function memledgerExportPath(cwd) {
    return path.join(cwd || process.cwd(), 'docs', '记忆导出.jsonl');
}
/** 当前工作区是否存在 dsh-memledger 的只读召回导出。 */
export function hasMemledgerExport(cwd) {
    return isFile(memledgerExportPath(cwd));
}
/** dsh-memledger:读取 `docs/记忆导出.jsonl`(只读)。 */
export function openMemledgerSource(logger, refreshMs = 0, cwd) {
    const file = memledgerExportPath(cwd);
    if (!isFile(file))
        return emptyStore('dsh-memledger', logger, '未找到 docs/记忆导出.jsonl');
    const collect = () => readJsonlDocs(file, 'docs/记忆导出.jsonl', 'memledger');
    const docs = collect();
    if (docs.length === 0)
        return emptyStore('dsh-memledger', logger, '记忆导出为空');
    return makeTextStore('dsh-memledger', docs, logger, { reload: collect, refreshMs });
}
