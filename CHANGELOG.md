# Changelog

本项目的所有重要改动都记在这里。格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/),版本号遵循 [语义化版本](https://semver.org/lang/zh-CN/)。

> v0.1.25 之前的条目是从 README 的 Roadmap 回填的 —— 那份列表本身就是最完整的变更记录。

## [Unreleased]

暂无。

## [0.1.33] - 2026-12-02

这一版按「先量、再改」的顺序修四件事:重建为什么常常失败、84% 的条目为什么会在同一天集体休眠、置信度为什么全是 0.35、没有待巩固碎片的日子里遗忘为什么一起停摆。

### Fixed

- **重建失败的真正原因是「还没开口」,不是「写不完」**。线上 25 轮带计时的日志里:完整成功的两次用了 4323 / 5005ms 产出 558~725 字;被掐断的三次分别 4194ms 只出 97 字、4186ms 只出 86 字、4194ms 只出 44 字。按实测生成速率(130~170 字/秒),97 字只要 0.6 秒 —— 那 3.6 秒全花在第一个字到达之前。原来的 `timeoutMs`(默认 8s)是一道总闸门,对「排队等首字」和「正在写」一视同仁,于是撞上模型排队时用户要等满 8 秒才被告知本轮没有记忆,最坏的等待全花在最没希望的那一半上。
  新增 `rebuild.ttfbTimeoutMs`(默认 4000):**首字闸是总闸门的子闸,不是第二段独立预算**。ttfb 预算内一个字都没到就直接收手;首字到了只撤这道闸,生成仍受 `timeoutMs` 总上限约束 —— 最坏总时长一分钟都不多。(第一版实现写成「首字后换成完整的 timeoutMs」,最坏会变成 ttfb+timeoutMs=12 秒,比改造前更慢,已推翻。)
  `RebuildDiagnostics` 同步加 `ttftMs` / `genMs` / `chars` / `timedOutPhase`:只记「超时」等于没说,因为「还没开口」和「写不完」的修法完全相反 —— 前者调 `ttfbTimeoutMs`,后者调 `timeoutMs` 或 `maxOutputChars`。
- **84% 的条目会在同一个到期窗口里集体休眠**。原判定是「置信度 ≥ `confidenceThreshold` 就**永不**休眠」,而线上 339 条 active 里有 284 条(83.8%)刚好卡在 0.35、低于 0.4 这条线,条目又多建于 11 月底 —— 按旧逻辑,2026-12-27 ~ 12-31 这五天里几乎整个库会一起睡着。这不是遗忘,是雪崩。
  改成「置信度只决定**睡多晚**」:实际窗口 = `dormantDays × (1 + 4×(confidence − confidenceThreshold))`,即 0.4 → 30 天、0.65 → 60 天、0.9 → 90 天。同时补两处:一次扫描最多睡活跃条数的 10%(至少 4 条,`forgetSleepBudget`),把雪崩摊到多轮;`reinforceMany` 与 `revise` 现在会把 `lastRecalledAt` 刷成当前时间 —— 否则刚被重新确认的老条目仍按 `createdAt` 算年龄,确认了也救不回来。
- **遗忘原先只挂在巩固轮上**。`shouldRun` 要求 pending ≥ 40 条,而线上 pending 长期卡在 27~31 条,于是巩固一轮都不跑,遗忘扫描也跟着停摆 —— 这才是「没有任何条目休眠」的直接原因。
  新增 `consolidate.pendingMaxAgeMs`(默认 12 小时):条数不够但最老的一条已经放了这么久,也照常触发。另把遗忘扫描拆成独立的 `runForgetScan`,调度侧在「不该巩固」时也跑一次(巩固轮内部已经扫过,不重复跑 —— 两次扫描的睡眠预算会叠加,等于把限流悄悄放宽一倍)。
- **置信度 352 条里有 295 条(84%)并列在 0.35**,彼此毫无分辨力,而 0.35 恰好卡在遗忘阈值 0.4 之下 —— 「一条只能凑两句话的模糊印象」和「四条互相印证的事实」在遗忘面前待遇相同。根因是 `calcConfidence(n) = min(0.9, 0.25 + 0.1n)` 只吃碎片数。
  加一个证据支撑项:`calcConfidence(n, support?)`,其中 `bonus = 0.25 × (clamp(support,0,1) − 0.3) / 0.7`,钳到非负、最高 +0.25,总分封顶 0.95。`support` 是簇内碎片与本条陈述的**平均**相似度(`evidenceSupport`)—— 取最大值会被一条近乎重复的碎片顶满,平均才反映「几条证据是不是在说同一件事」。必须钳非负,否则低支撑度会把分数压到基准之下,与「碎片数决定下限」相矛盾。

### Tests

- `verify.mjs` 481 → **516** 条。首字闸五条:首字迟迟不来时提前收手(不等满总超时)、首字到了之后仍受总超时约束、生成阶段超时也抢救已写的正文、首字闸不会超过总超时、两道闸都没触发时不标记超时阶段;配置三条。
- 遗忘与休眠:休眠窗口随置信度拉长(0.4→30 / 0.65→60 / 0.9→90)、高置信不再豁免、沉默 80 天照样睡、窗口至少等于 `dormantDays`,外加睡眠预算(10%、至少 4 条、负数安全、一次只睡预算内、下一轮继续睡下一批、唤醒不受预算限制、刚被提起的条目重新 active)。
- 置信度九条:1 条碎片 0.35、2 条 0.45、不带支撑度封顶 0.9、高支撑上调、极低支撑只给基准、带支撑封顶 0.95、`NaN` 退回基准、空证据返回 0、支撑度取平均不取最大。
- 巩固触发七条:不够数默认不触发、放久了不再死等数量、还不到时长仍不触发、间隔没到不触发(放久了也要等间隔)、间隔到了才放行、数量达标按数量触发、空队列永不触发。

## [0.1.32] - 2026-12-02

四项都是「数据说了算」的修补:先拿线上日志和库里的真实条目量出问题有多大,再动代码。

### Fixed

- **运行统计每次重启都被擦成 1**(设置页那一栏永远是个位数)。三个原因叠在一起:`RebuildLogger` 的 `stats` 恒从 0 起、`flushStats()` 拿内存里的这份**整体覆盖**写盘、构造函数又从不读回已有文件 —— 于是每次重启后的第一次落盘就把历史累计抹掉。实测七份日志加起来 **94 轮**,而 `stats.json` 写着 `"rounds":1`;设置页文案却承诺「重启不归零」。
  现在构造函数用 `readStatsFile(this.logDir)` 播种,落盘前用新增的 `mergeStats(a, b)` 与盘上那份**逐字段取 max**(不是相加 —— 两份描述的是同一段历史,相加会重复计数),`lastRoundAt` 取较新的字符串。另加 `resetStats()` 作为清零入口:播种 + max 合并之后计数器只会增不会减,没有显式的清零口就永远回不到 0,而它必须**直接写盘**、不能走 `flushStats()`,否则 max 合并会把刚清掉的值又读回来。
- **近重复条目长期并存、收敛不掉**。线上库里 Jaccard ≥ 0.55 的近重复有 30 对,最大一组三条 active 并存:「走两条独立链路…」/「分两条链路…」/「有两条链路…」。
  根因不是相似度门槛:实测三方 containment 都在 0.909–0.955,**全部高于 0.85 的门槛**,把门槛降到 0.75 配对数也不变。真正的原因在判定函数里 —— `judgeSupersede` 的 `sameFact` 与 `sameTemplate` 是**互斥**的,而「分→有」这种纯虚词互换恰好被判成 `sameTemplate=true / sameFact=false`:既不够格进 `findTwin`(要求 `sameFact && !sameTemplate`),也不够格进 `findSupersedePairs`(要求 `sameTemplate && !sameFact`)。两道闸互补,中间留了一个洞,同一件事的任意多个说法都能从洞里漏过去。
  修法是把判定结果加第三维 `formVariant`(`contained || relaxed`),让「同一件事的措辞漂移」自成一路,`findDuplicatePairs` 改判 `formVariant` 而不是 `sameFact`。实库回放:配对 2 → 3,并存的另外两条都被 `keepScore` 最高的那条收敛。
- **降级注入是原文堆砌**。重建失败时的正文直接把检索结果按 `- [type](scene) content` 一行一条堆上去:同一条记忆的三种说法各占一行、`[lingshu]` 里用户的原话和 `[mnemon]` 里的整篇文档摘要也跟着进来,最后一行还被 `slice` 砍成半句。
  `buildRawInjectionText` 重写:按 `priority` 降序(同分取新)后先按 `similarity ≥ 0.75` 去重,再两趟铺设 —— 第一趟给每个 `type` `max(120, 60% 预算)` 的配额(免得一类独占整个窗口),第二趟把被配额挡下的按序补满,单行超预算改在句读处截断,`clipAtSentence` 在找不到靠后句读时整条丢弃(不留半句)。
- **预取未命中时要白等 3.7–4.2 秒,而等与不等产出一样**。原设计:未命中就「当轮阻塞补做一次重建」,给 3500ms 独立预算,指望等到一段比原文碎片更好的回忆。96 轮日志回放否掉了这个前提 —— 有 `rebuiltFrom` 的 22 轮里 inline 成功了 3 次,**耗时 4194 / 4323 / 5005ms**,全部超出预算;8 次补做有 6 次最终仍是原文碎片,唯一提前收手的那次(606ms)是模型直接报错。
  新增 `rebuild.prefetchFallbackMode`(三档),`raw` 为默认:0 等待,直接用本轮检索到的原文碎片顶上(形态由上面那条的 `buildRawInjectionText` 保证),同时照常排后台预取,下一轮就能落到精确命中档。`wait` 保留旧的阻塞补做,`skip` 保留旧的空一轮。原来那个布尔 `prefetchFallback` 直接移除,不留兼容分支 —— 它表达的「等或者空着」二选一,恰好就是这次要否掉的东西。

### Tests

- `verify.mjs` 448 → **481** 条:`mergeStats` 的 max 语义 / 重启后接着落盘值数 / 清零后不被合并回来(顺带发现原 `obsNoFrag` 与 `obs` 共用临时目录,播种后不再是「独立计数」,已拆成两个目录);`judgeSupersede` 的 `formVariant` 四个方向(虚词互换算、换值不算、无关主题不算、与 `sameFact` 各自独立)+`findDuplicatePairs` 的收敛六条(含「一条只被配对一次」);`buildRawInjectionText` 七条(多说法只留一行、留 priority 高的、单一类型 ≤60%、配额挡下的由别类补上、句读处截断、不留半句、句读太靠前整条丢掉);`prefetchFallbackMode` 四档 + 旧断言按新语义重写(默认轮现在注入原文并标 `raw-prefetch`,`wait`/`skip` 语义各自显式传参验证)。

## [0.1.31] - 2026-12-02

设置页能用之后暴露了三个问题:统计永远是 0、识海入口是个难看的跳板、顶部那句话读着别扭。这一版把它们一起收掉。

### Fixed

- **设置页统计重启后一律归零**。页面读的是 `obsLog.snapshot()`,那是**本进程内存计数**,DSH 一重启就从 0 开始。而 `~/.dsh/recall-rebuild/logs/stats.json` 里一直有真实数据(实测 `{"rounds":1,"hits":1,"rebuilt":1,"injected":1,...}`),只是没人读它。
  新增 `readStatsFile(logDir)`(导出的纯函数,便于断言):文件缺失、JSON 坏、不是对象一律返回 `null`;每个计数字段用 `typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.trunc(v)) : 0` 归一,`lastRoundAt` 只认字符串 —— 坏数据只会变成 0,不会原样透到界面上。`RebuildLogger` 加 `persistedStats()` 暴露它,经由 `SettingsWebOptions.persistedStats` 进 `settingsPayload` 的 `persistedStats` 字段。
  界面侧用 `mergeStats(live, persisted)` 合并:逐字段取两者较大值,`lastRoundAt` 取较新者。取 max 而不是直接用文件:内存值是本进程真实发生的,文件最多落后 30 秒(落盘周期)。
- **统计只在打开设置页那一刻取一次**,之后无论跑多少轮都不动。拆出 `fetchData()`,新增 `refreshStats()` 每 15 秒重取一次(`document.hidden` 时跳过,`dirty` 有未保存改动时不动,免得把用户正在编辑的表单冲掉),用 `visibilitychange` / `pagehide` 清理定时器。

### Changed

- **设置页去掉「记忆识海 →」入口**。识海页本身的展示没改好,当入口推出去只是把难看的东西往前递。页面路径仍在,需要时直接访问 `/recall-rebuild/sea/`。
- **顶部文案改写**。原来的「觉得好用,给个 star;遇到问题,留个话」太像招牌,改成一句口语化的请求 + 一段说清反馈该带什么(复现步骤)的话。

### Tests

- `verify.mjs` 441 → **448** 条:新增 `readStatsFile` 读回落盘统计 / 与 `persistedStats()` 一致 / 缺文件返回 `null` / 坏 JSON 返回 `null` / 非法字段归零不透传,以及界面侧「合并落盘累计统计」「不再有识海跳转按钮」。

## [0.1.30] - 2026-12-02

0.1.29 装上去之后设置页「回忆重建」没出现。这一版修的是它为什么没出现 —— 两个独立的原因,任何一个都足以让它彻底消失,而且都不报错。

### Fixed

- **客户端声明里少了设置相关的宿主 UI 模块**。`dsh.client.inject` 原先只有 `@deepseek-ai/dsh-client-ui-layout` 与 `@deepseek-ai/dsh-client-ui-conversation`,没有 `ui-settings` / `ui-slots` / `ui-settings-plugins`。宿主因此根本不声明 `settings.section` 这个槽,而 `ctx.slots.inject('settings.section', …)` 的语义正是「等槽出现再跑」——槽永不出现,回调永不执行,界面上没有任何报错,只表现为设置里少一页。对照本机另外三个有设置页的插件(`dsh-connect-trae`、`dsh-connect-workbuddy`、`dsh-better-sidebar`),它们都显式声明了这些模块。现在补齐三个。
- **`sync-plugin` 漏拷 `lib/`,客户端入口永远是旧的**。同步脚本只镜像 `ui/` 与 `dist/`,而 `lib/client.js` 是**手写预编译单文件**,不在 tsc 产物里 —— 于是每次同步后服务端代码是新的、客户端代码是旧的。这次 0.1.29 就是:profile 里 `dist/web.js` 有 18 处 settings 命中、`dist/settings-override.js` 字段齐全,而 `lib/client.js` 还是一个月前那份,`grep -c settings` = 0,客户端从来没注册过设置页。镜像列表已改为 `['ui', 'dist', 'lib']` 并加注释说明 `lib/` 最容易被忘。

### Tests

- `verify-sea.mjs` 128 → **131** 条:新增三条断言检查 `dsh.client.inject` 是否声明 `ui-settings` / `ui-slots` / `ui-settings-plugins` —— 这类缺失不会抛错,只能靠断言守住。

## [0.1.29] - 2026-12-01

这一版来自对生产库 352 条巩固条目的逐条翻查:同一件事被存了四五份,而系统里没有任何机制会去收敛它们。附带把「改开关要翻配置文件」和「二次开发没地方反馈」两件事一起解决。

### Fixed

- **同一件事的四种说法长期并存**。全库 2-gram Jaccard ≥ 0.55 的近重复有 **27 对 / 17 组 / 38 条**,其中 13 组仍有 ≥2 条 active。四句并存的原样:

  > 走两条独立链路:…两者互不影响。 / 分为两条链路:… / 分两条链路:… / 有两条链路:…

  根因是两道判定闸**互补留洞**:`findTwin` 要求「同一件事且不是等长槽位替换」,`findSupersedePairs` 要求「等长槽位替换且不是同一件事」。当两句既不互为子串(差得超过 10 字),又不构成单槽等长替换(差异段 ≥2 段、每段长度不一)时,两道闸都不认 —— 于是每轮巩固都再造一条近义条目。
  现在 `judgeSupersede` 补一条「同一件事的措辞漂移」通道,三道保险:①两侧都动的那一段只能是 ≤2 字虚词互换(白名单 `FUNC_CHARS`,「杭州→成都」「iPhone 13→15」这类实词/数值替换一律出局);②单侧差异 ≤8 字、整体 ≤24 字;③差异里出现数字串(含中文数字、版本号、日期),或补上的以「的」开头(那是限定语),一律出局。
  **关键细节**:让 relaxed 与 sameTemplate 互斥 —— `sameFact = contained || (relaxed && !sameTemplate)`。只差一个虚词的两句会同时满足「换了个说法」与「换了个值」的形状,若让 sameFact 也认,`findTwin` 与 `findSupersedePairs` 会双双跳过它,那正是这类条目永远不收敛的直接原因。
- **存量近重复没有任何机制会收敛**。`findTwin` / `findSupersedePairs` 都只在**新产出**时比对,已经并存的近义条目不会再被碰。新增 `findDuplicatePairs(memories, now, minContainment = 0.85)`:按 `keepScore` 降序排,同 `type` 同 `userKey`、containment ≥ 0.85 且 `judgeSupersede` 认定 sameFact 的收进「保留/被合并」对;`consolidate.ts` 在 `findSupersedePairs` **之前**调用(存量去重只凭文本,改口检测有本轮新产出作依据,后者排在其后才不会把刚改口的两条当存量重复)。阈值刻意高于 `supersedeThreshold`(0.6):这里没有新证据可依,只凭文本就近合并,误合并会让两条真事实永久丢一条。本机实测收敛 2 组,active 339 → 337。只标 `superseded`(可 `edit` 翻案),不物理删除。

### Added

- **设置页:在 DSH 里直接改开关**(设置 → 回忆重建)。13 个白名单开关分三组(重建 / 巩固 / 识海),开关可点、数字可拖、每行显示当前值与宿主配置值,被覆盖的显示「已覆盖」徽章,可一键还原。顶部是运行统计(8 个字段 + 注入率 / 命中率)。
  实现上的取舍必须说清:**配置是宿主在启动时传进来的,插件没有写回宿主的通道**。所以设置页不直接改 `cordis.yml`,而是写插件自己的覆盖层 `~/.dsh/recall-rebuild/override.json`,`apply` 开头合并。三条边界:保存即落盘但**必须重启 DSH 才生效**;只覆盖白名单 13 个字段,白名单外的键静默丢弃;覆盖文件坏了一律当没覆盖,绝不因为一个坏文件让插件起不来。
- **README 新增「二次开发与反馈」**:三条扩展点(加记忆源 = `src/sources/kit.ts` 适配器 + `src/sources/registry.ts` 注册一行;改重建 = `src/rebuild.ts` 的 `buildRebuildSystem()` 与 `src/recall.ts` 的 `mergeConsolidated()`;改面板 = `ui/` 下的零依赖 ES 模块),并给出日志路径与 Issues 入口。

### Changed

- README 删掉「痛点:回忆不应该是念档案」与「适合谁」两节 —— 前者是叙事,后者是猜测读者,都不如直接给行为与边界。
- README 局限新增第 15 条:**置信度的粒度由来源碎片数决定**(`calcConfidence(n) = min(0.9, 0.25 + 0.1n)`),多数簇只有 1–2 条碎片,于是大量条目并列在 0.35(352 条里 300 条),彼此没有分辨力。本轮**没有**改这个公式:改变分辨力要靠碎片数以外的信号(一致性、情绪强度),而本插件拿不到这些 —— 硬凑一个综合分等于把「猜」写成「知道」。真实区分「常被提起」与「只提过一次」的是 `touchCount` 与 `reinforceMany`,已在文档里写明。

### Tests

- `verify.mjs` 406 → **441** 条断言,新增 section [8]「设置页覆盖层」41 条:合法值收下 / 三种类型 / 类型拒 / 越界拒 / 非法枚举拒 / 白名单外静默丢弃 / 非对象不抛 / NaN 拒 / 合并生效 / 同段未覆盖字段保持 / 不改入参 / 空覆盖返回原对象 / 写入键数 / 回读一致 / 回读可直接合并 / 坏文件不抛 / 坏文件告警 / 混非法值只丢那一条 / 目录不存在为空 / 每字段都在默认配置 / 默认值过校验 / key 不重复 / `settings.html` 与 `settings.js` 可解析 / 两文件真实存在 / 越界路径拒 / 空路径回落 `sea.html` / 顶部 star 诉求 / issues 入口 / 相对路径脚本 / 不引外部资源 / 同源取数 / 保存失败有提示 / `beforeunload`。
- `verify-sea.mjs` 119 → **128** 条断言(客户端槽位注册从 2 个变 4 个:识海面板 + 图标 + 设置页 + 设置页图标)。
- `node scripts/eval-consolidate.mjs` 17 项全过(改口 F1 96.0% / 强化 F1 100.0%)。

## [0.1.28] - 2026-12-01

### Fixed

- **被掐断的重建会被当成完整回忆注进去**。`rebuildMemory` 原先只把「超时」当作 `catch` 里的事:模型流被 abort 后若抛异常,走抢救分支;但实测宿主也可能在 abort 之后把流**平静结束**,此时 `await streamText(...)` 正常返回,代码直接走「成功路径」——`timedOut` 标志蓄好了却没人看,半句话就这样被当成本轮完整的回忆注入。2026-12-01 重启后的首轮就是这个形态:注入正文 44 字断在「…我提了两个新」,而日志里 `truncated` / `partial` 全空,看起来像模型「正常写完」。翻历史日志,23 次有正文的重建里 7 次结尾是断句(30%),其中 3 次只有 32 字。现在成功路径会先看 `timedOut`:为真且够长(≥ `PARTIAL_MIN_CHARS` 60)则照旧保留正文并标 `partial: true`,不够长则记 `diag.reason = 'timeout'` 返回空、交给调用方降级为原文碎片 —— 半句话冒充回忆,比空一轮更糟。截断拼接逻辑抽成 `buildResult(source, partial)`,正常/超时两条路径共用。

## [0.1.27] - 2026-12-01

这一批全部来自对**生产巩固层数据**(352 条记忆 / 79 轮真实日志)的复盘,核心是「注入的回忆为什么会跑题」:一批高置信的通用条目把真实检索结果整体挤掉了,而置信度本身又是失真的。

### Fixed

- **巩固条目无差别垄断回忆**(最严重)。`decideInjection` 对 `status === 'active'` 直接返回 `inject: true`,完全不看当前话题;`mergeConsolidated` 又给它们恒定的 `priority: 10`,而底层检索碎片是 `priority: 0`,最后 `sort().slice(0, maxResults * 2)` 只留 10 条 —— 339 条 active 条目把真实检索结果整体挤出窗口。实测 79 轮日志里巩固条目出现 524 次、底层碎片只有 146 次(3.6:1),最后一轮注入的依据 id **全部**是 `c_*`。现在:
  - `decideInjection` 的 active 分支加相关性门槛 `consolidate.activeMinSimilarity`(默认 **0.2**),不达标返回新状态 `reason: 'irrelevant'` 并不注入;`InjectionDecision` 增加 `best` 字段带回相关性分。
  - 门槛是拿真实数据标定的:339 条 active × 每轮真实碎片算 Jaccard —— 0.10 平均 37.8 条过线(等于不筛)、0.15 是 13.9 条、**0.20 是 7.3 条(p90 15)**,与 10 个槽位量级匹配。
  - `priority` 由恒 10 改为 `6 + round(similarity × 4)`(6–10),相关性越强越靠前。
  - 返回逻辑由「全局排序」改为**分池配额**:底层碎片 ≤ 50% 槽位、巩固直取 ≤ 40%、联想扩散 ≤ 15%(至少 1),剩余空位再回填底层碎片。纯全局排序正是旧问题的成因。
  - 联想扩散的 priority 6/4 → 5/3,不再压过巩固直取。
- **`touch` 打在错误位置,置信度与 `touchCount` 全部失真**。`touched.push(m.id)` 位于 `if (!decision.inject) continue;` **之前**,于是每一轮都把整份 active 列表 touch 一遍,与「本轮是否真的用上它」无关 —— 旁边的注释写的却是相反的意思。后果:生产库置信度顶格 241/352(68.5%),`touchCount` 分布呈整齐堆积(8×81、34×67、49×46、43×42、55×76、3×27),`dormant` 恒为 **0**(每轮刷新 `lastRecalledAt`),**遗忘机制在生产环境从未生效过**。现在只有真正进窗的条目才 touch。
- **重建 prompt 的字数要求和配置上限自相矛盾**。prompt 第 5 条写死「篇幅控制在 400 字以内」,而 `rebuild.maxOutputChars` 默认已是 800 —— 模型按 400 字写完就停,800 的预算永远用不上,截断逻辑长期空转(实测注入 p50 453 字 / max 600)。现在 `REBUILD_SYSTEM` 常量改为 `buildRebuildSystem(maxOutputChars)` 函数,取 `floor(maxOutputChars × 0.9)`(留 10% 余量,模型对字数只有模糊感觉),下限 120。
- **重建彻底失败时这一轮完全没有记忆**。原先 `if (!rebuilt || !rebuilt.text)` 直接放弃;现在降级为原文碎片注入(`rebuiltFrom: 'fallback'`),只有连检索碎片都没有才真放弃。实测 79 轮里 6 轮落到这里。`raw`(用户配置选择)与 `fallback`(运行时降级)正文形态相同、成因不同,分开记。
- **巩固层存储没有上限**。`evictByScore` 原先只在识海**投影**时调用,`consolidated/memories.json` 本身无限增长(实测 99 条/天,8–10 天撞上 `sea.maxNodes` 1200)。现在 `keepScore`/`evictByScore` 下沉到 `consolidated.ts`,新增 `ConsolidatedStore.evictToLimit()`:超限按评分淘汰,连同双向联想边一起清理。上限是新配置 `consolidate.maxEntries`(默认 1200),`ConsolidationResult` 增加 `evicted` 计数,`/recall-rebuild now` 会报出来。`web.ts` 保留再导出,识海行为不变(只是从此淘汰也真的作用到存储层)。

- **存量数据里被写坏的置信度与命中次数不会自愈**。B 的修复只改未来的行为:那 352 条条目的 `confidence` 已被批量抬到 0.95、`touchCount` 涨到 6~58,是**已经写进文件的假数据**。而 `isDormant` 第一行就是 `if (m.confidence >= opts.confidenceThreshold) return false;`,于是全员越过闸门 —— 生产库 `dormant` 恒为 0,**遗忘机制在这批数据上等于没有**,容量淘汰也会先扔掉最新记忆。现在 `ConsolidatedStore.load()` 会做一次带版本号的数据迁移(`meta.schemaVersion` 1 → 2):按 `sourceIds.length` 用 `calcConfidence` 重算置信度(1 条 → 0.35、2 条 → 0.45……),`touchCount` 归零、`lastRecalledAt` 清空 —— 旧计数已无法区分「真用上」和「被批量误触」,继续沿用等于把噪音当信号。`superseded` 条目只重算置信度、不改状态。迁移前把原 `memories.json` 备份成 `memories.json.v1.bak`,**备份失败就不迁移**(没退路时宁可不动)。带版本号是为了只迁移一次,不会把用户后来正常使用攒出的真实命中记录反复抹掉。实测在这台机器的真实库上:平均置信度 0.883 → 0.375,`touchCount` 上限 59 → 47,第二次加载确认幂等。

- **`@restregular/dsh-memory` 的路径一直指错,整个源探不到**。本插件原先探测的是 `<DSH_HOME>/memory-vector`,但那其实是上游的**模型安装根**(installRoot),真正的记忆库在 `storeDir`(默认是启动目录下的 `.dsh-memory`),正文是 `global.jsonl` 与 `projects/<sha1>.jsonl`,向量边车 `projects/<sha1>.vec` 与正文同层。跑遍全机找不到一个 `.vec`,一半原因是上游默认不开向量后端,另一半就是这里根本没往里看。现在按 `<cwd>/.dsh-memory` → `~/.dsh-memory` → 旧的 `<DSH_HOME>/memory-vector` 顺序探测,并且**只认上游自己的文件形态**(`global.jsonl` 或 `projects/*.jsonl`、`_` 前缀的内部日志一律不算)—— 机器上正好有 `@furongjun1999/dsh-memory` 的 `<DSH_HOME>/.dsh-memory`,只按「有没有 jsonl」判存在会把它的 `_audit.jsonl` 当记忆读进来。
- **SQLite 通道把 `list` 能力吃掉了**。`openSqliteSource` 只转发 `search`/`close`,而 `combineStores` 的单源分支与识海投影都要靠 `list` 枚举全部条目 —— 缺了就直接退化成空图。现在显式转发。

### Added

- **`dsh-memory-gate` adapter**(源 id `gate`):`$DSH_HOME/memory/cbdc.sqlite` 的表 `claims`。它的列名(`content` / `tags_json` / `state` / `valid_from` / `valid_until`)全部落在通用嗅探的候选里,所以**没有为它写任何专用解析**;只需把 `tombstoned` 补进墓碑状态集(它的三态是 active/superseded/tombstoned,后两种必须过滤,否则召回会把用户已经推翻的说法当事实)。表名只给 `claims`:库里的 `claim_fts` 是 FTS5 虚表,正文与它重复。
- `rebuild.prefetchFallbackTimeoutMs`(默认 **3500**):预取未命中的「当轮阻塞补做」有独立时间预算。`timeoutMs`(8s)是「一次重建最多花多久」防自掐,本值是「用户愿意等多久」。实测未命中轮 p50 要等 5.2s,超出预算就提前放弃、走上面的原文降级。设 0 退回旧行为。
- 半截结果(`partial`)不再写入预取缓存,改为重新排一次后台预取 —— 否则一段没说完的记忆会被反复复用直到 TTL 过期。

### Tests

- `verify.mjs` 353 → **384** 条断言,新增覆盖:A(相关/无关/superseded 三种进窗行为 + `activeMinSimilarity=0` 兼容开关)、B(touch 只落真正用上的条目)、C(提示词篇幅随配置变化、不写死 400、留 10% 余量、极小值下限)、D(重建失败降级为原文 + 日志标注 fallback + 不再记成错误)、E(阻塞补做按独立预算提前收手)、F(`evictToLimit` 淘汰最低分、高分老条目不按时间丢、连带清边、未超限不动)。
- `verify-sources.mjs` 38 → **53** 条断言,新增覆盖:storeDir 形态(fixture 造 `<cwd>/.dsh-memory/{global.jsonl,projects/*.jsonl+vec}`,断言候选根顺序、不再把 `<DSH_HOME>/.dsh-memory` 当候选、`_` 前缀内部日志不算记忆、projects 下的 `.vec` 稠密邻居被带回)、gate adapter(active 读得到 / superseded 与 tombstoned 过滤 / FTS 虚表不重复占位)、SQLite 通道的 `list` 转发。
- `eval-consolidate.mjs` 的 B 段断言**语义反转**:原「B. 高置信条目照常注入」测的是缺陷本身(高置信 ≠ 与话题相关),改为「高置信但话题无关 → 不注入」+「高置信且话题相关 → 注入」+「稍弱改写仍能过 0.2 门槛」。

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

[Unreleased]: https://github.com/linkpain/dsh-recall-rebuild/compare/v0.1.31...HEAD
[0.1.31]: https://github.com/linkpain/dsh-recall-rebuild/compare/v0.1.30...v0.1.31
[0.1.30]: https://github.com/linkpain/dsh-recall-rebuild/compare/v0.1.29...v0.1.30
[0.1.29]: https://github.com/linkpain/dsh-recall-rebuild/compare/v0.1.28...v0.1.29
[0.1.28]: https://github.com/linkpain/dsh-recall-rebuild/compare/v0.1.27...v0.1.28
[0.1.27]: https://github.com/linkpain/dsh-recall-rebuild/compare/v0.1.26...v0.1.27
[0.1.26]: https://github.com/linkpain/dsh-recall-rebuild/compare/v0.1.25...v0.1.26
[0.1.25]: https://github.com/linkpain/dsh-recall-rebuild/releases/tag/v0.1.25