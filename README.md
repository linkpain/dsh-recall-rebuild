# dsh-recall-rebuild

[![npm version](https://img.shields.io/npm/v/dsh-recall-rebuild)](https://www.npmjs.com/package/dsh-recall-rebuild)
[![License: MIT](https://img.shields.io/github/license/linkpain/dsh-recall-rebuild)](https://github.com/linkpain/dsh-recall-rebuild/blob/main/LICENSE)
[![GitHub stars](https://img.shields.io/github/stars/linkpain/dsh-recall-rebuild)](https://github.com/linkpain/dsh-recall-rebuild/stargazers)
[![DSH](https://img.shields.io/badge/dsh-0.1.0--rc.2%20%E2%80%93%200.2.1--rc.3-4c6ef5)](https://github.com/deepseek-ai/DeepSeek-Harness)
[![Node](https://img.shields.io/badge/node-%E2%89%A522.5-339933)](https://nodejs.org)

> **重建式回忆增强插件(DeepSeek Harness)**:不抢存储,只改「回忆的呈现方式」——让助手"想起来了",而不是"念档案"。
> **Enhancer for DSH memory plugins**: recall that feels like *remembering*, not *quoting a file*.

现有 DSH 记忆插件(`dsh-prime-memory`、`dsh-mnemon`、灵枢等)已经把**存储层**做得很扎实:跨会话捕获、蒸馏、持久化都成熟,值得先装。本插件**不重复造存储**,只在三件事上做增强:

1. **回忆的重建**:检索到的碎片交给 LLM,按当前对话现场重建成带语境与情绪的回忆片段再注入;
2. **记忆的沉淀**:空闲时把碎片聚类、抽象成稳定记忆,连成联想图,低频的降权而不是删除(睡眠巩固);
3. **记忆的可见**:侧边栏「记忆识海」把长期记忆画成一颗会随数据长大的大脑,2D / 3D / 星云三视角。

---

## 目录

- [特性](#特性)
- [安装](#安装)
- [工作原理](#工作原理)
- [配置项](#配置项)
- [支持的记忆源](#支持的记忆源)
- [长期记忆子系统:睡眠巩固与联想扩散](#长期记忆子系统睡眠巩固与联想扩散)
- [管理长期记忆(命令)](#管理长期记忆命令)
- [记忆识海:把长期记忆画成一颗正在长成的大脑](#记忆识海把长期记忆画成一颗正在长成的大脑)
- [设置页:在 DSH 里直接改开关](#设置页在-dsh-里直接改开关)
- [观测:怎么判断重建是否真的更好](#观测怎么判断重建是否真的更好)
- [检索质量:中文为什么召不回来](#检索质量中文为什么召不回来)
- [Roadmap](#roadmap)
- [局限(如实声明)](#局限如实声明)
- [开发与验证](#开发与验证)
- [License](#license)
- [English Overview](#english-overview)

## 特性

**回忆**

- **生成式重建**:`agent/pre-step` 用会话末尾消息召回碎片,LLM 重建为带语境/情绪/时间感的回忆片段,替代生硬原文注入;
- **永不阻塞对话**:无记忆库 / 无模型路由 / 超时 / 重建失败,一律静默跳过本轮;
- **提示词缓存友好**:注入只**追加在消息批次末尾**,不插头部、不改写历史中部——相邻 step 的请求前缀逐字节相同,历史缓存不会被每轮的注入打断;
- **跨轮不重复念叨**:同一 agent 在 30 分钟内注入过的记忆降到候选末尾(不删除,本轮只有它时仍会注入);
- **时效衰减**:分数按 `priority × max(0.5, 0.5^(天数/30))` 衰减,半衰期 30 天、下限 0.5——刚说的事优先,旧账不会被彻底压死。

**存储(只读)**

- **只读增强,零污染**:以 `readOnly` 打开现有记忆库,不重写捕获管线、不写任何数据,装/卸都不影响原插件;
- **18 种记忆源可插拔**:`auto` 同时打开所有探测到的库并做 **RRF 融合**,装几个就融几个,不再「赢者通吃」;
- **IM 用户级命名空间隔离**:QQ/微信 多人共用角色时,解析桥接插件注入的 `<dsh_im_source>` sender 信息,把记忆按用户隔离——A 的记忆不会注入给 B;同一人跨会话共享。归属索引写在插件自己的目录,仍不碰底层库;
- **与生态共存不错位**:注入消息 `source.kind='plugin:recall-rebuild'`,不会被 prime-memory 当作新用户消息再次捕获/蒸馏;
- **零额外运行时依赖**:Node 22+ 内置 `node:sqlite` 读库,安装即用。

**沉淀(长期记忆)**

- **睡眠巩固 + 联想扩散**:空闲时「聚类 → LLM 抽象 → 联想 → 遗忘」,巩固层条目召回时优先注入、命中越用越稳、强关联主题顺带想起;
- **遗忘可逆**:低置信 + 30 天未命中进 `dormant`(降权不删),被重新提起/命中/edit 就回到 `active`;
- **改口覆盖**:「我住在杭州」→「我住在成都」时旧条目标记 `superseded`,永不注入,但 `edit` 仍可翻案;
- **重复观察强化**:几乎一字不差地又说一遍,不新建条目,而是把已有条目的置信度 +0.1。

**可见**

- **记忆识海可视化**:侧边栏面板把记忆画成深空点云——点是记忆、线是联想;节点越多边缘越密,几百条之后自己长成一颗大脑。**2D / 3D / 星云三视角**(星云是四臂星系,按半径分 32 环**差速旋转**——盘心比盘边快 1.75 倍,像漩涡而不是整张图在转)、**原始 / 巩固双数据源**、时间轴回放、搜索高亮、悬停卡片;
- **重建质量可观测**:每轮写一条 JSONL 审计日志,「原始检索碎片 ↔ 重建后片段」同屏对比 + 注入方式/耗时/跳过原因,零额外注入、零 token 成本;
- **设置页直接改开关**:DSH 设置里多一页「回忆重建」,14 个常用开关可点、可拖数字、可回滚;改动写进插件自己的覆盖层,重启后生效——不用去翻 `cordis.yml`。

**检索**

- **中文召回不再"整句一个词元"**:内置分词切成「拉丁词 ∪ 中文二元组」,FTS5 严格 AND 之外补四条召回通道(宽松 OR、LIKE 覆盖度、单字覆盖、字符 n-gram 语义),RRF 融合后再语义精排——中文 recall@5 从 **0%** 提到 **70.0%**(附可复跑评测脚本)。

## 安装

前置:

- DeepSeek Harness `>=0.1.0-rc.2 <0.3.0-0`(0.1.x / 0.2.x 全系列,含 rc / alpha);
- Node ≥ 22.5(需要内置 `node:sqlite`);
- 已安装并运行过任一受支持的记忆插件(见[支持的记忆源](#支持的记忆源),共 18 种),且已有记忆数据;装了多个也没关系,`auto` 会把它们融合起来读。

```bash
dsh plugin --profile <你的配置文件名> add dsh-recall-rebuild
```

安装后无需手动改 profile 的 `cordis.patch.yml`(包内组合层自动插入插件行)。如需覆盖配置,在 profile 的 `cordis.patch.yml` 写**顶层裸 patch**(同 id 再 insert 会报 duplicate loader entry,按行整体替换、不深合并):

```yaml
- id: recall-rebuild
  name: dsh-recall-rebuild
  config:
    enabled: true
    rebuild:
      maxResults: 5
      maxOutputChars: 800
      timeoutMs: 8000
    inject:
      strategy: replace   # replace = 批次内已有本插件注入时原位替换; append = 一律追加(两者都只动末尾)
    sea:
      view: 3d            # 记忆识海默认用 3D 视角打开
      depth: 0.6
```

> 装插件后需要**完全退出并重开 DSH 桌面端**,侧边栏面板才会出现(客户端 bundle 在启动时装配)。

## 工作原理

```mermaid
flowchart LR
    U["IM 用户新消息<br/>(带 &lt;dsh_im_source&gt; sender)"] --> P["agent/pre-step<br/>(本插件监听,注入追加在末尾)"]
    P --> K["提取当前用户键<br/>(senderId / chatId)"]
    P --> Q["构造召回查询<br/>(会话末尾消息)"]
    Q --> S[("记忆库<br/>prime(SQLite)/ dsh-memory(JSON)/ palace(Markdown)")]
    S --> F["用户命名空间过滤<br/>(auto/strict/off)"]
    S -. "碎片累积(pending)" .-> C["睡眠巩固(空闲异步)<br/>聚类 → LLM 抽象 → 联想 → 遗忘"]
    C --> C2[("巩固层<br/>~/.dsh/recall-rebuild/consolidated")]
    C2 -. "active 条目 + 联想扩散" .-> F
    F --> R["LLM 重建式回忆<br/>(碎片 → 带语境的回忆片段)"]
    R --> I["注入回忆片段<br/>source.kind = plugin:recall-rebuild"]
    F --> N[("归属索引<br/>~/.dsh/recall-rebuild/namespaces")]
    F -. 命中候选归属当前用户 .-> N
    P --> M["模型推理"]
    I --> M
    M --> A["回复"]
    R -. "失败/超时 → 静默跳过" .-> M
```

一句话:**提取用户 → 检索 → 用户隔离过滤 → 合并巩固层 → 重建 → 注入**,而不是**检索 → 注入**;碎片在空闲时「睡眠巩固」沉淀为稳定记忆,下次召回优先想起。

**与现有插件怎么错开**:

- 注入消息 `source.kind` 用 v4 语义 `plugin:recall-rebuild`,与 prime-memory 的 `plugin:memory` 互不干扰;capture 侧只收 `source.kind==='user'`,天然不被二次捕获;
- 召回查询只取「人说的话」:构建查询前先剔除本插件的注入与其它插件的原文召回,再取末尾窗口。否则上一轮召回的内容会变成下一轮的检索词,越滚越偏(自我强化回路),且注入会把真正的用户原话挤出窗口;
- 注入位置:一律**追加在消息批次末尾**(提示词缓存按逐字节前缀命中,插头部或改写历史中部都会在注入点切断前缀,让整段历史缓存每轮全废);`strategy=replace` 只在「本 step 批次里已有本插件自己的注入」时原位替换(同 step 重试场景),其它插件的原文召回**原地不动**。

## 配置项

### 主体

| 键 | 默认 | 说明 |
| --- | --- | --- |
| `enabled` | `true` | 总开关 |
| `dataDir` | `''` | 记忆库目录;空 = `$DSH_HOME/memory` |
| `source` | `auto` | 记忆来源。`auto` = 探测到几个就融合几个(多库 RRF 融合 + 正文去重);也可显式指定下面任一 id:见[支持的记忆源](#支持的记忆源) |
| `sourceRefreshMs` | `60000` | 通用记忆源的重读间隔(ms)。prime 每次实时查库;其余 17 个源把条目读进内存换检索速度,靠这个间隔按需重读。`0` = 打开时读一次就定住 |

### 重建 `rebuild.`

| 键 | 默认 | 说明 |
| --- | --- | --- |
| `enabled` | `true` | 重建式回忆开关;`false` 只关掉 LLM 重建,检索/巩固/原文注入照旧(不再复述旧输出) |
| `maxResults` | `5` | 每轮检索条数 |
| `maxMemoryChars` | `400` | 单条记忆进重建 prompt 的字符上限 |
| `maxTotalChars` | `2000` | 重建 prompt 记忆总量上限 |
| `maxOutputChars` | `800` | 重建片段输出上限。prompt 里的字数要求按它的 90% 生成(`buildRebuildSystem`),不再写死 400 —— 否则模型自己写满 400 就停,调到 800 也用不上 |
| `temperature` | `0.7` | 重建调用温度 |
| `maxTokens` | `1024` | 重建调用输出 token 上限 |
| `timeoutMs` | `8000` | 重建总超时。实测 72 轮阻塞式重建 p50 **6.4s**、p10 4.9s —— 旧的 2800 会让 41/41 次重建**全部**超时,等于注入恒为 0。8s 是「覆盖到 p90 但仍在可接受等待内」的折中 |
| `ttfbTimeoutMs` | `4000` | **首字预算**:从发出请求到第一个字到达的上限,**是 `timeoutMs` 的子闸而不是第二段预算**。依据是 25 轮带计时的日志 —— 掐断的两次只出 86 / 97 字却花掉 4186 / 4194ms(按实测 130–170 字/秒写完不到 1 秒),时间全花在「等开口」上;完整成功的两次是 4323 / 5005ms 产出 558–725 字。一个总闸门对这两种情况一视同仁,于是「模型排队、首字迟迟不来」也要等满 8 秒才被告知本轮没有记忆。加子闸后最坏等待从 `timeoutMs` 砍到本值;首字到了只是撤闸,生成仍受 `timeoutMs` 约束,最坏总时长一分钟都不多。日志里 `timedOutPhase` 会写明 `ttfb` 还是 `gen` |
| `prefetch` | `true` | **下一轮预取**:重建在后台算好、下一轮直接注入,`agent/pre-step` 不再等 LLM。命中时零等待;未命中时按 `prefetchFallbackMode` 决定怎么办 |
| `prefetchFallbackMode` | `raw` | 预取未命中时:**`raw`**(默认)0 等待,直接把本轮检索到的原文碎片顶上去,同时后台为该键预取下一轮; **`wait`** 当轮阻塞补做一次重建(最多等 `prefetchFallbackTimeoutMs`); **`skip`** 未命中就跳过本轮注入。默认改成 `raw` 的依据:96 轮日志回放里,3500ms 预算内 LLM 重建**一次都没完整成功**(成功的 3 次耗时 4194 / 4323 / 5005ms),8 次补做里 6 次最终也只是原文碎片 —— 等 3.9 秒和不等产出完全相同 |
| `prefetchFallbackTimeoutMs` | `3500` | 仅 `prefetchFallbackMode='wait'` 时生效:补做**愿意等多久**。`timeoutMs` 是「一次重建最多花多久」(8s,防止自掐),两者目的不同。超预算就提前放弃、降级为原文碎片注入。设 `0` 表示不额外限制(等于 `timeoutMs`) |

### 注入 `inject.` / 查询 `query.`

| 键 | 默认 | 说明 |
| --- | --- | --- |
| `inject.strategy` | `replace` | `replace` = 批次内已有本插件注入时原位替换(同 step 重试);`append` = 一律追加。两者都只动批次末尾 |
| `inject.maxChars` | `1200` | 注入正文单条上限 |
| `inject.includeSources` | `true` | 注入时附记忆来源 id 标注 |
| `query.tailMessages` | `8` | 召回查询取会话末尾消息条数 |
| `query.maxChars` | `1200` | 召回查询字符上限 |

### 用户隔离 `user.`

| 键 | 默认 | 说明 |
| --- | --- | --- |
| `isolation` | `auto` | `auto` 剔除「明确属于其他用户」的记忆(无主记忆默认可见,命中后归位);`strict` 只注入已归属当前用户的记忆(新用户零记忆起步);`off` 不过滤。桌面直接对话自动不隔离 |
| `isolationDir` | `''` | 归属索引目录;空 = `<DSH_HOME>/recall-rebuild/namespaces` |
| `sourceTagPattern` | `''` | 覆盖内置 `<dsh_im_source>` 解析正则;不同桥接插件字段不同时自定义(需含一个捕获组取用户 id) |

### 观测 `observability.`

| 键 | 默认 | 说明 |
| --- | --- | --- |
| `logEnabled` | `true` | 每轮重建审计日志开关(JSON Lines,按天滚动) |
| `logDir` | `''` | 日志目录;空 = `<DSH_HOME>/recall-rebuild/logs` |
| `includeFragments` | `true` | 日志是否记录原始检索碎片(与重建片段同屏对比);`false` 只记重建结果 |
| `statsEnabled` | `true` | 是否写统计文件 `stats.json`(30s 节流) |
| `retainDays` | `30` | 按天日志保留天数;只删自己命名的 `recall-YYYY-MM-DD.log`。`0` = 永不删除 |

### 睡眠巩固 `consolidate.`

| 键 | 默认 | 说明 |
| --- | --- | --- |
| `enabled` | `true` | 睡眠巩固总开关 |
| `dir` | `''` | 巩固层目录;空 = `<DSH_HOME>/recall-rebuild/consolidated` |
| `minFragments` | `40` | 待巩固碎片累积多少条触发一次。实测产出 114 条/天,旧值 20 太容易触发,8 天就会撞上 `sea.maxNodes`。线上长期卡在 27–31 条(差 9 条),巩固与遗忘一起停摆 —— 补 `pendingMaxAgeMs` 兜底 |
| `minIntervalMs` | `28800000` | 距上次巩固最短间隔(8h) |
| `pendingMaxAgeMs` | `43200000` | 待巩固队列的**最大积压时长**(12h):条数不够 `minFragments` 但最老的一条已经放了这么久,也照常触发。没有它,线上 27–31 条的 pending 永远够不到 40,巩固与遗忘扫描会一起饿死;设 `0` 退回「只按条数触发」 |
| `checkIntervalMs` | `3600000` | 定时检查间隔(1h) |
| `maxFragmentsPerRun` | `50` | 单次巩固最多处理碎片数 |
| `clusterThreshold` | `0.25` | 聚类相似度阈值(同主题碎片 ≥ 阈值归为一簇) |
| `maxCluster` | `8` | 单簇最多碎片数 |
| `mergePrefixMin` | `2` | 同前缀簇合并门槛:剥掉「用户倾向/习惯/希望…」这类模板词后话题前缀相同的簇,达到这个数量就合并;`0` 关闭 |
| `semanticLinkThreshold` | `0.2` | 跨轮语义补边的相似度门槛(新记忆连到已有记忆);`0` 关闭。略松于 `clusterThreshold`,因为跨轮连接本就该宽一点 |
| `semanticLinkMax` | `3` | 每条新记忆最多补几条语义边(防止热点条目连成星形) |
| `maxOutputChars` | `400` | 单条巩固输出字符上限 |
| `temperature` | `0.4` | 巩固调用温度(低于重建,求稳) |
| `maxTokens` | `1024` | 巩固调用输出 token 上限 |
| `timeoutMs` | `20000` | 单簇巩固超时(离线任务可放宽) |
| `confidenceThreshold` | `0.4` | 遗忘阈值的**基准线**:置信度高于它只会把休眠窗口拉长,不再直接豁免休眠(见 `dormantDays`) |
| `dormantDays` | `30` | **基准**沉默天数。实际窗口 = `dormantDays × (1 + 4×(confidence − confidenceThreshold))`,即 0.4 → 30 天、0.65 → 60 天、0.9 → 90 天。旧实现里「置信度 ≥ 阈值就永不休眠」,而线上 339 条 active 有 284 条(84%)满足休眠条件、条目又多建于 11 月底 —— 按旧逻辑会在 12 月底**同一天**集体休眠。抬高置信度现在只是「睡得晚些」,不再等于「不睡」 |
| `reviveSimilarity` | `0.15` | 休眠条目被本轮碎片「重新提起」的相似度门槛 |
| `activeMinSimilarity` | `0.2` | **active 条目进入本轮的相似度门槛**。旧实现 active 无条件注入 + `priority` 恒 10,339 条稳定条目每轮都会挤掉真实检索结果(实测 79 轮里巩固条目出现 524 次、底层碎片只有 146 次)。0.2 是拿真实碎片回放标定的:平均每轮 7.3 条过线,p90 15;`0` 退回旧行为 |
| `maxEntries` | `1200` | 巩固层**存储**上限(不只是识海投影)。超限时按 `keepScore` 淘汰最低分,连同其联想边;`0` 关闭。实测曾以 99 条/天增长 |
| `supersedeThreshold` | `0.6` | 改口覆盖阈值(字符子序列比例) |
| `reinforceThreshold` | `0.85` | 重复观察强化阈值(几乎一字不差则上调置信度) |
| — | — | 一次扫描最多睡多少条由 `forgetSleepBudget` 内部按活跃条数的 10%(至少 4 条)限流,不单独开放配置 —— 目的是把「集体休眠」摊到多轮,而不是让某个时间点一次掉半库 |

### 命令 `commands.`

| 键 | 默认 | 说明 |
| --- | --- | --- |
| `enabled` | `true` | 巩固层交互命令总开关 |
| `name` | `recall-rebuild` | 注册的命令名(不含前导 `/`);与其它插件冲突时改名 |

### 记忆识海 `sea.`

| 键 | 默认 | 说明 |
| --- | --- | --- |
| `enabled` | `true` | 面板总开关;`false` = 不挂载 `/recall-rebuild/sea/` 路由 |
| `maxNodes` | `1200` | 最多渲染多少个节点(超出时按 `keepScore` 淘汰**置信度低 × 命中少 × 更老**的那些,不再单纯丢最老的)。实测 900 条以内 2D 稳定 60fps;再多靠 3D 的按帧降级兜底(先减边、再只画点) |
| `source` | `raw` | 默认数据源:`raw` = 底层记忆库(开箱即见),`consolidated` = 巩固后的稳定条目 |
| `rawLinkThreshold` | `0.12` | 原始层连边阈值:两条记忆的字符 n-gram 余弦超过它才连线(越低线越密) |
| `view` | `2d` | 默认视角:`2d` = 正面脑图,`3d` = 可 360° 拖动的立体点云,`nebula` = 星系盘(四臂旋涡、按半径差速旋转)。**面板里切过之后以本地记忆为准** |
| `depth` | `0.6` | 3D 脑「厚度」(厚/宽比,0.3–0.9):0.42 扁平、0.60 接近真实比例、0.85 偏厚 |
| `perspective` | `soft` | 3D 透视强度:`soft` = 温和(近似正交,形状稳),`strong` = 强烈(近大远小明显) |
| `fissure` | `true` | 3D 是否留**纵向裂**(左右半球之间的缝);`false` 时点会连成实心椭球 |
| `autoRotate` | `false` | 3D 闲置时是否缓慢自转(≈6°/s);默认静置,拖过才动。星云自转与方向**不读这一项**,它自己记在 `sea.optsNebula` |

> `sea.*` 只是**首次打开时的默认值**。用户在面板里动过(切模式、改厚度、转相机)之后,以浏览器 localStorage 为准,不再被配置覆盖——配置是"出厂设置",不是"强制设置"。

## 支持的记忆源

`source: auto` 会探测下表的全部 18 个源,命中几个就打开几个并做 **RRF 融合**(每路取 `max(limit*3, 12)` 条参与融合),再按正文前 120 字归一化去重——同时装两三个记忆插件也不会互相遮蔽。也可以用 `source: <id>` 只读其中一个。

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
| `memory-vector` | @restregular/dsh-memory | JSONL | `<storeDir>/{global.jsonl,projects/*.jsonl}`(`storeDir` 默认是**启动目录下的 `.dsh-memory`**,不是 `$DSH_HOME/memory-vector` —— 后者是上游的模型安装根);同名 `.vec` 边车里的稠密向量一并读取 |
| `gate` | dsh-memory-gate | SQLite | `$DSH_HOME/memory/cbdc.sqlite`,表 `claims`;读通用嗅探,过滤 `superseded`/`tombstoned` |
| `auto-memory` | dsh-auto-memory | Markdown 单文件 | `$DSH_HOME/memory/_user/`、`$DSH_HOME/memory/--<slug>--/` 下的 `*.md` |

> `$DSH_HOME` 默认 `~/.dsh`。**读取**分两类:15 个源共用通用读取原语(SQLite 嗅探、`markdown` / `json` / `jsonl` 三类文件)并交给 `makeTextStore`(其中 9 个是文件源、6 个是 SQLite 源);`prime`、`palace`、`dsh-memory` 各有专用解析(prime 读 `l1_records` + FTS5,palace 按 `##` 章节切分,dsh-memory 按 `unit.tables.blocks` 并过滤未审核/隔离条目)。**检索**只有两个出口:prime 走自己的 FTS5 + LIKE + 字符 n-gram 五路融合,其余 17 个源(含 palace 与 dsh-memory)全部落到 `rankDocHits` 这同一个打分函数。

> 新增一个源只需在 `src/sources/registry.ts` 里加一条 `SourceSpec`,不必改配置面。用 `/recall-rebuild sources` 可以查看本机探测结果。

## 长期记忆子系统:睡眠巩固与联想扩散

类比人脑:**底层记忆插件 = 海马体**(即时捕获碎片),**本插件的巩固层 = 新皮层**(把碎片沉淀为稳定记忆)。这层只存在本插件自己的目录(`~/.dsh/recall-rebuild/consolidated/`),底层记忆库始终保持只读。

**一次巩固(空闲异步,不阻塞对话)做什么**:

1. **累积**:每轮检索命中的碎片进入 `pending.json`(去重、限量);
2. **聚类**:纯本地按 2-gram 相似度把同主题碎片分簇(无需 LLM、零成本);
3. **LLM 抽象**:每簇提炼为 1-3 条稳定长期记忆(`stable-fact / pattern / preference / relationship / mood`),忽略一次性噪音;
4. **联想扩散**:同簇条目两两建边(`links.json`,端点含本轮被强化的旧条目)。扩散走两跳:一跳带出同簇条目,二跳再带出它连着的那一层(分数更低)。边权按 30 天半衰期衰减,门槛 `DIFFUSE_OPTS.hop1Min/hop2Min = 0.5`(`src/recall.ts`)。反复提起时边权累加、`at` 前移,衰减被抵消——**用得越多的联想越牢**;跨簇不连边(无关话题只是碰巧同一轮被巩固,连上就是噪音);
5. **遗忘与唤醒(双向)**:低置信 + 30 天未命中 → `dormant`(召回降权,不删除、不写底层库);休眠条目被重新提起(`reviveSimilarity`)、被命中、被 `edit` 修正,就回到 `active`。遗忘可逆——「一时想不起来」不等于「永久失忆」;
6. **越用越稳**:每次命中 `touchCount+1` 且置信度小幅上调(封顶 0.95),高置信条目优先注入;
7. **改口覆盖**:「我住在杭州」→「我住在成都」,新记忆不会和旧记忆并存打对台——字符子序列分足够高且只差一个值时,旧条目标记 `superseded` 并指向新条目:永不注入、永不被命中唤醒,但 `edit` 仍可翻案。判断用字符 LCS 而非 Jaccard,因为改口的差异只占一个槽位,词袋相似度会被稀释到 0.25 而漏判;
8. **重复观察强化**:同一件事又被观察到(几乎一字不差,阈值 `reinforceThreshold` 高于改口的 `supersedeThreshold`)时,不新建条目,而是把已有记忆的置信度上调 0.1——比召回命中的 0.05 更强,因为「用户又亲口说了一遍」是比「检索又匹配到」更硬的证据。

触发:启动后空闲 10s 查一次,之后每 `checkIntervalMs` 查一次;pending 达标且距上次巩固超 `minIntervalMs` 才真正执行;失败保留 pending 下次再试。

**定位**:它不替代底层记忆插件,也不重复存储——底层负责「记住」,巩固层负责「把记住的东西变成稳定的自己」。

## 管理长期记忆(命令)

在支持 `/` 命令的 DSH 界面输入(宿主没有命令服务时自动跳过,不影响插件主体):

| 命令 | 作用 |
| --- | --- |
| `/recall-rebuild list [--all]` | 查看长期记忆:类型 / 置信度 / 命中次数 / 更新时间;dormant 单独标出。默认只显示当前用户的记忆 + 共享记忆,`--all` 查看全部 |
| `/recall-rebuild now` | 立即触发一次睡眠巩固(绕过最短间隔;pending 为空时提示) |
| `/recall-rebuild edit <id> <新内容>` | 修正一条记忆的内容;改完即抬置信度并回到 `active`,改口能真的救回一条将遗忘的记忆 |
| `/recall-rebuild forget <id>` | 主动删除一条记忆及其联想边(显式操作,不写底层库) |
| `/recall-rebuild normalize` | 按真实证据重算全部记忆的置信度与命中次数(见下方「数据迁移」);自动迁移只在版本落后时跑一次,这是手动兜底 |
| `/recall-rebuild sources` | 列出 18 种记忆源在本机的探测结果(✓ 已找到 / · 未找到),并显示当前生效的 `source`——排查「为什么没召回」先看这里 |
| `/recall-rebuild help` | 显示用法 |

命令的可见范围与召回隔离是同一套规则:能识别 IM 用户时只能查看/修改「该用户 + 无主共享」的记忆;桌面会话或 `--all` 时不受限。命令名冲突时用 `commands.name` 改名。

## 记忆识海:把长期记忆画成一颗正在长成的大脑

记忆不只是数据,它也可以**被看见**。装好后侧边栏会多一个「记忆识海」面板,把记忆投影成一片深空里的点云。

![记忆识海:把记忆画成一片深空点云](https://raw.githubusercontent.com/linkpain/dsh-recall-rebuild/main/docs/images/memory-sea.png)

> 真机截图(2D):301 条记忆、698 条联想,左下角是各记忆源的条数分布,顶部中间可切「巩固记忆 / 原始记忆」,底部时间轴能回放这颗大脑是怎么长出来的。

![记忆识海 3D:同一批点沿纵深撑开成球状点云](https://raw.githubusercontent.com/linkpain/dsh-recall-rebuild/main/docs/images/memory-sea-3d.png)

> 同一份数据的 3D 模式:点是记忆、线是联想,按深度做亮度与尺寸衰减,所以近处的点亮、远处的点淡,转动时能看出体积。

### 两个数据源,顶部一键切

- **原始记忆**(默认):直接读底层记忆库(灵枢 / mnemon / prime / palace / dsh-memory 都支持),库里有什么就画什么——**装完打开就有东西看**,不需要先跑一轮巩固。原始层没有现成的边,连线按两条记忆的字符 n-gram 余弦相似度现算(每点只留最强的 3 条,阈值 `sea.rawLinkThreshold`);
- **巩固记忆**:画 `memories.json` 与 `links.json`,也就是「睡眠巩固」把碎片聚类重写之后的稳定条目——22 类配色(按色族分组)、边是真实的联想强度(带 30 天半衰期衰减)。新装时这里通常是空的,因为还没跑过巩固。

两层的差别正是巩固层存在的理由:**原始层密度高但语义重复**(同一件事说过五遍就是五个点),巩固层把重复的收敛成一条。先看原始层的「毛球」,再看巩固层的「骨架」,能直观看出蒸馏做了什么。

### 2D / 3D:两种看法,同一份数据

标题右侧是 `[2D | 3D | 星云 | 回正]` 一组按钮;3D 与星云模式下再多一个 `⚙`(参数) —— 2D 没有厚度、透视、自转可言,齿轮不出现。

**2D** 是正面视角:一眼看清形状与分布,拖拽浮层、悬停卡片、搜索高亮、时间轴回放全都在这一层。**3D** 把同一批点沿纵深撑开成一颗真的球状点云:

| 操作 | 效果 |
| --- | --- |
| 按住拖动 | 360° 旋转(带惯性,松手继续滑一小段) |
| 滚轮 | 拉近 / 推远(视距 1.2–8.0) |
| 双击 / 点「回正」 | 回到默认视角(−27°, 12°) |
| `⚙` | 展开 3D 参数浮层 |

切换不是硬切:点会**平滑地飞进纵深**(500ms 缓动),3D 画布同时淡入;切回 2D 反向再来一遍。**上次用的模式与相机角度会记住**(localStorage 的 `sea.mode` / `sea.cam3d` / `sea.opts3d`),下次打开还是那个视角。星云同理,用自己的 `sea.camNebula` 与 `sea.optsNebula`。

**关键约束:2D 一个像素都没改。** 3D 复用 2D 的同一套拒绝采样来决定 (u, v),只额外算一个 z,所以两种模式下每个点的平面位置**逐位相同**(verify 里 `uvMismatch 0` 守的就是这条)。`morph=0` 时 3D 渲染器画出来的就是 2D 那一帧。

### 3D 参数浮层(`⚙`)

| 参数 | 档位 | 说明 |
| --- | --- | --- |
| **大脑厚度** | 0.42 / **0.60** / 0.85 | 厚/宽比。0.42 扁平(像俯视图),0.60 接近真实比例,0.85 偏厚(像一颗饱满的球) |
| **闲置自转** | **关** / 开 | 开启后约 6°/s 缓慢自转;一旦手动拖动就自动关掉(否则会跟你抢方向) |
| **透视强度** | **温和** / 强烈 | 温和 = 视距 5.0,近似正交、形状稳;强烈 = 视距 1.8,近大远小明显 |
### 星云:第三种看法,同一批记忆

分段按钮是 `[2D | 3D | 星云]`,星云态同样有「回正」。

星云不是另外两种投影的变体 —— 它把同一批记忆摆进一颗**有密度波旋臂的星系**:四臂、可调倾角的盘面、核球里更亮的那些点。位置来自 `sea-core.js` 新增的星系几何(`placeGalaxy` → `galaxyEcc` / `galaxyTheta0` / `galaxyOrbit`),与 2D/3D 共享的 (u, v) 毫无关系,所以它**不参与 morph**,与另外两态之间只能是 480ms 的交叉淡入淡出。

![记忆识海 · 星云态](https://raw.githubusercontent.com/linkpain/dsh-recall-rebuild/main/docs/images/memory-sea-nebula.png)

*星云态实拍(1384×805):四臂旋臂、亮的核球、边缘的星沙;点绕漩涡中心逆时针走,内圈比外圈快。*

| 操作 | 效果 |
| --- | --- |
| 按住拖动 | 绕盘轴转向 + 改倾角(带惯性,松手继续滑一小段;方向和 3D 一致) |
| 滚轮 | 拉近 / 推远(视距 1.5–6.5) |
| 旋转方向 | `⚙` 里 ↺ 逆时针(**默认**)/ ↻ 顺时针。反了就点一下,不用改代码 |
| 闲置自转 | **开**(默认)/ 关,在 `⚙` 里切。开着时盘心在转、盘边近乎静止(见下文「漩涡」),拖动期间暂停、松手继续 |
| 点「回正」 | 回到默认视角(倾角 72°) |
| `?view=nebula&nebYaw=109&nebTilt=52&nebDist=3.0` | 直接进星云态并指定视角(**角度用「度」**) |

相机记在 `sea.camNebula`(和 3D 的 `sea.cam3d` 分开),下次打开还是那个角度;`⚙` 里只有「旋转方向」和「闲置自转」两行(星云没有厚度和透视),自转默认**开**、方向默认**逆时针**(`spin = -1`),改过都记住 —— 存在 `sea.optsNebula`,与 3D 的 `sea.opts3d` 互不覆盖(`?view=nebula&nebRotate=off&nebSpin=cw` 可直接指定)。

**转向分两件事,别混。** 「未拖动时朝哪转」是**观感问题**,而且是**可以量出来的**:视野俯视、屏幕 y 向下,盘面点的极角**减小**时右缘的点在屏幕上**往上走**,俯视看就是**逆时针** —— 所以默认 `spin = -1`(`spin < 0` 时剪切相位朝正方向累加,记忆星的 `theta` 因此递减)。这个符号用两路独立实测校准过(外围节点的屏幕极角差、两张静帧的极坐标互相关,后者先用 PIL `rotate(-3)` 校准过正负号),别凭直觉改,直觉正好是反的。「拖动时怎么跟手」是**手感问题**:抓住盘面往右拖,盘的顶部就该跟着往右走,所以是 `this.yaw = downYaw + dx * SENS`(加号),松手后的惯性必须与之一致,否则会先折返一下再顺着转。两组符号里任何一个写反,肉眼看到的就是「整颗星系在倒着转」或者「一松手就抽一下」。

注意星云的 `yaw` 与 3D 的 `yaw` 语义不同:3D 的 `yaw` 是**相机方位角**(转相机),星云的 `yaw` 是**直接加在盘面每个点上的**(转物体),两者天然差一个负号 —— 所以 `sea-view3d.js:647` 拖拽是减号,星云这里是加号,手感其实一样。

### 它得像漩涡,不能像一张照片在转

星盘里每一环的角速度**不一样**才像星系。如果整张盘共用一个转角,哪怕转得再顺,眼睛看到的也是「一张照片在转」—— 近核心的臂和边缘的臂永远保持同一个夹角,那在真实星系里不存在。

所以静态层不是按当前相机烘的,而是**按盘面坐标**(正面、`yaw = 0`、`tilt = 0`)烘一次:远景星场、盘晕、星尘、五万二千颗星沙、核球,画在同一个盘面坐标系里。每帧再把这张层切成 **32 个同心环**,从外往内,每环用**自己的角**贴回去:

```js
ang = -shear * omegaRel(r)      // omegaRel(r) = 0.75 * (1 - r),r > 1 时为 0
```

即盘心比盘边快 **1.75 倍**,再往外单调降到 0(盘外圈不额外拧,否则外缘会甩出一道亮边)。`VORTEX_GAIN = 0.75`,`RINGS = 32` —— 32 环时相邻环的角差约 1–3°,落在星沙的颗粒尺度以下,看不出接缝;环再少(24)差 2–3° 就会有阶梯感。

**为什么剪切必须有界,而且必须单调。** 一开始按「转子角 × omegaRel」无界累加,跑了 100 秒左右旋臂就被拧成均匀的一团毛球,星系观感彻底消失(这是这套实现最容易踩的坑)。第一版的补救是**呼吸式剪切** `shear = SHEAR_MAX·sin(2π·t/78)`,在 ±1.05 rad 之间来回摆 —— 有界是做到了,但它带来第二个问题:一摆就反向,盘心的瞬时角速度在 0.95~8.2°/s 之间起伏近 9 倍,而盘边恒为 4.6°/s,观感是「外圈拖着里圈来回荡」。用户的原话是「两种旋转在一块」。

现在的做法是**去掉整盘自转、剪切改单调饱和**:

```js
shear = SHEAR_MAX * Math.tanh(phase / SHEAR_RISE)   // SHEAR_MAX = 1.05 rad,SHEAR_RISE = 8
```

相位只朝一个方向推进(`phase += spin * 0.08 * dt`),所以内圈始终领先外圈、绝不回摆:缠到 ±1.05 rad ≈ 60° 就停住,形状稳定在「里圈领跑」的螺旋上,既不回摆也不会糊成毛球。盘心初始相对角速度约 0.45°/s,约 3 分钟走到 95% —— 观感是「一直在缓慢地拧,越拧越紧,最后稳稳停住」。

**屏幕上只剩一套旋转。** 整盘的刚性公转已经取消(`yaw` 只由拖拽/惯性改,不再按 dt 自增):盘边几乎静止,越靠里转得越快,这才是水槽里那个漩涡。记忆星与连线的位置每帧用同一个公式重算(`_nodeTheta`),闪烁的星沙也一样 —— 否则它们会相对盘面滑动,一眼就能看出是两层东西贴在一起。

代价是每帧 32 次 `clip` + `drawImage`(而不是一次)。1400×900 实测:每帧中位 **4.9ms**、p90 **6.0ms**、p99 **8.3ms**,60fps 的 16.7ms 预算内;**稳态没有长帧**,也没有「抽一下」—— 重烘只在数据、尺寸、悬停高亮这类**内容**变化时发生(600 点实测:硬件加速约 56ms,软件渲染的 headless 约 123ms),滚轮缩放和转视角都不重烘。节点屏幕坐标每帧按当前相机重算,所以旋转之后悬停命中仍然精确。

> 试过但没用的方案:按半径给整张位图做非均匀缩放(不是旋转,是拉伸,看到的是一团橡皮);逐粒子在 CPU 上算差速(五万点 × 每帧投影,掉到 7fps);只把连线与节点差速、星沙不动(盘和点会分离)。分环贴回是唯一在 Canvas 2D 里又能保住 5ms 又能真的差速的做法。


三项都即时生效并落盘。**配置里的 `sea.depth` / `sea.autoRotate` / `sea.perspective` 只是首次打开时的出厂值**——你在面板里动过之后以浏览器为准。

### 面板细节

- **点是记忆,线是联想**:记忆类型各有配色(巩固层五类 + 各记忆源分色族,共 22 类;图例只显示前 7 类,其余合并),线的亮暗就是联想强度;
- **越用越像大脑**:节点少时是零星星点,几百条之后边缘因为密度自然形成亮的皮层带、内部保持通透——形状是**点自己长出来的**,不画任何 3D 网格;
- **零记忆时留一个很淡的虚线框架**,像一张还没开始填的蓝图;到 140 条左右框架完全消失(3D 下框架还会随视角淡出,正面才看得见);
- **可以问它**:搜索框按内容过滤,悬停看记忆卡片,底部时间轴能回放「这颗大脑是怎么长出来的」。

技术上刻意做到**零依赖、零构建**:Canvas 2D + 五个 ES 模块(`sea-core.js` 几何、`sea-view.js` 2D、`sea-view3d.js` 3D、`sea-view-nebula.js` 星云、`sea-app.js` 接线),900 条以内 2D 稳定 60fps;连线计算是扁平化稀疏余弦(实测 360 条 518ms → 56ms、1200 条 8033ms → 345ms,边集与边权逐条一致);3D 模式下按帧耗时自动降级(连续 12 帧均值超 22ms 就先减边到最强 600 条、再只画点)。面板是一个同源 iframe,指向宿主注册的 `/recall-rebuild/sea/`;宿主侧只做静态文件与一个 JSON 数据端点,带完整的信任 fence(只认本机回环 / 部署声明的可信域,拒绝跨站),整层只读。

> 装插件后需要**完全退出并重开 DSH 桌面端**面板才会出现(客户端 bundle 在启动时装配)。设计取舍与实现细节见 [docs/memory-sea-brain.md](docs/memory-sea-brain.md)。

## 设置页:在 DSH 里直接改开关

装好后打开 DSH 的**设置**,左侧导航会多一页 **回忆重建**(图标和识海面板同一个星点)。顶部先是一句话:觉得好用点个 star,遇到问题留言;下面才是真正在用的东西:

- **一张运行统计**:轮数 / 命中 / 重建成功 / 注入 / 替换 / 截断 / 部分 / 错误,顺带算出注入率与命中率。判断「这两天的回忆到底变没变好」不用再翻日志。统计是**跨重启累计**的(`~/.dsh/recall-rebuild/logs/stats.json`),标题旁会注明口径 —— 只读进程内存的话每次重启都从 0 开始,看起来像插件从没工作过;页面每 15 秒自动刷一次,且只重画统计区,不会冲掉你正在改的开关;
- **14 个常用开关**,按三组排:重建(开关 / 预取 / 预取降级 / 降级预算 / 等模型开口 / 输出字数)、注入与巩固(注入方式 / 字数上限 / 巩固开关 / 碎片下限 / 相关性门槛 / 改口阈值 / 容量上限)、识海;
- **每个开关都写着当前值和宿主配置值**:你改过的行右边会有「已覆盖」小徽章,鼠标停上去能看到 `cordis.yml` 里写的是什么;
- **一键还原**:底部「还原改动」把所有被覆盖的项清回宿主配置,不用手动删文件。

实现上有个必须说清的取舍:**插件的配置是宿主在启动时传进来的,插件没有写回宿主的通道**。所以设置页不直接改 `cordis.yml`,而是往插件目录(`~/.dsh/recall-rebuild/override.json`)写一份**覆盖层**,下次启动时合并到宿主配置之上。由此三条边界:

| 事项 | 行为 |
| --- | --- |
| 生效时机 | 保存即落盘,但**必须重启 DSH** 才生效(页面会明确提示) |
| 可以改什么 | 只覆盖白名单里的 14 个字段,其余一律不动 |
| 写坏了怎么办 | 覆盖文件缺失 / 不是对象 / JSON 坏掉,一律当作没覆盖,绝不因为一个坏文件让插件起不来 |

覆盖值同样是「越界就丢」:数字超出范围、枚举不在选项里、类型不对,保存时直接拒绝并提示,不会写进文件。

### 设置里没有「回忆重建」这一页

先确认三件事,顺序就是从近到远:

1. **有没有重启**:客户端 bundle 只在 DSH 启动时装配,热加载不会补上导航行。
2. **插件目录里的客户端文件是不是新的**:装完之后跑一次 `node scripts/sync-plugin.mjs`(或重装插件),然后看 profile 下 `node_modules/dsh-recall-rebuild/lib/client.js` 里有没有 `settings.section`。`lib/` 是手写预编译文件、不在 tsc 产物里,同步脚本 0.1.30 之前只镜像 `ui/` 与 `dist/` —— 服务端更新了、客户端还是旧的,表现就是「页面上什么都没有」。
3. **包清单里有没有声明设置相关的宿主模块**:`package.json` 的 `dsh.client.inject` 必须包含 `@deepseek-ai/dsh-client-ui-settings`、`@deepseek-ai/dsh-client-ui-slots`、`@deepseek-ai/dsh-client-ui-settings-plugins`。缺了宿主就不会声明 `settings.section` 槽,而插件是「等槽出现才注册」,于是静默地什么都不发生 —— 不报错、不告警,只是少一页。`verify-sea.mjs` 里有三条断言专门盯这个。

## 观测:怎么判断重建是否真的更好

每轮运行后,打开日志目录(`~/.dsh/recall-rebuild/logs/`):

- **`recall-YYYY-MM-DD.log`**:每轮一行 JSON,同一轮里 `fragments`(原始检索碎片)与 `rebuilt`(重建后片段)并排——直接对比同一份记忆的两种呈现,自己判断哪种更「像人」;
- **`stats.json`**:累计轮数 / 命中轮 / 重建成功 / 注入 / 替换数,看重建的覆盖面和替换率。

字段速览:`round` 轮次、`userKey` 当前 IM 用户、`hitCount` 命中数、`memoryIds` 依据记忆 id、`fragments` 原始碎片、`rebuilt` 重建片段、`injection` 注入方式(`replaced` 原位替换了本插件上一版注入 / `appended` 追加在末尾 / `none` 未注入)、`latencyMs` 耗时、`error` 跳过原因。

> 想运行时真·对比(同一轮同时看到原文召回与重建片段),把 `inject.strategy` 设为 `append`;想零成本对比,看日志即可。

## 检索质量:中文为什么召不回来

底层记忆库里中文占绝大多数,而 SQLite FTS5 的 `unicode61` 分词器**把一整句中文当成一个词元**。原来的查询构造直接用句子里切出的 token 拼 `AND`,于是「用户说他最近特别喜欢吃火锅」这条记忆,用「火锅」「吃火锅」「深夜」去查**全部 0 命中**——记忆存进去了,但永远召不回来。

修法不是换分词器(trigram 对 2 字词同样失效),而是**在应用层把查询切开**:

1. **分词**:拉丁词(过滤停用词)+ 中文二元组(过滤高频虚词二元组)取并集;
2. **五路召回**:① 严格 FTS(AND,精度最高,权重 1)② 宽松 FTS(OR,扩召回,0.8)③ LIKE 覆盖度打分(整词兜底,1)④ 单字覆盖(unicode61 下唯一能救换说法的通道,0.6)⑤ **字符 n-gram 语义余弦**(跨同义改写,0.7);
3. **RRF 融合**(Reciprocal Rank Fusion,`k=60`):按「各路名次」而不是「各路分数」合并——分数不可比,名次可比;
4. **语义精排**:对融合后的头部候选再算一次「RRF 名次分 + 0.8 × 余弦」。只加通道不加精排,语义通道捞回来的同义改写会被字面通道的顺序稀释掉(实测 65.0% → 精排后 70.0%)。

第 ⑤ 路值得单独解释:DSH 的 LLM 服务不提供 embedding 接口,引入本地嵌入模型又会破坏「零运行时依赖」这条铁律。折中方案是把**字符 n-gram 频次当向量维度**做余弦相似度(拉丁词权重 1、中文二元组 1、中文单字 0.4)——它不是语义模型,但足以把「女朋友 / 对象」「医生 / 值夜班」这类**同义改写**捞回来,零依赖、毫秒级、可离线复现。真正的语义模型仍要由上游插件提供 —— 但**上游已经算好的向量可以直接用**:`memory-vector`(`@restregular/dsh-memory`)会把 BGE-M3 向量落在同名 `.vec` 边车里(首行是模型与维度身份头),本插件读出后做余弦邻居扩展,依旧零依赖、零模型、不联网。身份头缺失或模型不一致时整份不采信 —— 拿两个模型的余弦比大小没有意义。

配套评测脚本 `scripts/eval-recall.mjs` 用 40 条中文记忆 + 换说法查询(不是原文子串)跑 before/after:

| 实现 | recall@5 | MRR@5 | 未命中 |
| --- | --- | --- | --- |
| 旧分词(整句一个词元) | 0.0% | 0.000 | 40/40 |
| 新分词(拉丁词 + 中文二元组) | 47.5% | 0.412 | 21/40 |
| + 宽松 OR 通道 | 47.5% | 0.412 | 21/40 |
| + 单字覆盖通道 | 62.5% | 0.533 | 15/40 |
| + 语义通道(不精排) | 65.0% | 0.596 | 14/40 |
| + 语义精排(当前) | **70.0%** | **0.615** | 12/40 |

剩下 12 条属**零字面重叠**(如「我这个配置跑得动 Docker 吗」对「MacBook Pro 14 寸 M2 Pro 芯片」)或需要真实语义理解(「我室友白天在家睡觉」对「夜班护士」)。字符 n-gram 已经是「自己算」的极限;再往上要么由上游插件把向量算好(见 ⑤ 的 `.vec` 边车通道),要么本插件引入嵌入模型——后者会破坏「零额外依赖」,不做。

**prime 之外的 17 个源共用同一个检索出口 `rankDocHits`**:词元覆盖 / 单字覆盖 / 字符 n-gram 余弦三路候选 → RRF 融合 → 语义精排 → 时效衰减,条目自带上游稠密向量时再补一路邻居扩展。其中 15 个源(`makeTextStore`)在 v0.1.15 补齐了这三路,`palace` 与 `dsh-memory` 当时漏在外面 —— 它们各抄了一份「命中词数 × 长度归一化」打分,v0.1.15 的提升一点没吃到,而评测也只覆盖 prime 与通用源,这条脱节没有任何数字看住。现在两者改走同一出口,同一批 40 条中文 fixture 上:

| 路径 | recall@5(旧打分) | recall@5(当前) | MRR@5(当前) |
| --- | --- | --- | --- |
| `makeTextStore`(15 个源) | 47.5% | **70.0%** | 0.625 |
| `palace`(Markdown) | 47.5% | **70.0%** | 0.594 |
| `dsh-memory`(JSON) | 47.5% | **70.0%** | 0.625 |

三路的未命中集合完全一致(`m06/m08/m10/m11/m16/m22/m24/m27`),都是零字面重叠。闸门 `npm run test:eval` 对四条路径分别卡 0.65,任何一侧退化都会被单独的数字看住。

## Roadmap

- [x] 主流记忆源 adapter(一次覆盖 18 个插件 + 多库融合)—— v0.1.13;
- [x] `dsh-auto-memory` adapter(纯 Markdown 单文件 + frontmatter,墓碑/禁用/过期过滤);
- [x] `dsh-memory-gate` adapter(SQLite `memory/cbdc.sqlite`,表 `claims`):列名落在通用嗅探里,零专用解析即可接上,墓碑态 `tombstoned` 会被过滤;
- [ ] `dsh-memory-vault` adapter(按需):数据在 `storages/dsh_memory.json` 的 `unit.tables.entries`,与 `@max-null/dsh-memory` 共用 `storages` 目录且同叫 `dsh-memory`,盲接有读到别人库的风险,等真在用的人提需求再做;
- [ ] ~~`@openviking/dsh-memory-plugin`~~:它没有本地库(远端 HTTP + MCP,凭据在 `~/.openviking/ovcli.conf`),与本插件「只读本地文件、零依赖」的定位正面冲突,**明确不做**;装了 `dsh-mnemon-provider-openviking` 的话已经通过 mnemon 源间接覆盖;
- [x] IM 用户级命名空间隔离(跨 QQ/微信的同一人记忆共享)—— v0.1.3;
- [x] 重建质量可观测(每轮 JSONL 日志 + stats)—— v0.1.4;
- [x] 睡眠巩固 / 联想扩散(聚类 → LLM 抽象 → 联想 → 遗忘)—— v0.1.5;
- [x] 巩固层交互命令(list / now / edit / forget)—— v0.1.6;
- [x] 中文检索修复(二元组分词 + 五路 RRF 融合,recall@5 0% → 70.0%)—— v0.1.7/v0.1.8;
- [x] 时效衰减(半衰期 30 天)+ 跨轮去重(30 分钟窗口)—— v0.1.7;
- [x] 遗忘真正生效 + 命中落盘批量化 —— v0.1.7;
- [x] CI(typecheck + 运行时验证 + 召回评测闸门,Node 22/24 矩阵)—— v0.1.7;
- [x] 语义召回通道(字符 n-gram 余弦 + 精排,62.5% → 70.0%)—— v0.1.8;
- [x] 遗忘可逆(dormant 双向唤醒 + 命中抬升置信度)—— v0.1.9;
- [x] 改口覆盖(supersede)+ 联想边半衰期衰减与两跳扩散 + 重复观察强化 —— v0.1.9;
- [x] 联想扩散修复(生产边权恒为 1 而门槛取 2 导致扩散从不触发)—— v0.1.10;
- [x] 联想边按簇连边 + 重复观察累加边权 —— v0.1.11;
- [x] 注入改为追加在批次末尾(旧实现切碎提示词缓存前缀)—— v0.1.12;
- [x] 召回查询自注入回流修复 + 通用源定时重读 + 日志按天保留 —— v0.1.14;
- [x] 通用源检索质量对齐 prime(recall@5 47.5% → 70.0%,闸门 0.45 → 0.65)—— v0.1.15;
- [x] 记忆识海可视化(侧边栏面板:巩固层投影成深空点云,皮层随密度自然浮现)—— v0.1.16,0.1.17 修正槽位注册顺序;
- [x] 记忆识海双数据源(原始 / 巩固一键切)+ `MemoryStore.list()` 枚举原语 + 原始层连线现算 —— v0.1.19;
- [x] 记忆识海 3D 模式(同一套 (u,v) 只加一个 z,轨道相机 + 500ms 飞入纵深 + 记住模式与相机角度 + 按帧耗时自动降级)—— v0.1.21;
- [x] 3D 参数面板(厚度三档 / 闲置自转 / 透视强度,即时生效并落盘)—— v0.1.22;
- [x] 修 3D 在真实宿主里首帧抛 `ReferenceError: FISSURE is not defined`(渲染器漏 import,静态检查与 2D 截图都发现不了)+ verify 增加「模块导入完整性」守卫 —— v0.1.23;
- [x] 识海 17 源配色分组(11 类 → 22 类,按色族区分,图例只显示前 7 类、其余合并)—— v0.1.24;
- [x] 稠密向量通道(读上游插件自己算好的 `.vec` 边车做邻居扩展;不引入模型、不联网、零依赖)—— v0.1.27 补齐路径与阈值;
- [x] 性能与延迟(识海原始层连线改扁平稀疏余弦,1200 条 8.0s → 0.24s;重建移出 `agent/pre-step` 改下一轮预取;修原始层「先取最老 N 条再挑最新」的双截断)—— v0.1.25;
- [x] 修 v0.1.25 的注入率回退:预取未命中时降级为当轮阻塞重建(`rebuild.prefetchFallback`),`timeoutMs` 2800 → 8000(实测 p50 6.4s,2800 让全部重建超时),预取 TTL 10 → 30 分钟 + 相似 id 集合的近似命中(Jaccard ≥ 0.2 / 20 分钟内)—— v0.1.26;
- [x] 修 `rebuild.enabled=false` 的语义(原实现整段跳过,连巩固与检索都不再发生;现只降级为原文注入)、检索 query 过滤工具输出污染(`[tool/...]`/`[event/...]`/`[dsh-...]` 前缀)—— v0.1.26;
- [x] 巩固层可信度:命中抬升 0.05 → 0.02(原值让 74% 的记忆顶在 0.95 上限)、同前缀簇合并、跨轮语义补边、容量淘汰按 keepScore 而非纯时间 —— v0.1.26;
- [x] 修巩固层「垄断回忆」:active 条目加相关性门槛(`consolidate.activeMinSimilarity` 0.2,拿真实碎片回放标定)、`priority` 从恒 10 改为按相似度 6–10、底层碎片 / 巩固直取 / 联想扩散**分池配额**(原先一次全局排序会把检索结果整体挤出);`touch` 挪到「真的用上了」之后(原先每轮无差别 touch 整份列表,`dormant` 在生产环境恒为 0);重建 prompt 的字数要求改为跟随 `maxOutputChars`;重建失败降级为原文碎片注入;阻塞补做独立预算 `prefetchFallbackTimeoutMs` 3500;巩固层存储容量淘汰 `consolidate.maxEntries` —— v0.1.27;
- [x] 修「被掐断的重建被当成完整回忆」:模型流在 abort 之后若**平静结束**(不抛异常),`await streamText(...)` 正常返回就直接走成功路径,`timedOut` 标志蓄好了却没人看 —— 2026-12-01 重启后的首轮就是这样注入了 44 字的半句话,而日志里 `truncated` / `partial` 全空,看起来像「模型正常写完」。翻历史日志,23 次有正文的重建里 7 次(30%)结尾是断句。现在成功路径先看 `timedOut`:够长(≥ 60 字)保留正文并标 `partial: true`,不够长则记 `timeout` 返回空、交给「重建失败降级为原文碎片」—— v0.1.28;
- [x] 修「近重复不收敛」:改口判定补一条「同一件事的措辞漂移」通道(虚词互换才放行、实词与数字替换一律出局、单侧差异 ≤8 字),并让它与「整句是另一句的一部分」互斥——原先两道闸互补留洞,同一件事的四种说法可以长期并存;新增 `findDuplicatePairs` 在巩固时按 `keepScore` 收敛存量近重复(只标 `superseded`,可 `edit` 翻案);设置页(13 个开关 + 运行统计 + 一键还原)与 README 二次开发反馈入口 —— v0.1.29;
- [x] 修「设置页装好了却看不见」:两个独立原因,都静默。一是 `dsh.client.inject` 没声明 `ui-settings` / `ui-slots` / `ui-settings-plugins`,宿主就不会声明 `settings.section` 槽,而插件是「等槽出现才注册」—— 槽永不出现,回调永不执行,界面上零报错;二是 `sync-plugin` 只镜像 `ui/` 与 `dist/`,漏掉手写的 `lib/client.js`,于是每次同步后服务端是新的、客户端还是旧的。现在补齐声明、镜像列表加 `lib`、`verify-sea.mjs` 加三条断言盯住声明 —— v0.1.30;
- [x] 设置页收尾三件事:运行统计改为「本进程 + 落盘累计」合并展示(`readStatsFile` 读 `logs/stats.json`,逐字段取 max,坏数据归零不透传),页面每 15 秒自刷一次(隐藏标签页跳过、表单有未保存改动时不动);去掉「记忆识海 →」入口(识海页本身没打磨好,不该当门面);顶部文案改成口语化的一句请求 + 说清反馈该带复现步骤 —— v0.1.31;
- [x] 修「运行统计每次重启被擦成 1」:`RebuildLogger` 构造函数从不读回 `stats.json`,`flushStats()` 又拿内存那份整体覆盖 —— 七份日志合计 94 轮,盘上只剩 1。现在构造时用 `readStatsFile` 播种、落盘前用 `mergeStats` 逐字段取 max(两份描述同一段历史,相加会重复计数),并补 `resetStats()` 直接写盘点零(不能走 `flushStats`,否则 max 会把旧值读回来)—— v0.1.32;
- [x] 修「近重复收敛不掉」:门槛不是原因(实测 containment 0.909–0.955,全在 0.85 之上,降到 0.75 配对数也不变),原因是 `judgeSupersede` 的 `sameFact` 与 `sameTemplate` **互斥** —— 「分两条链路」↔「有两条链路」这种纯虚词互换被判成 `sameTemplate=true / sameFact=false`,既进不了 `findTwin` 又进不了 `findSupersedePairs`,两道闸中间留洞。加第三维 `formVariant`,`findDuplicatePairs` 改判它,实库配对 2 → 3 —— v0.1.32;
- [x] 修「降级注入是原文堆砌」:同一条记忆的三种说法各占一行、`[lingshu]` 的用户原话与 `[mnemon]` 的整篇文档摘要一起塞进来、最后一行被 `slice` 砍成半句。`buildRawInjectionText` 改为 priority 降序 → `similarity ≥ 0.75` 去重 → 两趟铺设(每类配额 60% 防独占,余量由别类补满)→ 句读截断,句读太靠前则整条丢弃 —— v0.1.32;
- [x] 修「预取未命中白等 3.7–4.2 秒」:96 轮回放显示 3500ms 预算内 LLM 重建**一次都没完整成功**(成功的 3 次 4194/4323/5005ms),8 次补做里 6 次最终也只是原文碎片 —— 等与不等产出等价。新增 `rebuild.prefetchFallbackMode`(默认 `raw`:0 等待原文直出 + 照常排后台预取;`wait` 旧阻塞行为;`skip` 旧空一轮),移除旧布尔 `prefetchFallback` —— v0.1.32;
- [x] 修「重建常常失败」:25 轮带计时的日志显示失败的那几次**不是写不完,是还没开口** —— 4186~4194ms 只出 44~97 字,按实测 130~170 字/秒只要 0.6 秒,其余全花在首字之前;而成功的两次是 4323/5005ms 出 558~725 字。新增 `rebuild.ttfbTimeoutMs`(默认 4000),它是 `timeoutMs` 的**子闸**:首字迟迟不来就提前收手,首字到了只撤闸、生成仍受总超时约束(第一版写成两段独立预算,最坏 ttfb+timeout=12s,比改造前更慢,已推翻)。`RebuildDiagnostics` 加 `ttftMs`/`genMs`/`chars`/`timedOutPhase` —— 只记「超时」等于没说,两段的修法相反 —— v0.1.33;
- [x] 修「84% 的条目会在同一天集体休眠」:旧逻辑「置信度 ≥ `confidenceThreshold` 就永不休眠」,而 339 条 active 里 284 条(83.8%)卡在 0.35、条目又多建于 11 月底,按旧逻辑 12-27~12-31 五天内整库会一起睡着。改为置信度只决定**睡多晚**:窗口 = `dormantDays × (1 + 4×(confidence − confidenceThreshold))`(0.4→30 / 0.65→60 / 0.9→90 天);一次扫描最多睡活跃条数的 10%(至少 4 条,`forgetSleepBudget`)把雪崩摊到多轮;`reinforceMany`/`revise` 现在刷新 `lastRecalledAt`,否则刚被重新确认的老条目仍按 `createdAt` 算年龄、确认了也救不回 —— v0.1.33;
- [x] 修「遗忘只挂在巩固轮上」:线上 pending 长期卡 27~31 条(门槛 40),巩固一轮都不跑,遗忘扫描跟着停摆 —— 这才是「没有任何条目休眠」的直接原因。新增 `consolidate.pendingMaxAgeMs`(默认 12h:条数不够但积压够久也放行),并把遗忘扫描拆成独立的 `runForgetScan`,调度侧在「不该巩固」时也跑(巩固轮内部已扫,不重复跑,否则两次预算叠加等于限流放宽一倍)—— v0.1.33;
- [x] 修「置信度全是 0.35」:352 条里 295 条(84%)并列 0.35、彼此毫无分辨力,而 0.35 恰好在遗忘阈值 0.4 之下 —— 「凑两句话的模糊印象」和「四条互相印证的事实」待遇相同。根因是 `calcConfidence(n) = min(0.9, 0.25 + 0.1n)` 只吃碎片数。加证据支撑项:`calcConfidence(n, support?)`,`bonus = 0.25 × (clamp(support,0,1) − 0.3) / 0.7` 钳非负、封顶 0.95,`support` 用 `evidenceSupport`(平均而非最大,取最大会被近乎重复的碎片顶满)。存量条目不自动重算,下次被巩固命中时按新公式更新 —— v0.1.33;
- [x] 星云第三态 + 涡旋差速旋转(静态层按盘面坐标烘一次,每帧切 32 环、每环自己的角,`omegaRel` 让盘心比盘边快 1.75 倍;剪切从呼吸式改为单调饱和,tanh 到 60° 停住;整盘刚性自转已去掉,屏幕上只剩一套旋转;相机转动与滚轮缩放都不重烘)—— v0.1.34,v0.1.36 补正;
- [ ] 记忆的增改删写入流水线(ADD/UPDATE/DELETE 判定),欢迎提 issue。

## 局限(如实声明)

1. **只增强召回/呈现层**:底层库捕获了什么,重建就基于什么;库缺字段(如没有情绪标注)时,重建不会凭空造出它。
2. **用户隔离是观察式启发式,非底层强隔离**:底层记忆库(prime 等)没有 IM 用户字段,本插件靠「谁在会话中命中过这条记忆,它就归谁」建立归属。因此:`auto` 模式防得住「已明确归属他人」的记忆,防不住「从未被命中过的无主记忆」(它们默认可见,命中后归位);`strict` 模式从零记忆起步,聊过的话题才开始归位。需要强隐私隔离且不介意冷启动时用 `strict`。
3. **用户识别依赖桥接插件约定**:优先解析 `<dsh_im_source>` JSON(senderId/chatId/threadId/botId),兜底常见字段(senderId/userId/openid/fromUser);不同桥接字段不同时用 `user.sourceTagPattern` 覆盖。识别不到用户(桌面会话)时不做隔离。
4. **幻觉受控但非零**:重建 prompt 明确禁止编造碎片外事实,但 LLM 仍有漂移概率;注入标注记忆依据 id 便于审计。需要强事实的场景可关掉重建(`rebuild.enabled=false`)——那时注入的是检索到的原文碎片,不再经过 LLM 改写。
5. **token 消耗**:每轮召回命中即产生一次重建调用(通常百级 token),由宿主模型路由计费;巩固只在空闲且碎片达标时发生,每次几十~几百 token。
6. **日志零成本但非自动诊断**:日志只记录事实(碎片/重建/耗时/跳过原因),不做好坏判定;用户可对比判断,或切换 `inject.strategy=append` 运行时对比。按天日志由 `observability.retainDays`(默认 30 天)兜住磁盘,只删自己命名的 `recall-YYYY-MM-DD.log`。
7. **非 prime 源的可见性有延迟**:17 个非 prime 源把条目读进内存换检索速度,新写入的记忆最多 `sourceRefreshMs`(默认 60s)后才召回得到;重读失败或读到空时沿用旧快照(宁可旧一点,不要检索突然全空)。prime 是每次实时查库,不受此限。
8. **巩固层是启发式蒸馏,非底层改写**:聚类基于 2-gram 相似度(可能把近义不同词的两条碎片分到不同簇);LLM 抽象有轻幻觉风险(已在 prompt 禁止编造);dormant 只是召回降权,不会删底层库、也不会在本插件内物理删除。唤醒同样依赖字符相似度——换了说法重新提起旧事时可能唤不醒,此时用 `/recall-rebuild list --all` 找到它再 `edit` 一次即可。
9. **改口判定是字面启发式,不是逻辑推理**:靠「字符子序列对齐后差异段的形状」判断——只有「等长单槽替换(≤6 字)」才算改口,整句是另一句的一部分(「用户的妈妈住在杭州」→「用户住在杭州」)、整块换掉(「想换工作」→「已经换到新公司了」)都不算。仍然会错的两处:①措辞差别太大时判不出覆盖,两条并存,用 `list` 找到旧的 `forget` 掉即可;②**槽位是否单值需要语义知识**——「喜欢冰美式」和「喜欢手冲咖啡」可以并存(多值槽位),「住在杭州」和「住在成都」不能(单值槽位),字面相似度给不出这个区别,目前会把前者也判成改口。这是已知边界,如实写进评测脚本的「字面不可判定」一栏。
10. **非 prime 源与 prime 共用同一套融合方法,但底层通道仍不等价**:v0.1.15 起 `makeTextStore` 补齐了词元 / 单字覆盖 / 字符 n-gram 语义三路召回 + RRF 融合 + 语义精排,`palace` 与 `dsh-memory` 随后也并到同一个出口,同一个 40 条中文评测集上三者 `recall@5` 都是 **70.0%**(旧打分 47.5%),与 prime 持平。但结构差别仍在:prime 有 SQLite FTS5/BM25 与倒排索引,其余源是把条目读进内存后线性打分,语料上万条时检索延迟会随条数线性上升(见局限 7 的重读代价)。评测闸门 `npm run test:eval` 对 prime / 通用源 / palace / dsh-memory 四路分别卡 0.65。
11. **交互命令依赖宿主命令服务**:支持 `/` 命令的界面(桌面/Web UI)都有;无命令服务的组合(如 headless)下命令静默不注册,插件其余功能不受影响。
12. **巩固层的相关性判定是字面相似度**:`activeMinSimilarity`(默认 0.2)用中文 2-gram Jaccard 判断「这条巩固记忆和当前话题有没有关系」。它对长度差敏感 —— 「用户对芒果过敏,吃芒果会起疹子」与「这次去成都吃芒果要注意什么」只有 **0.087**(过不了门槛),与「我吃芒果好像会起疹子」有 0.278(能过)。所以换了说法、或者话题只是间接相关时,该条记忆会被挡下。这是「宁可少注入也别注入跑题内容」的取向,`activeMinSimilarity=0` 可退回旧的无条件注入。
13. **识海是可视化,不是分析工具**:它能让你一眼看出「密不密、偏不偏、哪一片在长」,但**不提供**记忆的增删改、不解释某条边为什么存在、不做聚类质量评估。要动记忆用 `/recall-rebuild` 命令;要判断巩固质量用 `test:consolidate` 的标注集评测。另外面板按 `sea.maxNodes`(默认 1200)截断,**超出时按 `keepScore`(置信度 × 命中次数 × 90 天半衰的新鲜度)淘汰分数最低的**——所以它画的是「最值得记住的 1200 条」,不是全量。
14. **3D 的立体感是视觉线索,不是真实深度**:点的 z 是按皮层/体积规则生成的造型,不是记忆之间的真实距离;3D 里「离得近」不代表语义相近。亮度与尺寸随深度衰减(dist=5 时透视本身只差约 11%,所以立体感主要靠这两条线索),关掉雾效或把视距拉大后画面会明显变平。
15. **置信度仍以「来源碎片数」为主,只补了一个证据支撑项**:`calcConfidence(n, support?) = min(0.95, min(0.9, 0.25 + 0.1n) + bonus)`,n 是同簇碎片数,`bonus = 0.25 × (clamp(support, 0, 1) − 0.3) / 0.7`(钳到非负,最高 +0.25)。`support` 是簇内碎片与本条陈述的平均相似度(`evidenceSupport`,取平均而非最大 —— 取最大会被一条近乎重复的碎片顶满)。
  为什么加这一项:旧实现只看碎片数,线上 352 条里 **295 条(84%)并列在 0.35**,彼此完全没有分辨力,而 0.35 恰好卡在 `confidenceThreshold`(0.4)之下 —— 于是「一条只能凑两句话的模糊印象」和「四条互相印证的事实」在遗忘面前待遇相同。加支撑度之后,同一碎片数下证据更一致的那条分更高。
  仍然**不是**综合评分:碎片数以外的信号(一致性、情绪强度)本插件拿不到,硬凑等于把「猜」写成「知道」。要区分「常被提起」与「只提过一次」依旧靠 `touchCount`(每次召回 +0.02)与重复观察的 `reinforceMany`(+0.1)。存量条目不会自动重算 —— 它们在下一次被巩固命中时按新公式更新。

## 开发与验证

```bash
npm install
npm run typecheck         # tsc --noEmit
npm run build             # 编译到 dist/
npm test                  # build + scripts/verify.mjs(516 条运行时断言)
npm run test:eval         # 中文召回评测,prime 与通用源的 recall@5 任一低于 0.65 直接失败
npm run test:consolidate  # 巩固层评测(改口/强化/唤醒/扩散的标注集指标)
npm run test:sources      # 18 种记忆源适配层冒烟测试(造假数据 + 隔离 HOME,不碰本机真实记忆)
npm run test:all          # 全部串跑(CI 跑的就是这套)
npm pack --dry-run        # 检查发布包内容
```

> `dist/` 是**提交进仓库**的:宿主以 `file:` 链接方式装载本插件时直接读 `dist/`,不构建就没有新代码。改完 `src/` 必须 `npm run build`(或 `npm test`,`test` 会先 build)并连同 `dist/` 一起提交,否则线上跑的还是旧逻辑。`npm pack` / `npm publish` 前有 `prepack` 自动构建。

单独的识海验证:`node scripts/verify-sea.mjs`(**154 条**断言,覆盖几何 / 2D 渲染 / 3D 渲染 / 星云渲染 / 参数面板 / 模块导入完整性 / 宿主接线 / 配置透传 / 原始层连线快路径与逐对余弦的等价性),`node scripts/verify-sources.mjs`(**53 条**,适配层)。

两个联调用的辅助脚本(不随包发布):

```bash
node scripts/serve-sea-demo.mjs 8791 1200   # 起一个裸 http 服务,把识海面板挂在合成数据上(端口、节点数可调)
node scripts/sync-plugin.mjs                # 把 dist/ 与 ui/ 同步到本机 DSH 插件副本,改完不用重装就能在面板里看到
```

`serve-sea-demo.mjs` 用来在浏览器里单独调面板(不用开整个 GUI);`sync-plugin.mjs` 解决的是「源码改了但面板没变」——DSH 从 `<profile>/node_modules/dsh-recall-rebuild` 加载插件,不同步的话读的还是旧副本。目标目录取 `DSH_PLUGIN_DIR` 或第一个参数,缺省是 Windows 桌面 profile;它连 `package.json` 一起同步,否则副本版本号会一直停在旧版。

`scripts/verify.mjs` 覆盖:导出与 Config 默认值、`sanitizeFts`、FTS 命中与 LIKE 兜底、palace(Markdown)与 dsh-memory(JSON)适配器、命名空间隔离、可观测日志、巩固层聚类/遗忘与唤醒、改口覆盖(supersede)与注入判定、联想边半衰期衰减与两跳扩散、重复观察强化与置信度动态化、命令解析、时效衰减、RRF 融合与排序、跨轮去重、字符 n-gram 语义通道与精排、召回查询剔除自身注入(P0 回归)、通用源重读与日志保留、通用源多通道召回、打分长度归一化、未知源显式标注与 `sources` 子命令、预取降级与近似命中、`rebuild.enabled=false` 只关重建、检索 query 的污染过滤、同前缀簇合并与跨轮语义补边、容量淘汰的 `keepScore`。它 import 的是 `dist/`,所以必须先 build。

`scripts/verify-sea.mjs` 覆盖识海这一层:[1] 静态资源与路由、[2] 数据端点形态、[3] 2D 几何(placeNode 的拒绝采样与皮层分布)、[4] 2D 渲染器接口、[5] 配置透传、[6] 3D 几何(`placeNode3D` 与 `placeNode` 的 (u,v) 逐位相同、z 不越界、纵向裂留缝、`orbitPoint` 恒等与 180° 取反、`clampPitch` / `wrapYaw` / `perspective`)、[7] 双渲染器接线(两张画布、3D 默认隐藏、模式与相机键、URL 参数)、[8] 3D 参数面板(⚙ 开关、浮层、三档厚度、自转开关、透视映射到视距、拖动关自转并落盘)、[9] 包清单、[10] 星云第三态(第三张画布与默认隐藏、分段按钮、回正按钮、渲染器与相机接口、`sea.camNebula`、`?nebYaw=`、交叉淡入而不走 morph、星系几何符号 import 完整性),以及涡旋差速这一层(`omegaRel` 的公式与单调性、`RINGS` / `VORTEX_GAIN` / `SHEAR_MAX` / `SHEAR_PERIOD` 常量、剪切有界而不累加、`_drawDisk` 按环贴且环裁剪用 `moveTo` 断子路径、`_nodeTheta` 与 `_drawDisk` 用同一个角、静态层按盘面坐标烘)。

`scripts/verify-sources.mjs` 单独覆盖适配层:在临时目录里为每种源造出真实格式的假数据(SQLite 建表插行、Markdown front matter、JSON 数组、JSONL),断言**探测**(认得出装了哪些源、不误报)、**逐源打开并检索命中**、**墓碑过滤**(loci 的 `superseded` 不进结果)、**auto 多源 RRF 融合**、以及**未知 id 回退 auto / 空环境优雅降级**。测试期间把 `DSH_HOME`、`USERPROFILE`、`HOME` 全部指向临时目录,不会读到本机真实记忆。

评测闸门可用环境变量放宽/收紧:`EVAL_MIN_RECALL=0.7 npm run test:eval`(默认 0.65,当前实测 70.0%)。

`scripts/eval-consolidate.mjs` 是巩固层的标注集评测。改口覆盖、重复观察、遗忘唤醒、联想扩散这四件事全部建立在字符相似度阈值上,松一格误杀仍为真的记忆,紧一格漏判改口——没有标注集,调阈值等于蒙。它报三个数:

- **改口覆盖 / 重复强化**:30 对人工标注样本上的 P/R/F1(当前改口 F1 96.0%、强化 F1 100.0%)。其中 3 对属于**字面判不出来**的样本(「喜欢冰美式」vs「喜欢手冲咖啡」),单独列出、不参与评分,也不假装解决了;
- **遗忘可逆 / 联想扩散**:端到端跑一遍(45 天后休眠 → 重新提起 → 唤醒 → 注入;强边一跳/两跳到达、90 天后淡出),用行为断言而不是分数。

## 二次开发与反馈

这个插件的每一层都留了可替换的口子,想改的话不必从零读全部代码:

- **加一种记忆源**:实现 `src/sources/kit.ts` 里的适配器接口(探测 + 打开 + 检索三步),在 `src/sources/registry.ts` 注册一行即可,`auto` 会自动把它融进 RRF;`scripts/verify-sources.mjs` 里有 18 种源的真实格式假数据可以直接抄;
- **改重建行为**:提示词在 `src/rebuild.ts` 的 `buildRebuildSystem()`,取数三档在 `src/recall.ts` 的 `mergeConsolidated()` 附近;
- **改面板**:`ui/` 下是零依赖零构建的 ES 模块,`node scripts/serve-sea-demo.mjs 8791 1200` 能独立起一个裸服务调面板,不用开整个 GUI。

**二次开发或者部署时遇到的问题,欢迎到 [GitHub Issues](https://github.com/linkpain/dsh-recall-rebuild/issues) 留言**——贴上报错、日志片段(`~/.dsh/recall-rebuild/logs/`)和你的配置,一般能直接定位。觉得好用也欢迎给个 [star](https://github.com/linkpain/dsh-recall-rebuild),这是这类小插件最实在的鼓励。
## License

MIT

---

## English Overview

**dsh-recall-rebuild** is an *enhancer* for memory plugins in [DeepSeek Harness](https://github.com/deepseek-ai/DeepSeek-Harness) (DSH). Existing memory plugins such as `dsh-prime-memory` (SQLite), `@max-null/dsh-memory` (JSON) or `dsh-memory-palace` (Markdown) already handle *storage* very well — cross-session capture, distillation and persistence are mature, so install one first. This plugin does **not** duplicate that work; it enhances a single layer: **how memories are recalled** — instead of injecting raw snippets as-is, it has the LLM reconstruct them into contextual recollections, so "remembering" feels natural rather than like quoting a file.

What it does:

- Opens the existing memory store **read-only**, never writes, never touches the capture pipeline; **18 built-in adapters** cover the popular memory plugins, and `auto` opens **every** detected store and fuses them with RRF instead of picking a single winner;
- Before every model step, retrieves memory fragments and asks the LLM to **reconstruct** them into contextual, emotionally-toned recollection snippets (using only in-fragment facts — no fabrication);
- **Per-user memory isolation for IM (QQ/WeChat…)**: parses the `<dsh_im_source>` block IM bridge plugins attach, extracts `senderId`/`chatId`, and keeps each user's memories out of other users' recalls via an ownership index kept in its **own** directory. Modes: `auto` / `strict` / `off`; desktop chats with no detectable user are never filtered;
- Injects via `agent/pre-step` with `source.kind='plugin:recall-rebuild'`, so it is never re-captured by the underlying memory plugin; the injection is always **appended at the tail** of the message batch, so the byte-for-byte prompt prefix of consecutive steps stays intact and prompt caching keeps hitting;
- **Never blocks a conversation**: missing store, missing model route, timeout or rebuild failure all silently skip the step;
- **Observable rebuild quality**: every round appends one JSONL audit line (raw fragments vs rebuilt snippet side by side, injection mode / latency / skip reason) plus a throttled `stats.json` — zero extra injection, zero token cost;
- **Sleep consolidation + associative spreading**: while idle, accumulated fragments are clustered locally, LLM-distilled into stable memories (`stable-fact`/`pattern`/`preference`/`relationship`/`mood`), linked in a spreading-activation graph, and low-confidence long-unused entries decay to `dormant` — recall down-weighting, never deleted, and **reversible**: a dormant entry wakes when later fragments are similar enough, when it gets hit, or when you `edit` it. Link weights decay with a 30-day half-life and spreading goes two hops. When you change your mind ("I live in Hangzhou" → "I live in Chengdu") the new entry **supersedes** the old one — judged by character-subsequence ratio, so a one-slot change is caught where bag-of-words similarity would dilute it. Seeing the same thing again (nearly verbatim) raises the existing entry's confidence instead of creating a near-duplicate;
- **Manage long-term memories with slash commands**: `/recall-rebuild list [--all]`, `now`, `edit <id> <text>`, `forget <id>`, `sources`, `help` — same isolation rules; silently skipped when the host has no command service;
- **Zero infra cost**: no GPU/VM — rebuild calls go through the host's existing LLM routing, ~hundreds of tokens per hit; uses only Node's built-in `node:sqlite`.

### Memory Sea

A sidebar panel projects your memories as a deep-space point cloud — dots are memories, lines are associations; the denser the nodes, the brighter the rim, and after a few hundred it grows into the shape of a brain on its own (with a faint dotted scaffold while empty).

- **Two sources, one click apart**: **raw** (draws the underlying store directly — something to look at right after install, edges computed on the fly from character n-gram similarity) and **consolidated** (the stable entries produced by sleep consolidation, five colour-coded types, decayed association edges).
- **Three views**: **2D** is the front-on brain — easiest to read shape and distribution. **3D** pulls the same points apart along depth into a true volumetric cloud: **nebula** lays the same memories into a density-wave galaxy (four spiral arms, adjustable disc tilt, brighter bulge); it shares no coordinates with the other two, so it cross-fades in instead of morphing, drag to orbit 360° (with inertia), scroll to zoom, double-click or "回正" to reset. The disc does **not** rotate as one rigid body: the baked layer is re-drawn as **32 concentric rings**, each with its own angle (`omegaRel(r) = 0.75·(1−r)` ⇒ the core turns 1.75× faster than the rim, tapering to zero outside), so it reads as a **whirlpool** rather than a photo being spun. That shear is deliberately **bounded** — `SHEAR_MAX = 1.05 rad` on a 78-second sine — because unbounded differential winding shreds the arms into uniform fuzz within a couple of minutes. Optional idle auto-rotation (on by default, counter-clockwise, ↺/↻ in `⚙`) is integrated by `dt`, so the perceived speed is identical at 60/120/144Hz, and the camera never triggers a re-bake (32 clipped `drawImage` calls per frame, ~5.8ms median / 12.4ms p99 at 1400×900). Both share one geometry and palette — the 3D z is added on top of the exact same 2D placement, so switching makes the points **fly into depth** over 500ms instead of hard-cutting. The last mode and camera angle are remembered per browser.
- **3D parameters** behind the `⚙` toggle: **thickness** (0.42 flat / 0.60 realistic / 0.85 plump), **idle auto-rotate** (off by default; a manual drag turns it off so it never fights your input), **perspective strength** (soft ≈ near-orthographic and stable, strong = obvious near/far size falloff). All apply instantly and persist; the `sea.*` config values are only the factory defaults for a first visit.
- **Zero-dependency Canvas 2D**, steady 60fps up to ~900 nodes; 3D degrades gracefully by frame time (first fewer edges, then points only), strictly read-only, same-origin iframe with a full trust fence.

![Memory Sea: memories as a deep-space point cloud](https://raw.githubusercontent.com/linkpain/dsh-recall-rebuild/main/docs/images/memory-sea.png)

![Memory Sea 3D: the same points spread along depth into a volumetric cloud](https://raw.githubusercontent.com/linkpain/dsh-recall-rebuild/main/docs/images/memory-sea-3d.png)

![Memory Sea nebula: a four-armed disc rotating differentially around its centre](https://raw.githubusercontent.com/linkpain/dsh-recall-rebuild/main/docs/images/memory-sea-nebula.png)

**Who it's for**: DSH desktop-pet / virtual-character / companion users who want the bot to "remember like a person" rather than "quote a file", including characters bridged to QQ/WeChat.

Install (after any supported memory plugin):

```bash
dsh plugin --profile <your-profile> add dsh-recall-rebuild
```
