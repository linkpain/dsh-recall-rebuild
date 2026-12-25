# dsh-recall-rebuild

[![npm](https://img.shields.io/npm/v/dsh-recall-rebuild)](https://www.npmjs.com/package/dsh-recall-rebuild)
[![CI](https://github.com/linkpain/dsh-recall-rebuild/actions/workflows/ci.yml/badge.svg)](https://github.com/linkpain/dsh-recall-rebuild/actions/workflows/ci.yml)
[![Node.js](https://img.shields.io/badge/Node.js-%E2%89%A522.16.0-339933)](https://nodejs.org/)
[![MITNC-1.1](https://img.shields.io/badge/License-MITNC--1.1-red.svg)](https://github.com/linkpain/dsh-recall-rebuild/blob/main/LICENSE)

**DeepSeek Harness 的重建式回忆插件**，支持 18 种记忆源。当用户再次提起一件事，插件会从已有记忆库里找出相关片段，结合当下的问题，把散落在不同对话里的细节整理成一段回忆，交给对话模型参考。

[安装](#安装) · [回忆重建](#回忆重建) · [睡眠巩固](#睡眠巩固与联想扩散) · [验证效果](#如何验证重建效果) · [记忆识海](#记忆识海) · [记忆源](#支持的记忆源) · [配置](#配置项) · [命令](#管理长期记忆) · [常见问题](#常见问题) · [许可证](#许可证) · [English](#english-overview)

## 一次回忆是怎样发生的

> **用户这次问**　周六想再带豆包去湖边，还走上次那条路吗？

| 阶段 | 示意内容 |
| --- | --- |
| 原始记忆片段 | ① 豆包是我家的狗。<br>② 上次在湖边，露天音响一响，豆包就躲到了长椅下。<br>③ 后来绕到北岸，那边安静，它才肯出来跑。 |
| 插件重建的上下文 | 上回带家里的狗豆包去湖边，它一听到露天音响就躲到了长椅下。绕到安静的北岸后，它才肯出来跑。 |
| 模型回复示例 | 这次可以直接从北岸开始走。上回那边安静些，豆包也愿意跑。 |

这个虚构示例展示了重建成功时的效果。插件提供上次出行的细节，周六怎么走由对话模型建议。默认开启后台预取，**没有可复用的重建结果时，通常会先注入原文**。

| 功能 | 解决的问题 | 在哪里看 |
| --- | --- | --- |
| **回忆重建** | 当前对话需要哪些过往细节，怎样把它们连起来？ | 设置 → 回忆重建 → 运行统计 |
| **睡眠巩固** | 哪些观察值得长期保留，旧说法改了怎么办？ | `/recall-rebuild list` 和「巩固记忆」 |
| **记忆识海** | 一条记忆关联了什么，记忆怎样逐渐积累？ | 侧边栏 → 记忆识海 · [四种视图成长对比](https://raw.githubusercontent.com/linkpain/dsh-recall-rebuild/v0.1.42/docs/images/memory-sea-growth.png) |

## 安装

需要 DeepSeek Harness `>=0.1.0-rc.2`、Node.js `>=22.16.0`，以及至少一个已有数据的[记忆源](#支持的记忆源)。原插件继续负责记录对话，本插件以只读方式访问它的记忆库。

以下命令将插件安装到桌面配置。使用其他配置时，将 `desktop` 换成对应的 profile 名称。

```bash
dsh plugin --profile desktop add dsh-recall-rebuild
```

1. 完全退出并重启 DSH。在支持斜杠命令的界面输入 `/recall-rebuild sources`，确认至少探测到一个可读库。
2. 在 **设置 → 回忆重建** 记下当前统计。回到对话，问一个需要借助旧记录才能回答的问题，再看「有命中」「重建成功」和「注入成功」的变化。[三个数字分别代表什么？](#如何验证重建效果)
3. 在侧边栏打开 **记忆识海**，搜索刚才提到的关键词。先看「原始记忆」，完成一次巩固后再切换到「巩固记忆」，比较内容和联想。

对话中的回忆会自动触发，识海面板可以一直关闭。检索直接读取来源库，模型重建和巩固会使用 DSH 配置的模型额度。

## 回忆重建

### 工作原理

当本轮有新的用户消息时，插件在 `agent/pre-step` 阶段准备上下文。整个流程有两条路径，一条服务当前对话，另一条把本次找到的片段留给之后的巩固。

```mermaid
flowchart TD
    A["新消息与最近对话"] --> B["排除之前注入的回忆，构造查询"]
    B --> C["检索原始记忆库，融合多路结果"]
    C --> D["按用户归属过滤"]
    D -->|有可用片段| E["合并相关的长期记忆与联想"]
    D -->|没有可用片段| H["对话模型生成回复"]
    E --> F["使用预取结果、当轮重建或原文"]
    F -->|有可注入的内容| G["在消息批次末尾加入记忆上下文"]
    F -->|跳过本轮注入| H
    G --> H
    D -. 保留通过过滤的片段 .-> I["待巩固队列"]
    I --> J["按用户和主题聚类，提炼长期记忆"]
    J -. 后续对话 .-> E
```

**先找到相关的片段。** 插件先排除自己和能识别的其他记忆插件注入的内容，优先检索本轮问题。遇到简短指代或未命中时，可使用宿主传入的最近消息补充线索，默认最多取 8 条。`source: auto` 会同时查询探测到的记忆库，按各库的结果排名融合并去重。

**再决定哪些内容值得带进这次对话。** 通过用户归属过滤后，插件用这些片段匹配巩固记忆。默认最多取 5 条原始候选，启用巩固时通常还可补入 4 条直接相关的长期记忆和 1 条联想。合并排序会考虑时效，30 天后时效权重降到一半并保持这个下限。保留排在首位的候选后，其余近期用过的记忆会给新候选让位。

**最后重建并注入。** 插件调用 DSH 配置的默认模型，传入当前话题、片段内容以及可用的类型和场景信息。提示词要求合并重复描述，保留有依据的时间、人物关系和情绪。片段没有提到的日期、地点或情绪不应补写。生成文本仍可能出错，核对事实时可以查看原文和来源 ID。

<details>
<summary>查看上例对应的注入格式，以及和其他记忆插件共用时的行为</summary>

下面省略了宿主消息的外层结构，记忆 ID 为示例值。

```text
<reconstructed-memory>
上回带家里的狗豆包去湖边，它一听到露天音响就躲到了长椅下。绕到安静的北岸后，它才肯出来跑。
</reconstructed-memory>
(记忆依据: m01, m02, m03)
```

插件用 `source.kind = plugin:recall-rebuild` 标记消息，默认附带最多 8 个依据 ID。新注入追加在消息批次末尾，保留已有历史前缀，便于宿主复用提示词缓存。`inject.strategy: replace` 只在同一批次已有本插件的注入时原位替换，其他插件的消息保留。`append` 则始终追加。

原文回退和模型重建使用相同的外层标签。在设置页的「本次回忆详情」中可以查看本轮走了哪条路径。

</details>

### 怎么选择重建时机

默认配置先查预取缓存。命中就使用已有的重建片段，未命中时由 `rebuild.prefetchFallbackMode` 决定本轮行为。下面的设置都写在 `rebuild` 下。

| 你希望的效果 | 配置 | 本轮拿到的内容 |
| --- | --- | --- |
| 尽快回复，同时保留记忆依据 | `prefetch: true`、`prefetchFallbackMode: raw`（默认） | 未命中时先注入去重、分组和限长后的原文，后台同时重建 |
| 缓存未命中时也愿意短暂等待 | `prefetch: true`、`prefetchFallbackMode: wait` | 尝试当轮重建，默认最多等 3.5 秒，无可用结果时回退到原文 |
| 可以接受本轮没有回忆 | `prefetch: true`、`prefetchFallbackMode: skip` | 未命中时只安排后台重建，本轮跳过注入 |
| 每轮都按当前问题重新整理 | `prefetch: false` | 有可用候选时等待当轮重建，受首字和总超时限制 |
| 只使用检索原文 | `enabled: false` | 关闭生成式重建，保留检索和原文注入。睡眠巩固由 `consolidate.enabled` 单独控制 |

**预取怎样避免复用过时内容？** 插件按实例、agent 和用户隔离缓存。检索问题、送去重建的上下文、候选顺序与内容一致时，完整结果在 30 分钟内可以复用。先问「去湖边怎么走」，再问「湖边哪儿安静」，即便两轮都查到同一批记录，第二轮也会重新处理。增删候选同样会使旧结果失效。

这项调整会减少缓存命中。默认设置下，连续换问题时可能更常看到原文。如果更重视每轮都按新问题组织一段回忆，可选择当轮等待重建。

**为什么有时只看到半段回忆？** 默认从请求发出到首字最多等 4 秒，总超时为 8 秒，首字等待计入总时长。当轮重建超时且已有至少 60 个字符时，可以保留这部分文字。没有可用文本时，插件尝试注入原文。模型路由缺失也可能导致原文回退。

### 中文检索与多库融合

比如库里存的是「周末常去湖边遛狗」，这次只问「湖边」。整句中文可能被全文索引当成一个词元。插件会拆出「周末」「湖边」「遛狗」这样的相邻字符组合，让短查询也有机会找到长句。

- 检索时会为少量常用中文表达补充相关词，例如「单车」和「自行车」。扩展词的权重低于直接命中，插件保留原始问题供重建使用。
- `prime` 结合严格和宽松的全文检索、LIKE 覆盖度、单字覆盖及字符 n-gram 余弦相似度。通用源在内存中做词元、单字和字符片段匹配。
- 多路结果按倒数排名融合（RRF），再对靠前的候选做相似度重排。即使各库的打分尺度不同，也可以按候选在各自结果中的名次合并。
- 字符相似度对完全换说法的句子仍可能漏检。`memory-vector` 有兼容的 `.vec` 文件时，还可以使用来源插件已生成的向量扩展候选。插件本身无需单独部署向量模型。

## 睡眠巩固与联想扩散

**回忆重建整理的是这一次对话要用的上下文，睡眠巩固维护的是以后还能用到的长期记忆。** 例如，用户多次提起豆包对音响的反应，巩固层可以把这几次观察归到同一主题。之后再聊到遛狗时，相关条目就有机会随原始片段一起被召回。

1. **积累。** 检索命中并通过用户过滤的片段进入 `pending.json`。默认每小时检查一次，距上次巩固满 8 小时后，积累 40 条片段或最早的片段等待满 12 小时即可触发。
2. **整理。** 插件按用户划分片段，在同一用户内按主题聚类，交给模型提炼事实、行为模式、偏好、关系或情绪。结果保存到 `memories.json`，成功保存后才从队列确认已处理的片段，失败的部分留待重试。
3. **建立联想。** 同簇条目可以建立联想，新旧条目也可按相似度跨轮连接。联想保存在 `links.json`。召回时优先考虑直接相关的条目，再沿较强的联想向外找，最多两跳。未强化的联想权重每 30 天减半。

| 后续发生了什么 | 巩固记忆怎样变化 |
| --- | --- |
| 同一件事又说了一遍 | 高度重复的观察可强化已有条目，置信度增加 0.10。直接召回命中增加 0.02，最高为 0.95 |
| 用户明确改口 | 例如从「我住在杭州」改为「我现在住在成都」。识别为替代关系后，旧条目标为 `superseded`，不再参与注入或联想扩散 |
| 一段时间没有提起 | 记录可从 `active` 进入 `dormant`。基准窗口为 30 天，置信度较高的条目保留更久 |
| 又有相关证据 | 休眠记录可以重新激活。已被替代的旧记录不会仅靠相似度自动恢复 |

对于住址、生日和明确的偏好反转等简单陈述，插件会参考原始记录时间。已知日期时，重新检索到旧住址不会把它当成最近搬家。询问「以前住在哪」时仍可查到原始记录，能识别日期的记录会带上日期。不同人物和可以并存的偏好应分别保留。判断依赖文字和时间线索，表述变化较大时仍可能漏判，例如从「正在投简历」到「已经入职」。

关闭 **睡眠巩固** 并重启后，新片段停止入队，回忆注入仅使用原始记忆源，暂停巩固、联想扩散、强化和遗忘扫描。现有文件保留，仍可通过识海和管理命令查看。

数据默认保存在 `$DSH_HOME/recall-rebuild/consolidated/`。休眠会保留条目，超出 `consolidate.maxEntries` 的存储上限则可能淘汰低分条目及联想。使用[管理命令](#管理长期记忆) 可以检查或修正结果。

## 如何验证重建效果

打开 **设置 → 回忆重建 → 本次回忆详情**，点击「刷新详情」查看最近一轮检索。这里会显示检索来源、候选条数、缓存状态、用时和注入方式。展开来源列表，可以区分只进入候选的片段和实际送给重建模型或写入原文的片段。提供给模型的依据不代表模型逐条引用了它们。

要比较正文，打开「预览回忆正文」，保存并重启 DSH，再发一条测试消息。默认隐藏正文。预览只在内存里保留最近一轮，重启后清空，仅本机设置页可以读取。已识别的 IM 对话不展示正文。逐轮审计日志由单独的开关控制。

<details>
<summary>查看本次回忆详情示例（模拟对话，已开启正文预览）</summary>

![本次回忆详情展示检索问题、三条候选来源、缓存命中和重建结果](https://raw.githubusercontent.com/linkpain/dsh-recall-rebuild/v0.1.44/docs/images/recall-detail.png)

</details>

**运行统计** 默认跨重启累积，观察一轮对话前后的差值，可以了解插件使用情况。

| 统计变化 | 能说明什么 |
| --- | --- |
| 「有命中」增加 | 本轮找到了可用候选。这里按轮计数，一轮命中多条也只计一次 |
| 「注入成功」增加，「重建成功」没变 | 本轮可能使用了原文、回退内容或超时保留的部分文字 |
| 「重建成功」增加 | 本轮实际注入了预取或当轮生成的重建结果，排除了超时残片和原文回退 |

例如，默认配置第一次遇到豆包的三条记录时，可能看到「有命中」和「注入成功」各加一。等后台重建完成，后续对话再次以相同问题和上下文命中这组依据时，「重建成功」才可能增加。统计能说明走了哪条路径，判断内容是否准确还要对照原文。

<details>
<summary>排查单轮效果，比较检索片段和实际注入的文字</summary>

默认只记录累计统计 `stats.json`。需要排查某轮时，可把以下选项合入插件的 `config`，重启 DSH 后用测试对话复现。

```yaml
observability:
  logEnabled: true
  includeFragments: true
```

查看 `$DSH_HOME/recall-rebuild/logs/recall-YYYY-MM-DD.log`。每行是一条 JSON 记录。

| 想确认的事 | 查看字段 |
| --- | --- |
| 有没有找到正确的记忆 | `query`、`hitCount`、`memoryIds`、`fragments` |
| 重建是否合并了重复信息，有没有添加原文没有的事实或情绪 | 对照 `fragments` 和 `rebuilt`，留意日志中的文本可能被截短 |
| 这轮用了哪种内容 | `rebuiltFrom` 为 `prefetch` 或 `inline` 表示采用模型结果。其他取值包括关闭重建的 `raw`、预取未命中的 `raw-prefetch` 和重建失败后的 `fallback` |
| 是否注入，为什么没有完整输出 | 查看 `injection`、`error`、`partial`、`truncated`。若有 `timedOutPhase`，`ttfb` 表示等待首字超时，`gen` 表示生成中超时 |

日志可能包含用户标识、问题和私人记忆。即使关闭 `includeFragments`，开启逐轮日志后仍可能记录模型重建的正文。排查结束后建议关闭逐轮日志，分享前请脱敏。

</details>

## 记忆识海

[![四种视图的成长对比。每一行依次显示 5、80、260、651 条记忆，四行分别为 2D、3D、星云和人脑模拟](https://raw.githubusercontent.com/linkpain/dsh-recall-rebuild/v0.1.42/docs/images/memory-sea-growth.png)](https://raw.githubusercontent.com/linkpain/dsh-recall-rebuild/v0.1.42/docs/images/memory-sea-growth.png)

*从左往右看，同一批模拟记忆从 5 条增加到 80、260、651 条。点击图片可查看原图。*

四种视图共享当前数据源、搜索词和回放进度。可以先选中一条记忆再切换视图，查看同一条记忆在不同布局中的位置。下方截图来自 v0.1.42 的实际界面，使用同一批 **651 条模拟记忆和 1,266 条联想**。点击任一截图可查看大图。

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

安装时插件会自动注册。需要调整更多选项时，在当前 profile 的 `cordis.patch.yml` 中按已有 ID 配置，避免重复插入同一个插件。下面的示例从可用的记忆库检索最多 5 条原始记录，开启后台重建和睡眠巩固。可按需省略使用默认值的字段。

```yaml
- id: recall-rebuild
  name: dsh-recall-rebuild
  config:
    enabled: true
    source: auto
    rebuild:
      enabled: true
      maxResults: 5
      maxOutputChars: 800
      prefetch: true
      prefetchFallbackMode: raw
    inject:
      includeSources: true
    consolidate:
      enabled: true
    sea:
      source: raw
```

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
| `observability.previewText` | `false` | 允许在本机设置页预览最近一轮桌面回忆正文，独立于审计日志 |
| `observability.logEnabled` | `false` | 按天写入逐轮审计日志 |
| `observability.logDir` | 空 | 默认目录为 `$DSH_HOME/recall-rebuild/logs` |
| `observability.includeFragments` | `false` | 将原始片段写入审计日志，可能包含对话隐私 |
| `observability.statsEnabled` | `true` | 将累计统计写入 `stats.json` |
| `observability.retainDays` | `30` | 每日日志保留天数。设为 0 不自动清理 |
| `commands.enabled` | `true` | 注册管理命令 |
| `commands.name` | `recall-rebuild` | 命令名，不包含开头的斜杠 |

</details>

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

## 常见问题

**设置和侧边栏里找不到插件怎么办？**

确认安装目标和当前运行的 profile 一致，然后完全退出并重启 DSH。使用本地源码时，检查插件目录中是否有 `lib/client.js`、`ui/` 和 `dist/`。只有服务端的部署仍可使用召回功能。

**原始记忆里有内容，巩固记忆里却是空的？**

巩固需要先积累检索命中的片段。可以在桌面端运行 `/recall-rebuild now` 查看是否有待处理的片段，然后用 `/recall-rebuild list` 确认结果。回到识海，切换一次数据源即可重新读取。

**为什么回放按钮没有反应？**

面板需要至少两个不同的有效创建时间才能回放。只有一条记忆、全部记录时间相同或来源没有提供时间时，仍可查看当前视图。

**为什么识海里能搜到一条记忆，聊天时却没提起？**

识海的搜索在已载入的记录中高亮匹配内容。聊天会按最近的对话检索，经过用户过滤、相关性排序和上下文长度限制。可以先看[这轮是否命中并注入](#如何验证重建效果)，再检查原文是否确实回答了当前问题。即使成功注入，对话模型也可能不会在回复中提到它。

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
| 连续追问、旧事实回流、来源和预览隐私 | `npm run test:dialogue` |
| 检查 npm 包文件 | `npm pack --dry-run` |

在仓库固定的 40 道中文检索题上，prime、通用源、palace 和 dsh-memory 四条路径的 Recall@5 都从 v0.1.43 的 28/40（70%）提高到 v0.1.44 的 34/40（85%）。这组题用于调试和回归检查，只衡量前五条候选能否找到目标记忆。多轮评测使用模拟模型检查上下文注入，实际聊天效果还取决于记忆库和所用模型。

`ui/` 使用浏览器原生 ES 模块和 Canvas 2D。修改 TypeScript 后需重新构建并提交 `dist/`，供直接从仓库安装的宿主加载。新增数据源时，在 `src/sources/registry.ts` 注册适配器并补充对应测试。

## 许可证

本项目采用 [MIT + No Capture License（MITNC-1.1）](https://github.com/linkpain/dsh-recall-rebuild/blob/main/LICENSE)。这是一份源码可用许可证。符合条款且未被第 2 条排除的用户可以商用、修改和再分发。再分发时须保留版权声明、完整许可证及相关标识。具体条件见随附的 LICENSE 文件。

[更新日志](https://github.com/linkpain/dsh-recall-rebuild/blob/main/CHANGELOG.md) · [反馈问题](https://github.com/linkpain/dsh-recall-rebuild/issues) · [MITNC-1.1 上游项目](https://github.com/the-shop/mitnc/tree/v1.1)

提交问题时请附上 DSH、Node.js 和插件版本、复现步骤及脱敏后的错误信息。请移除令牌、用户标识和私人记忆内容。

## English Overview

**dsh-recall-rebuild** gives DeepSeek Harness a way to recall past conversations in context. It reads from 18 supported memory sources, combines the relevant fragments and asks the configured model to turn them into a short recollection. Your existing plugins keep capturing conversations. Their stores stay read-only to this plugin.

### How recall works

Imagine asking, “Should we take our dog to the lake the same way as last time?” One record mentions that the dog hid when the speakers came on. Another mentions that he started running again on the quiet north shore. The plugin can connect those details in the context it supplies to the assistant. The assistant can then suggest starting on the north shore.

1. **Retrieve.** Before the model responds to a new user message, the plugin searches recent conversation topics across available stores, filters candidates by user and adds relevant consolidated memories and associations. The leading match keeps its position. Recent repeats further down the list yield priority to fresh evidence.
2. **Reconstruct.** The model is asked to preserve the time, setting, relationships and feelings supported by the fragments. By default, a cache miss supplies source text immediately and schedules reconstruction in the background. Set `rebuild.prefetch` to `false` to generate a fresh recollection during the current turn, or `rebuild.enabled` to `false` to use source text only.
3. **Inject.** The plugin appends context to the message batch with source IDs. With the default `replace` strategy, retries replace only this plugin’s earlier injection in the same batch.
4. **Consolidate.** A background job groups related fragments per user, reinforces repeated observations and tracks changes over time. Dormant memories can return when new evidence appears. Superseded records stay out of recall.

### Install and verify

Install it in the same profile as your memory plugin. This example uses the desktop profile. You need DSH 0.1.0-rc.2 or later and Node.js 22.16.0 or later.

```bash
dsh plugin --profile desktop add dsh-recall-rebuild
```

Restart DSH and use `/recall-rebuild sources` to check source detection. Ask about an earlier conversation, then check **Settings → 回忆重建**. A retrieval hit, an injection and a successful reconstruction are separate counters. A raw fallback can increase the first two without increasing the third. Cache reuse requires matching questions, context and ordered evidence. See [本次回忆详情](https://raw.githubusercontent.com/linkpain/dsh-recall-rebuild/v0.1.44/docs/images/recall-detail.png) for sources, cache status and the injection method. The optional local text preview keeps one round in memory and hides recognized IM messages. Disabling consolidation stops queueing and excludes consolidated records from recall after restart. Per-turn logs are off by default and can contain private text when enabled.

### Memory Sea

Open **Memory Sea** (记忆识海) from the sidebar to inspect the records behind recall. Start with raw records, then switch to consolidated memories after the first consolidation run. Search highlights matching entries. Select a node to see its connections. The panel can stay closed while you chat.

[Compare all four views at 5, 80, 260 and 651 memories](https://raw.githubusercontent.com/linkpain/dsh-recall-rebuild/v0.1.42/docs/images/memory-sea-growth.png)

| View | What to look for |
| --- | --- |
| [2D](https://raw.githubusercontent.com/linkpain/dsh-recall-rebuild/v0.1.42/docs/images/memory-sea.png) | Colour identifies memory types. Selecting a point highlights its direct associations. |
| [3D](https://raw.githubusercontent.com/linkpain/dsh-recall-rebuild/v0.1.42/docs/images/memory-sea-3d.png) | Rotate the original layout to see depth and follow pulses along existing links. |
| [Nebula](https://raw.githubusercontent.com/linkpain/dsh-recall-rebuild/v0.1.42/docs/images/memory-sea-nebula.png) | Star clusters, a core, spiral arms and dust appear as memories accumulate. Adjust direction and speed independently. |
| [Brain Simulation](https://raw.githubusercontent.com/linkpain/dsh-recall-rebuild/v0.1.42/docs/images/memory-sea-brain.png) | Short branches grow around individual memories. The shape emerges without a pre-drawn shell. |

Drag the timeline all the way left to start with an empty canvas. Replay follows the creation times of the loaded records. Pulses are visual effects, and spatial proximity alone does not indicate a semantic relationship. The screenshots use synthetic data.

In a shared IM deployment, unassigned raw records may be visible in `auto` mode. Use separate stores and plugin data directories for users who require isolation.

### License

This project uses the [MIT + No Capture License (MITNC-1.1)](https://github.com/linkpain/dsh-recall-rebuild/blob/main/LICENSE). This source-available license permits commercial use, modification and redistribution subject to its terms, including the exclusions in Section 2. Keep the copyright notice, complete license and required identifiers when redistributing the work.
