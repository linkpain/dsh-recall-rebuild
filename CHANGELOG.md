# Changelog

本项目的所有重要改动都记在这里。格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/),版本号遵循 [语义化版本](https://semver.org/lang/zh-CN/)。

> v0.1.25 之前的条目是从 README 的 Roadmap 回填的 —— 那份列表本身就是最完整的变更记录。

## [Unreleased]

## [0.1.26] - 2026-11-30

这一版全部来自对本机真实运行数据的复盘:72 轮日志、325 条巩固记忆、255 条联想边。核心是**修一个把功能打没了的回退**。

### Fixed

- **注入率从 93% 掉到 15% 的回退**。v0.1.25 把重建移出 `agent/pre-step` 改成下一轮预取,同时把 `timeoutMs` 从 8000 降到 2800 —— 而后台重建实测 p50 **6.4s**、p10 4.9s,41 次重建 100% 超时,缓存永远写不进去,于是每轮都在 miss。现在:
  - `rebuild.timeoutMs` 默认 2800 → **8000**;
  - 新增 `rebuild.prefetchFallback`(默认 `true`):预取未命中时**当轮阻塞补做一次重建**,而不是直接跳过注入;
  - 预取缓存 TTL 10 → **30 分钟**(实测相邻两轮间隔 p50 9.1 分钟、p90 55.6 分钟,10 分钟窗口过窄);
  - 新增「近似命中」:相邻两轮的记忆 id 集合只有 35% 完全相同、Jaccard 中位 0.67,严格按 id 精确匹配的理论上限就是 35%。现在 id 集合 Jaccard ≥ 0.2 且 20 分钟内的条目也算命中,同时仍会补排一次精确键。
  这两个门槛是拿 76 轮真实日志回放标定的:按旧参数(0.3 / 10 分钟)精确 31.6% + 近似 7.9%,还有 60.5% 的轮次要回落到阻塞重建;放宽到 0.2 / 20 分钟是精确 31.6% + 近似 21.1%,只剩 47.4% 阻塞。再往下(0.15 / 30 分钟)只多 2.6 个百分点,却会把「只有边缘几条重合」的旧重建也判成命中 —— 那种回忆讲的是上一个话题。
- **`rebuild.enabled=false` 的语义与文档相反**。原实现是 `if (!store.ok || !cfg.rebuild.enabled) return decision;` —— 整段 pre-step 直接返回,连检索、巩固碎片累积、日志全都停掉,插件静默成空气。现在只跳过 LLM 重建,注入检索到的**原文碎片**,巩固照常累积。
- **检索 query 被工具输出污染**(实测 28% 的轮次)。`buildRecallQuery` 原来只剔除本插件与 `plugin:memory` 的注入,对 `[tool/result]`、`[event/...]`、`[dsh-...]` 这类 checkpoint/工具事件毫无过滤,等于拿工具输出当检索词。现在这些前缀直接丢弃,并且空白 query 不再触发检索。
- **超时不再把已经生成的文字扔掉**。`streamText` 改成边收边写进外部 sink,被 abort 时抢救已生成的部分;不足 60 字才判定为「没写完什么」,否则照常注入并标记 `partial`。线上 44 次阻塞重建里有 11 次(25%)正好落在 8 秒档,那些轮次原本是「白等 8 秒 + 什么都拿不到」。
- **注入被截断**(旧默认 600 字时 32% 的注入正好卡在上限)。`rebuild.maxOutputChars` 600 → **800**,并在 prompt 里要求「碎片讲同一件事就合并成一处说」;`RebuildResult` 增加 `truncated` 标志,日志据此可统计真实截断率。

### Changed

- **置信度不再饱和**。`TOUCH_CONFIDENCE_GAIN` 0.05 → **0.02**。旧值下一条 0.85 的记忆命中 2 次就顶到 0.95,生产库 325 条里 241 条(74%)卡在上限,置信度作为「稳定性信号」完全失去分辨力,遗忘/唤醒机制随之失效。
- **同主题碎片合并**:新增 `topicPrefix` / `sharedPrefix` / `mergePrefixClusters`。生产库 99 条记忆只共享 7 个前缀(「用户倾向」25、「用户维护」19…),而 2-gram Jaccard ≥ 0.6 的只有 16 对 —— 问题是「每条都太薄」,不是重复。聚类会在相似度之外按「剥掉模板词后的话题前缀」做二次合并,同时避免把「倾向早睡」和「倾向咖啡因敏感」揉成一条。
- **跨轮语义补边**:新增 `pickSemanticLinks` + `addWeightedLinks`,新记忆与已有记忆语义相近时连边,边权取相似度(而非恒 1),`consolidate.semanticLinkThreshold` 默认 0.2、`semanticLinkMax` 默认 3。原来生产链路的边只在「同轮巩固」内产生,325 条里 150 条是孤立节点。
- **容量淘汰按价值而非年龄**:`sea.maxNodes` 超限时不再丢最老的,改按 `keepScore = 置信度 × 命中次数 × 新鲜度(90 天半衰)× 状态系数` 淘汰最低分。
- **巩固节奏**:`consolidate.minFragments` 20 → **40**、`minIntervalMs` 6h → **8h**。实测 114 条/天,按此速度约 8 天就会撞上 `sea.maxNodes` 默认的 1200。

### Added

- 日志新增 `rebuiltFrom: 'raw'`、`truncated` / `partial` 字段与 `stats.truncated` / `stats.partial` 计数。`partial` 记的是「超时抢救出的半截结果」——它和 `truncated`(超长被截)是两件事,混在一起就分不清「模型话多」还是「模型没说完」。
- 预取未命中的跳过原因改为可区分「降级重建」与「按配置跳过」,并带上**上轮预取失败原因**:`rebuildMemory` 新增第 7 个可选参数 `diag`,填 `'noroute' | 'empty' | 'timeout' | 'error'`;`recall.ts` 用 `takePrefetchFailure(key)` 取出并写进跳过日志。以前 401 条日志里只知道「没命中」,分不清是模型超时还是没配模型。
- `confidenceStats()` + 巩固结束时**置信度饱和告警**:顶格(≥0.95)条目占比超过 `SATURATION_MAX_RATIO`(30%)就打 warn,并提示检查 `TOUCH_CONFIDENCE_GAIN` 是否又被调大。只告警不改分 —— 悄悄压分会让可信度失去可追溯性。中位数在偶数个条目时取中间两数均值,否则像 `[0.4,0.5,0.95,0.95]` 这种双峰会被 `sorted[n/2]` 报成 0.95。
- `test:eval` 新增 **query 污染回归**:把 `[dsh-mnemon:delegated review] Bounded completed checkpoint ...` 拼到真实用户消息前面,断言噪声不进 query、召回率不退化(干净 80.0% → 混入 80.0%)。
- `verify.mjs` 新增休眠与置信度的双维度断言:`dormant` 条目命中 3 次以上不再休眠、高置信条目与 `touchCount` 无关永不休眠 —— 遗忘必须同时看「置信度」和「用过几次」,只看任何一个都会误伤。
- 本文件 `CHANGELOG.md`。

## [0.1.25]

### Changed

- 性能与延迟:识海原始层连线改扁平稀疏余弦,1200 条 **8.0s → 0.24s**;重建移出 `agent/pre-step` 改下一轮预取,`timeoutMs` 8000 → 2800。

### Fixed

- 修原始层「先取最老 N 条再挑最新」的双截断。

> 注:本条改动引入了 v0.1.26 修复的注入率回退 —— 2800ms 的超时不足以完成一次重建。

## [0.1.24]

### Changed

- 识海 17 源配色分组(11 类 → 22 类,按色族区分,图例只显示前 7 类、其余合并)。

## [0.1.23]

### Fixed

- 修 3D 模式在真实宿主里首帧抛 `ReferenceError: FISSURE is not defined`(渲染器漏 import,静态检查与 2D 截图都发现不了);verify 增加「模块导入完整性」守卫。

## [0.1.22]

### Added

- 3D 参数面板(厚度三档 / 闲置自转 / 透视强度,即时生效并落盘)。

## [0.1.21]

### Added

- 记忆识海 3D 模式:同一套 (u,v) 只加一个 z,轨道相机 + 500ms 飞入纵深 + 记住模式与相机角度 + 按帧耗时自动降级。

## [0.1.19 / 0.1.21 之间,版本号未在 Roadmap 标注]

### Added

- 稠密向量通道:读上游插件自己算好的 `.vec` 边车做邻居扩展;不引入模型、不联网、零依赖。

## [0.1.19]

### Added

- 记忆识海双数据源(原始 / 巩固一键切)+ `MemoryStore.list()` 枚举原语 + 原始层连线现算。

## [0.1.17]

### Fixed

- 修正记忆识海面板的槽位注册顺序。

## [0.1.16]

### Added

- 记忆识海可视化:侧边栏面板把巩固层投影成深空点云,皮层随密度自然浮现。

## [0.1.15]

### Changed

- 通用源检索质量对齐 prime:14 个源从「命中词数 × 长度归一化」改走统一出口 `rankDocHits`(词元覆盖 / 单字覆盖 / 字符 n-gram 余弦三路 → RRF → 语义精排 → 时效衰减),recall@5 **47.5% → 70.0%**;`palace` 与 `dsh-memory` 也补齐同一出口。评测闸门 0.45 → 0.65。

## [0.1.14]

### Fixed

- 召回查询不再被本插件自己的注入回流污染;通用源定时重读;日志按天保留。

## [0.1.13]

### Added

- 主流记忆源 adapter,一次覆盖 17 个插件 + 多库融合;`dsh-auto-memory` adapter(纯 Markdown 单文件 + frontmatter,墓碑/禁用/过期过滤)。

## [0.1.12]

### Changed

- 注入改为追加在批次末尾(旧实现切碎提示词缓存前缀)。

## [0.1.11]

### Fixed

- 联想边按簇连边,并支持重复观察累加边权。

## [0.1.10]

### Fixed

- 联想扩散从不触发:生产边权恒为 1,而扩散门槛取 2。

## [0.1.9]

### Added

- 遗忘可逆:dormant 双向唤醒 + 命中抬升置信度。
- 改口覆盖(supersede)+ 联想边半衰期衰减与两跳扩散 + 重复观察强化。

## [0.1.8]

### Added

- 语义召回通道(字符 n-gram 余弦 + 精排),recall@5 **62.5% → 70.0%**。

## [0.1.7]

### Added

- 中文检索修复:二元组分词 + 五路 RRF 融合,recall@5 **0% → 70.0%**。
- 时效衰减(半衰期 30 天)+ 跨轮去重(30 分钟窗口)。
- CI:typecheck + 运行时验证 + 召回评测闸门(Node 22/24 矩阵)。

### Fixed

- 遗忘真正生效;命中落盘批量化。

## [0.1.6]

### Added

- 巩固层交互命令(list / now / edit / forget)。

## [0.1.5]

### Added

- 睡眠巩固 / 联想扩散:聚类 → LLM 抽象 → 联想 → 遗忘。

## [0.1.4]

### Added

- 重建质量可观测:每轮 JSONL 日志 + stats。

## [0.1.3]

### Added

- IM 用户级命名空间隔离(跨 QQ/微信的同一人记忆共享)。

[Unreleased]: https://github.com/linkpain/dsh-recall-rebuild/compare/v0.1.26...HEAD
[0.1.26]: https://github.com/linkpain/dsh-recall-rebuild/compare/v0.1.25...v0.1.26
[0.1.25]: https://github.com/linkpain/dsh-recall-rebuild/releases/tag/v0.1.25