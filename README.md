# dsh-recall-rebuild

[![npm](https://img.shields.io/npm/v/dsh-recall-rebuild)](https://www.npmjs.com/package/dsh-recall-rebuild)
[![CI](https://github.com/linkpain/dsh-recall-rebuild/actions/workflows/ci.yml/badge.svg)](https://github.com/linkpain/dsh-recall-rebuild/actions/workflows/ci.yml)
[![Node.js](https://img.shields.io/badge/Node.js-%E2%89%A522.16.0-339933)](https://nodejs.org/)
[![MIT](https://img.shields.io/github/license/linkpain/dsh-recall-rebuild)](https://github.com/linkpain/dsh-recall-rebuild/blob/main/LICENSE)

**DeepSeek Harness 的回忆增强插件**。它从已有记忆库里找出和当前对话相关的片段，交给模型整理成上下文。你可以在「记忆识海」中搜索一条记忆、追踪它的联想，或回放它和其他记忆一起积累的过程。

[安装](#安装) · [四种视图](#记忆识海) · [记忆源](#支持的记忆源) · [配置](#配置项) · [命令](#管理长期记忆) · [常见问题](#常见问题) · [English](#english-overview)

[![四种视图的成长对比。每一行依次显示 5、80、260、651 条记忆，四行分别为 2D、3D、星云和人脑模拟](https://raw.githubusercontent.com/linkpain/dsh-recall-rebuild/v0.1.42/docs/images/memory-sea-growth.png)](https://raw.githubusercontent.com/linkpain/dsh-recall-rebuild/v0.1.42/docs/images/memory-sea-growth.png)

*从左往右看，同一批模拟记忆从 5 条增加到 80、260、651 条。点击图片可查看原图。*

## 安装

需要 DeepSeek Harness `>=0.1.0-rc.2`、Node.js `>=22.16.0`，以及至少一个已有数据的[记忆源](#支持的记忆源)。原插件继续负责记录对话，本插件以只读方式访问它的记忆库。

以下命令将插件安装到桌面配置。使用其他配置时，将 `desktop` 换成对应的 profile 名称。

```bash
dsh plugin --profile desktop add dsh-recall-rebuild
```

1. 完全退出并重新打开 DSH。在侧边栏进入 **记忆识海**，先看「原始记忆」。
2. 搜索一个你记得提过的关键词。悬停查看内容，点击节点突出与它相连的记忆。
3. 点击右下角的 **回放**。将时间轴拖回最左端可以重新从空白开始，拖到最右端显示全部已载入的记忆。

若面板为空，在支持斜杠命令的界面输入 `/recall-rebuild sources`，核对插件检测到了哪些记忆库。新安装时「巩固记忆」可能还没有内容。

## 记忆识海

四种视图共享当前数据源、搜索词和回放进度。下方截图来自 v0.1.42 的实际界面，使用同一批 **651 条模拟记忆和 1,266 条联想**。点击任一截图可查看大图。

| 2D · 查看分布 | 3D · 观察前后层次 |
| --- | --- |
| [![2D 以颜色区分记忆类型，显示当前节点之间的联想](https://raw.githubusercontent.com/linkpain/dsh-recall-rebuild/v0.1.42/docs/images/memory-sea.png)](https://raw.githubusercontent.com/linkpain/dsh-recall-rebuild/v0.1.42/docs/images/memory-sea.png) | [![3D 在相同布局上增加纵深，近处节点更亮](https://raw.githubusercontent.com/linkpain/dsh-recall-rebuild/v0.1.42/docs/images/memory-sea-3d.png)](https://raw.githubusercontent.com/linkpain/dsh-recall-rebuild/v0.1.42/docs/images/memory-sea-3d.png) |
| 保留原来的平面布局。颜色区分类型，大小和亮度反映置信度、联想强度及状态。 | 沿用原有的空间采样算法。旋转时可看出远近，光点会沿已有联想移动。 |
| **星云 · 看星系逐渐形成** | **人脑模拟 · 看神经枝杈生长** |
| [![星云中的明亮星核、旋臂和星尘](https://raw.githubusercontent.com/linkpain/dsh-recall-rebuild/v0.1.42/docs/images/memory-sea-nebula.png)](https://raw.githubusercontent.com/linkpain/dsh-recall-rebuild/v0.1.42/docs/images/memory-sea-nebula.png) | [![人脑模拟中真实记忆周围的短枝逐渐形成脑形](https://raw.githubusercontent.com/linkpain/dsh-recall-rebuild/v0.1.42/docs/images/memory-sea-brain.png)](https://raw.githubusercontent.com/linkpain/dsh-recall-rebuild/v0.1.42/docs/images/memory-sea-brain.png) |
| 先出现零散星点，再形成星团、星核、旋臂和星尘。可切换旋转方向及 0.5×、1×、2× 三档速度。 | 每条记忆在自己的位置长出短枝。画布没有预绘的脑壳，回放倒退时，对应枝杈也随记忆消失。 |

### 读懂这张图

- **可点击的亮点**对应一条记忆。回放时，早先出现的节点保留空间坐标。没有记忆时，画布上没有星点、连线或脑形轮廓。
- **原始记忆**直接来自底层记忆库。插件按文本相似度计算候选连线，默认每条记录选取最强的 3 个候选，再合并重复的边。
- **巩固记忆**是从片段中整理出的稳定事实、行为模式、偏好、关系和情绪。连线来自巩固层保存的联想，权重会随时间衰减。
- **星尘、树突和脉冲**是视觉效果。相邻的点未必语义相近，脉冲也不表示模型刚刚调用过这条记忆。判断关联时请选中节点，结合卡片和连线查看。

### 视角与回放

| 操作 | 效果 |
| --- | --- |
| 拖动、滚轮、回正 | 3D、星云和人脑模拟支持旋转、缩放和恢复默认视角 |
| 打开齿轮 | 3D 和人脑模拟可调厚度、闲置自转和透视强度，分别保存设置。星云单独保存转速、方向和视角 |
| 拖动时间轴 | 按当前数据集的创建时间筛选。回放开始时会短暂停在起点，方便看清最初几条记忆 |
| 切换原始与巩固记忆 | 载入另一组记录，清除选择和搜索，回到该数据源的完整时间范围 |

默认最多显示 1,200 条。超过上限时，原始层保留较新的记录，巩固层按置信度、命中次数和新鲜度选取。回放只覆盖本次载入的数据，不会恢复已经删除的记录。

## 工作原理

假设你在几次对话中分别提过「我喜欢冰美式」和「最近开始少喝糖」。下次问「今天点什么咖啡」时，插件会检索相关片段，让模型在当前问题下整理这两条偏好。具体回复仍由 DSH 的对话模型生成。

1. **检索**。在 `agent/pre-step` 阶段读取最近的消息，排除先前注入的回忆。默认的 `source: auto` 会同时检索探测到的记忆库，按倒数排名融合（RRF）合并结果并去重。中文检索使用字符二元组等多种匹配方式。
2. **筛选**。按已识别的用户归属过滤候选，结合当前话题、时效和近期注入情况选择片段。命中的巩固记忆可以带出一跳或两跳联想。
3. **重建与注入**。默认开启后台预取。预取命中时直接使用已整理的片段，未命中时先注入本轮检索到的原文，并在后台准备重建结果。注入位于消息批次末尾，默认附带来源 ID。
4. **睡眠巩固**。将检索命中的碎片分组，交给模型提炼长期记忆。重复观察可以强化旧记忆，改口可以替代旧表述。长期未命中的记忆可能休眠，之后仍可唤醒。巩固数据保存在插件自己的目录中。

模型重建和巩固会使用 DSH 配置的模型额度。需要直接核对原文时，可以设置 `rebuild.enabled: false`。此时仍会检索和注入原文，巩固有独立开关。

## 支持的记忆源

内置 18 种适配器。可用顶层 `source` 指定一个 ID，例如 `prime`。面板的 `sea.source` 则决定打开时先看原始记录还是巩固结果。

<details>
<summary>查看 18 种记忆源、存储格式和探测路径</summary>

| id | 对应插件 | 存储形态 | 探测路径 |
| --- | --- | --- | --- |
| `prime` | dsh-prime-memory | SQLite FTS5 | `$dataDir` / `$DSH_HOME/memory` 下的 `memory.db`、`prime.db` |
| `loci` | dsh-loci | SQLite | `$DSH_HOME/memory/loci/memory.db` |
| `living` | dsh-living-memory | SQLite | `$MEMORY_DB_PATH` 或 `$DSH_HOME/dsh-living-memory/memory.sqlite3` |
| `ltm` | @tr1v3r/dsh-ltm | SQLite | `<cwd>/memory/ltm.db`、`$DSH_HOME/memory/ltm.db`、`$DSH_HOME/storages/ltm.db` |
| `nebula` | dsh-memory-nebula | SQLite | `<cwd>/.dsh-meow/memory.db`、`$DSH_HOME/.dsh-meow/memory.db` |
| `dsh-memory-sqlite` | dsh-memory / 同类 SQLite 变体 | SQLite | `<cwd>/memory/memory.db`、`$DSH_HOME/memory/memory.db` |
| `lingshu` | @furongjun1999/dsh-memory(灵枢) | Markdown 节点 | `$MDCG_DATA_ROOT` 或 `$DSH_HOME/.dsh-memory/data/mdcg` |
| `mnemon` | dsh-mnemon | Markdown | `~/.mnemon/runtime`(`MEMORY.md`/`USER.md`)与 `~/.mnemon/documents` |
| `palace` | dsh-memory-palace | Markdown | `~/.deepseek-harness/MEMORY.md`、`<cwd>/.deepseek-harness/MEMORY.md` |
| `jipika` | @jipika/dsh-memory | Markdown 分片 | `$DSH_HOME/memory/topics/*.md` |
| `hub` | dsh-memory-hub | Markdown | `$DSH_HOME/memory-hub/{knowledge,records}` |
| `longterm` | dsh-longterm-memory | Markdown vault | `$DSH_LONGTERM_VAULT`、`$DSH_HOME/longterm-memory`、`<cwd>/.dsh-longterm-memory` |
| `dsh-memory` | @max-null/dsh-memory | JSON | `$DSH_HOME/storages/memory.json`、`<cwd>/.dsh/storages/memory.json` |
| `memory-engine` | dsh-memory-engine / @wilshi/dsh-memory-engine | JSON | `$DSH_HOME/memory-engine/memories.json` |
| `tiers` | dsh-memory-tiers | JSON 分层 | `$DSH_HOME/storages/memory/`(`L1/L2/L3/DL1/DL2/DL3.json`) |
| `memory-vector` | @restregular/dsh-memory | JSONL | `<storeDir>/{global.jsonl,projects/*.jsonl}`（默认目录为启动目录下的 `.dsh-memory`）。同名 `.vec` 边车里的稠密向量一并读取 |
| `gate` | dsh-memory-gate | SQLite | `$DSH_HOME/memory/cbdc.sqlite`，表 `claims`，过滤 `superseded`/`tombstoned` |
| `auto-memory` | dsh-auto-memory | Markdown 单文件 | `$DSH_HOME/memory/_user/`、`$DSH_HOME/memory/--<slug>--/` 下的 `*.md` |

`$DSH_HOME` 默认为 `~/.dsh`，`<cwd>` 表示 DSH 的启动目录。大部分记忆源在内存中检索，数据量较大时重新读取会增加耗时。可用 `sourceRefreshMs` 调整刷新间隔。

</details>

## 管理长期记忆

以下命令依赖宿主的命令服务。管理操作仅影响本插件维护的巩固层。

| 命令 | 用途 |
| --- | --- |
| `/recall-rebuild sources` | 查看探测结果和当前使用的记忆源 |
| `/recall-rebuild list [--all]` | 查看长期记忆的 ID、类型、置信度和状态 |
| `/recall-rebuild now` | 立即尝试巩固待处理的碎片 |
| `/recall-rebuild edit <id> <新内容>` | 修正一条长期记忆并恢复为活跃状态 |
| `/recall-rebuild forget <id>` | 删除一条长期记忆及其联想。原始记录仍保留在来源库中 |
| `/recall-rebuild normalize` | 按现有证据重算巩固记忆的置信度与命中次数 |
| `/recall-rebuild help` | 查看命令帮助 |

### 多人会话与数据范围

在 `auto` 或 `strict` 模式下，已识别的 IM 用户只能查看和修改自己的巩固条目。`--all` 不扩大权限。`now`、`normalize` 是全局操作，供桌面管理或关闭隔离的场景使用。

原始记录的归属依赖桥接消息和本地索引。`auto` 可能让用户看到尚未确定归属的原文。`strict` 需要已有的归属索引。无法识别身份时会按桌面对话处理。多人共用且内容敏感时，请为不同用户分开底层记忆库和插件数据目录。

## 配置项

打开 **设置 → 回忆重建** 可查看累计统计、调整常用选项或还原改动。保存后会写入 `$DSH_HOME/recall-rebuild/override.json`，重启 DSH 后生效。页面中标为「已覆盖」的选项优先于宿主配置。

安装时插件会自动注册。需要调整更多选项时，在当前 profile 的 `cordis.patch.yml` 中按已有 ID 配置，避免重复插入同一个插件。下面的例子让识海首次打开时使用 3D，同时保留默认的原文回退策略。

```yaml
- id: recall-rebuild
  name: dsh-recall-rebuild
  config:
    enabled: true
    source: auto
    rebuild:
      prefetch: true
      prefetchFallbackMode: raw
    sea:
      source: raw
      view: 3d
      depth: 0.6
      maxNodes: 1200
```

### 识海显示选项

| 配置 | 默认值 | 作用 |
| --- | --- | --- |
| `sea.enabled` | `true` | 启用识海面板路由 |
| `sea.source` | `raw` | `raw` 显示原始记忆，`consolidated` 显示巩固记忆 |
| `sea.view` | `2d` | 配置接受 `2d`、`3d`、`nebula`。人脑模拟可在面板选择，也可用 `?view=brain` 打开 |
| `sea.maxNodes` | `1200` | 画布上限为 50 到 3,000 条。修改此项不会删除存储中的记忆 |
| `sea.rawLinkThreshold` | `0.12` | 原始记忆的字符 n-gram 余弦相似度门槛，调高后连线会减少 |
| `sea.depth` | `0.6` | 3D 和人脑模拟的厚宽比。面板提供 0.42、0.60、0.85 三档 |
| `sea.perspective` | `soft` | `soft` 为温和透视，`strong` 加强近大远小的效果 |
| `sea.fissure` | `true` | 控制左右半球之间的间隙 |
| `sea.autoRotate` | `false` | 3D 和人脑模拟的初始闲置自转开关。星云默认逆时针自转，1× 时每 150 秒转一圈 |

视图、相机和显示选项会在浏览器本地保存。调整配置后若仍看到上一次的视角，可使用「回正」并在齿轮中调整选项。

<details>
<summary>检索、重建与注入参数</summary>

| 配置 | 默认值 | 作用 |
| --- | --- | --- |
| `enabled` | `true` | 插件总开关 |
| `dataDir` | 空 | 记忆库目录，默认使用 `$DSH_HOME/memory`。其他来源的探测路径见记忆源表 |
| `source` | `auto` | 合并可用来源，或填一个来源 ID |
| `sourceRefreshMs` | `60000` | 通用源按需重读间隔，单位为毫秒。设为 0 仅在打开时读取，prime 实时查库 |
| `query.tailMessages` | `8` | 用于生成查询的最近消息数 |
| `query.maxChars` | `1200` | 查询字符上限 |
| `rebuild.enabled` | `true` | 使用模型整理片段，关闭后直接注入检索原文 |
| `rebuild.maxResults` | `5` | 每轮检索条数 |
| `rebuild.maxMemoryChars` | `400` | 单条记忆进入重建提示词的字符上限 |
| `rebuild.maxTotalChars` | `2000` | 所有输入记忆的字符上限 |
| `rebuild.maxOutputChars` | `800` | 重建片段的字符上限 |
| `rebuild.temperature` | `0.7` | 重建采样温度 |
| `rebuild.maxTokens` | `1024` | 重建输出的 token 上限 |
| `rebuild.timeoutMs` | `8000` | 一次重建的总超时，单位为毫秒 |
| `rebuild.ttfbTimeoutMs` | `4000` | 等待首字的毫秒数，包含在总超时中 |
| `rebuild.prefetch` | `true` | 在后台提前生成重建片段 |
| `rebuild.prefetchFallbackMode` | `raw` | 未命中预取时，`raw` 注入原文，`wait` 等待重建，`skip` 跳过本轮注入 |
| `rebuild.prefetchFallbackTimeoutMs` | `3500` | `wait` 模式下本轮可等的毫秒数。设为 0 只受重建总超时约束 |
| `inject.strategy` | `replace` | 同一批次重试时替换本插件已有注入，`append` 始终追加 |
| `inject.maxChars` | `1200` | 单次注入的字符上限 |
| `inject.includeSources` | `true` | 附带记忆来源 ID |

</details>

<details>
<summary>睡眠巩固与联想参数</summary>

下表的键均位于 `consolidate` 下。默认每小时检查一次，在距上次巩固满 8 小时后，积累 40 条片段或最早的片段等待 12 小时即可触发。手动执行 `now` 可以提前处理已有片段。

| 键 | 默认值 | 作用 |
| --- | --- | --- |
| `enabled` | `true` | 启用睡眠巩固 |
| `dir` | 空 | 默认目录为 `$DSH_HOME/recall-rebuild/consolidated` |
| `minFragments` | `40` | 触发巩固的待处理片段数 |
| `minIntervalMs` | `28800000` | 两轮自动巩固的最短间隔 |
| `pendingMaxAgeMs` | `43200000` | 最老片段达到该时长时放宽数量限制。设为 0 关闭此条件 |
| `checkIntervalMs` | `3600000` | 检查间隔 |
| `maxFragmentsPerRun` | `50` | 单轮处理的片段上限 |
| `clusterThreshold` | `0.25` | 同主题聚类相似度门槛 |
| `maxCluster` | `8` | 单簇片段数上限 |
| `mergePrefixMin` | `2` | 合并同话题前缀簇的数量门槛。设为 0 关闭合并 |
| `semanticLinkThreshold` | `0.2` | 跨轮创建联想的相似度门槛。设为 0 关闭跨轮补边 |
| `semanticLinkMax` | `3` | 每条新记忆最多增加的跨轮联想数 |
| `maxOutputChars` | `400` | 单条巩固结果的字符上限 |
| `temperature` | `0.4` | 巩固采样温度 |
| `maxTokens` | `1024` | 模型输出的 token 上限 |
| `timeoutMs` | `20000` | 处理单簇的超时，单位为毫秒 |
| `confidenceThreshold` | `0.4` | 休眠计算的置信度基准 |
| `dormantDays` | `30` | 未命中的基准天数。置信度较高的记忆会保持活跃更久 |
| `reviveSimilarity` | `0.15` | 重新提起时唤醒休眠记忆的相似度门槛 |
| `activeMinSimilarity` | `0.2` | 选取与当前话题相关的活跃记忆。设为 0 关闭此过滤 |
| `maxEntries` | `1200` | 巩固层存储上限，允许 100 到 3,000 条。超限会淘汰低分条目及其联想 |
| `supersedeThreshold` | `0.6` | 判断新表述是否替代旧表述的相似度门槛 |
| `reinforceThreshold` | `0.85` | 判断重复观察并强化已有记忆的相似度门槛 |

</details>

<details>
<summary>用户归属、统计和命令参数</summary>

| 配置 | 默认值 | 作用 |
| --- | --- | --- |
| `user.isolation` | `auto` | `auto` 排除已归属其他人的原文，`strict` 仅用已归属本人的原文，`off` 关闭隔离 |
| `user.isolationDir` | 空 | 默认目录为 `$DSH_HOME/recall-rebuild/namespaces` |
| `user.sourceTagPattern` | 空 | 自定义桥接消息的身份识别正则，需包含用户 ID 捕获组 |
| `observability.logEnabled` | `false` | 按天写入逐轮审计日志 |
| `observability.logDir` | 空 | 默认目录为 `$DSH_HOME/recall-rebuild/logs` |
| `observability.includeFragments` | `false` | 将原始片段写入审计日志，可能包含对话隐私 |
| `observability.statsEnabled` | `true` | 将累计统计写入 `stats.json` |
| `observability.retainDays` | `30` | 每日日志保留天数。设为 0 不自动清理 |
| `commands.enabled` | `true` | 注册管理命令 |
| `commands.name` | `recall-rebuild` | 命令名，不包含开头的斜杠 |

</details>

## 常见问题

**设置和侧边栏里找不到插件怎么办？**

确认安装目标和当前运行的 profile 一致，然后完全退出并重启 DSH。使用本地源码时，检查插件目录中是否有 `lib/client.js`、`ui/` 和 `dist/`。只有服务端的部署仍可使用召回功能。

**原始记忆里有内容，巩固记忆里却是空的？**

巩固需要先积累检索命中的片段。可以在桌面端运行 `/recall-rebuild now` 查看是否有待处理的片段，然后用 `/recall-rebuild list` 确认结果。回到识海，切换一次数据源即可重新读取。

**为什么回放按钮没有反应？**

面板需要至少两个不同的有效创建时间才能回放。只有一条记忆、全部记录时间相同或来源没有提供时间时，仍可查看当前视图。

**如何区分检索命中、重建成功和注入？**

打开「设置 → 回忆重建」查看累计统计。检索命中表示找到了候选，重建成功表示实际采用了模型整理的完整结果。回退到原文也能完成注入。累计数据跨重启保留，升级不会重新计算历史数据。

**记忆内容不准确时该怎么处理？**

先查看原始记录与巩固条目，确认问题出在哪一层。模型可能曲解片段，依靠文字相似度判断改口也可能把两个并存的偏好合并。用 `edit` 修正巩固条目。原始内容需要在来源插件中修正。

## 开发与验证

在仓库根目录运行以下命令。示例服务仅监听本机，使用合成数据，无需连接真实记忆库。

```bash
npm ci
npm run typecheck
npm run test:all
node scripts/serve-sea-demo.mjs 8791 651
```

在浏览器打开 `http://127.0.0.1:8791/recall-rebuild/sea/`。可在路径后加 `?view=brain` 查看人脑模拟，或用 `?view=nebula&nebSpeed=2&nebSpin=cw` 查看顺时针双倍速星云。

| 验证目标 | 命令 |
| --- | --- |
| 构建并验证运行时 | `npm test` |
| 隔离环境中的 18 种记忆源 | `npm run test:sources` |
| 中文检索和巩固行为 | `npm run test:eval`、`npm run test:consolidate` |
| 四种视图、路由及参数 | `node scripts/verify-sea.mjs` |
| 用户隔离、并发、缓存与计数 | `node scripts/verify-lifecycle.mjs` |
| 检查 npm 包文件 | `npm pack --dry-run` |

v0.1.42 在仓库的 40 条中文测试样本中，prime、通用源、palace 和 dsh-memory 的 recall@5 均为 70%。这组结果用于回归测试，实际命中率随语料和提问方式而变。

`ui/` 使用浏览器原生 ES 模块和 Canvas 2D。修改 TypeScript 后需重新构建并提交 `dist/`，供直接从仓库安装的宿主加载。新增数据源时，在 `src/sources/registry.ts` 注册适配器并补充对应测试。

[更新日志](https://github.com/linkpain/dsh-recall-rebuild/blob/main/CHANGELOG.md) · [反馈问题](https://github.com/linkpain/dsh-recall-rebuild/issues) · [MIT 许可证](https://github.com/linkpain/dsh-recall-rebuild/blob/main/LICENSE)

提交问题时请附上 DSH、Node.js 和插件版本、复现步骤及脱敏后的错误信息。请移除令牌、用户标识和私人记忆内容。

## English Overview

**dsh-recall-rebuild** adds contextual recall to DeepSeek Harness. It reads existing memory stores through 18 adapters, combines search results, and uses the configured model to consolidate related fragments. The plugin writes its own records separately and leaves the original stores unchanged.

Install it in the same profile as your memory plugin. This example uses the desktop profile. You need DSH 0.1.0-rc.2 or later and Node.js 22.16.0 or later.

```bash
dsh plugin --profile desktop add dsh-recall-rebuild
```

Restart DSH and open **Memory Sea** (记忆识海). Start with raw records, then switch to consolidated memories after the first consolidation run. Use search to highlight entries and select a node to inspect its connections.

[Compare all four views at 5, 80, 260 and 651 memories](https://raw.githubusercontent.com/linkpain/dsh-recall-rebuild/v0.1.42/docs/images/memory-sea-growth.png)

| View | What to look for |
| --- | --- |
| [2D](https://raw.githubusercontent.com/linkpain/dsh-recall-rebuild/v0.1.42/docs/images/memory-sea.png) | Colour identifies memory types. Selecting a point highlights its direct associations. |
| [3D](https://raw.githubusercontent.com/linkpain/dsh-recall-rebuild/v0.1.42/docs/images/memory-sea-3d.png) | Rotate the original layout to see depth and follow pulses along existing links. |
| [Nebula](https://raw.githubusercontent.com/linkpain/dsh-recall-rebuild/v0.1.42/docs/images/memory-sea-nebula.png) | Star clusters, a core, spiral arms and dust appear as memories accumulate. Adjust direction and speed independently. |
| [Brain Simulation](https://raw.githubusercontent.com/linkpain/dsh-recall-rebuild/v0.1.42/docs/images/memory-sea-brain.png) | Short branches grow around individual memories. The shape emerges without a pre-drawn shell. |

Drag the timeline all the way left to start with an empty canvas. Replay follows the creation times of the loaded records. Pulses are visual effects, and spatial proximity alone does not indicate a semantic relationship. The screenshots use synthetic data.

Run `/recall-rebuild sources` to check source detection. In a shared IM deployment, unassigned raw records may be visible in `auto` mode. Use separate stores and plugin data directories for users who require isolation.
