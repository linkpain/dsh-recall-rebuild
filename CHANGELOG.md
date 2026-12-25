# Changelog

本项目的所有重要改动都记在这里。格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/),版本号遵循 [语义化版本](https://semver.org/lang/zh-CN/)。

> v0.1.25 之前的条目是从 README 的 Roadmap 回填的 —— 那份列表本身就是最完整的变更记录。

## [Unreleased]

（暂无）

## [0.1.46] - 2026-12-25

- 恢复 v0.1.44 的 [MIT 许可证](https://github.com/linkpain/dsh-recall-rebuild/blob/v0.1.46/LICENSE) 和原版权署名，同步更新中英文 README、npm 包和 DSH 插件清单。插件功能保持不变。

## [0.1.45] - 2026-12-25

- 将项目许可证从 MIT 更换为 [MIT + No Capture License（MITNC-1.1）](https://github.com/linkpain/dsh-recall-rebuild/blob/v0.1.45/LICENSE)，同步更新 npm 包、DSH 插件清单和中英文说明。

## [0.1.44] - 2026-12-25

- 修复连续追问时复用旧回答的问题。预取按问题、上下文和有序候选校验，取消候选重叠时的临时复用。
- 关闭睡眠巩固后停止入队、注入巩固记忆和联想强化，原始检索继续工作。
- 优先检索本轮问题，补充常用中文关联词。固定 40 题在四条检索路径上的前五命中数均从 28 提高到 34。
- 用原始证据日期判断部分新旧事实，保护并存的偏好、不同人物和否定表述，避免同批记录互相取代。
- 设置页新增「本次回忆详情」。可查看来源、缓存和注入方式，桌面正文预览默认关闭。限长和去重后仅标注实际提供的依据。
- 增加模拟多轮对话、历史证据回放、开关隔离和本机预览权限测试。

## [0.1.43] - 2026-12-25

- 更新中英文 README，用同一段对话展示原始记忆、重建上下文和模型回复，补充检索、预取回退、睡眠巩固和联想扩散的说明。
- 增加用运行统计和逐轮日志核对重建效果的步骤，保留记忆识海的四张视图截图和成长对比图。
- 本次仅更新文档和版本信息，插件运行逻辑及配置默认值保持不变。

## [0.1.42] - 2026-12-24

- 记忆识海的四种视图都从空白开始。时间轴最左端可回到零条记忆，自动回放会放慢开头的速度，方便观察最早几条记忆。
- 2D 和 3D 沿用原有布局算法。回放时已有记忆保持空间坐标，节点按类型着色，联想线按权重和距离调整明暗。移除稀疏阶段的虚线轮廓和 2D 按距离补出的连线。
- 3D 增强了远近层次，光点沿已有联想移动。闲置自转按经过的时间计算，降低帧率变化对转速的影响。
- 星云从零散星点逐步形成星团、星核、旋臂和星尘。小样本无需生成整张星盘纹理。
- 人脑模拟移除固定外壳，每条记忆在自己的位置生长短枝。回放倒退时，对应的枝杈和不可见的选中卡片会一起消失。
- 重写中英文使用说明，更新四种视图截图，新增同一批模拟记忆的成长对比图。

## [0.1.41] - 2026-12-24

- 记忆识海新增独立的「人脑模拟」视图，显示全息脑表面和沿真实联想传播的光点。普通 3D 保留原版渲染，两种视图分别记住视角和显示设置。
- 星云旋臂持续旋转，星尘沿旋臂流动。支持切换方向、暂停，以及 0.5×、1×、2× 三档速度。
- 修复快速切换视图时旧画布可能继续运行的问题，补充视图切换、投影和旋转测试。

## [0.1.40] - 2026-12-24

### Fixed

- 巩固按用户分区，队列以用户和记录 ID 去重。隔离模式下，已识别的 IM 用户不会通过联想、旧版无主巩固条目或管理命令读取其他用户的巩固记忆。
- 定时和手动巩固共用运行中的任务。保存成功后只确认已处理的碎片快照，保留失败、异常输出及处理中被改写的记录。
- 预取缓存区分插件实例、agent、用户和内容版本。近似复用要求旧依据完整保留，超时残片不入缓存。
- 重建成功计数排除原文注入、失败降级和超时残片。统计写盘独立于审计日志开关。

### Changed

- 默认关闭逐轮审计和原文日志，保留累计统计。旧日志和历史统计不会在升级时改写。
- 新增记忆生命周期回归测试，修正识海依赖断言，完整测试覆盖所有验证脚本。

## [0.1.39] - 2026-12-15

只有元数据，运行时逻辑一行未动。

### Fixed

- **CI 的 `npm install` 在 `ERESOLVE` 上直接失败**。0.1.38 把 `devDependencies` 里的 `@deepseek-ai/dsh-home-paths`、`@deepseek-ai/dsh-llm` 升到 `0.3.0-rc.1`（其 peer 要求 `@deepseek-ai/cordis ~4.2.0`、`@deepseek-ai/schemastery ~3.20.0`），但 `package-lock.json` 里仍是 `0.2.1-rc.3`（cordis `4.0.5`、schemastery `3.18.5`），`npm ci/install` 解析依赖树时直接报错，两个 Node 版本的 CI 都在第 4 步 `npm install` 挂掉。现把这两个 devDependency 回退到 `0.2.1-rc.3`，与 lock、与本机 DSH 0.1.0-rc.6 运行时（cordis 4.0.1）对齐。
- `.github/workflows/ci.yml` 的工作区内容一直是「17 sources」，但仓库里提交的版本还写着「16 sources」，两者在 `git status` 里被 stat 缓存掩盖、显示为干净。这次顺带把 17 sources 的真实内容提交进仓库。

## [0.1.38] - 2026-12-14

只有元数据,运行时逻辑一行未动 —— `src/`、`dist/`、`lib/` 与 0.1.37 逐字节相同。

### Fixed

- **`engines.dsh` 上界把 DSH 0.3.0-rc.1 关在门外**。区间原是 `">=0.1.0-rc.2 <0.3.0-0"`,而 `<0.3.0-0` 按 semver 不含任何 0.3.0 预发布版;宿主启动时按 `engines` 做版本闸门,不合格就整包跳过,表现是插件卡片写着「✓ 已安装」但功能全不出现。改为 `">=0.1.0-rc.2"`(上界摘掉),`package.json` 的 `engines` 与两个 pnpm peer 区间(`@deepseek-ai/dsh-home-paths`、`@deepseek-ai/dsh-llm`)同步放宽。
- **`dsh.plugin.json` 与 `package-lock.json` 带 UTF-8 BOM**。清单首字节是 `EF BB BF`,严格的 JSON 解析器会直接报错;两个文件都改成无 BOM 的 UTF-8(首字节 `7B`)。清单里还顺带补了缺失的 `description.zh`,与 `description.en` 成对。
- `devDependencies` 里的 `@deepseek-ai/dsh-home-paths`、`@deepseek-ai/dsh-llm` 从 `0.2.1-rc.3` 升到 `0.3.0-rc.1`,与当前宿主的 kernel 版本对齐(仅类型检查用,不改变运行产物)。

### Changed

- `package.json` 的 `dsh.client.inject` 去掉 `@deepseek-ai/dsh-client-ui-settings-plugins`:全仓(`lib/client.js`、`dist/*.js`、`ui/`)对它零引用,留着只是多余声明的加载约束。

## [0.1.37] - 2026-12-09

### Added

- **星云加了「示踪流线」层,静态层饱和后画面仍在动。** 上一版把剪切改成 tanh 饱和之后,漩涡有了正确的单向差速,但也把画面交了代价:约 3 分钟缠到 `SHEAR_MAX`(1.05 rad ≈ 60°)就定格,再多看一会儿会以为卡住了。这一版另铺一层 **1400 颗示踪粒子**,每帧重画、不参与烘焙:
  - 粒子不携带旋臂形状,只沿各自半径单向绕行(相位 `th = theta0 - om × shearT`,`shearT` 只朝一个方向累加)⇒ 永远在动,也永远搅不糊,不存在「回绕跳一下」。
  - 相位**直接吃 `shearT` 本身、不经过 `_shear()` 的 tanh**。这一步是整层的命门:吃 tanh 的话静态层一饱和,这层跟着一起定格,又回到「画面不动」。
  - 角速度 `om = FLOW_RATE × (FLOW_FLOOR + (1-FLOW_FLOOR) × vortexShape(r))`:`FLOW_FLOOR = 0.22` 留给盘边(完全跟着 `vortexShape` 的话盘边 ω = 0、一动不动,整幅图会退化成「只有核心在打转」),于是外缘约 2°/s、内圈约 9.2°/s,里外差 4.5 倍 —— 漩涡的方向感就靠这个比例读出来。
  - 拖尾画成「当前位置 → 0.22 秒前的位置」之间的一小段弦(`FLOW_TAIL_T = 0.22`,`tail = om × rate × FLOW_TAIL_T`),**两端半径相同**,所以线段落在圆周切线方向上、长度正比于速度:内圈拖得长、外圈拖得短,差速不用盯着看也能读出来。若两端半径不同就成了沿半径的直线,盘面上会多出 1400 根放射状芒刺(那是连线层 `_drawLinks` 的样子,不是流线)。
  - 八成粒子初始落在旋臂上(`this._wavePoint`),所以刚切进来还是那个四臂星系;差速把它们陆续甩开,几十秒尺度上慢慢铺成均匀一层。单向、不可逆,不像正弦剪切那样来回摆。
  - 绘制按「色 × alpha(4 档)」分桶,20 个 `stroke` 批次画完 1400 条线,`globalCompositeOperation = 'lighter'` 累加;实测 `bakes` 恒为 2(不重烘)、p50 ≈ 6 ms、p99 ≈ 8.5 ms。
- `NEBULA_BUILD` 升到 `neb-1207-flow`。
- `verify-sea.mjs` 加一条断言(`星云有示踪流线层`,断言总数 **155**),其中三条是反例守卫:相位不许改吃 `_shear()`、拖尾两端半径必须相同、相位里不许出现 `Math.sin`。全部通过。

## [0.1.36] - 2026-12-08

### Changed

- **星云只剩一套旋转:去掉整盘刚性自转,剪切由「正弦来回摆」改成「单调饱和」。** 上一版是两套叠加 —— ①整盘按 `yaw += spin × 0.08 × dt` 逆时针 4.6°/s;②32 环按 `SHEAR_MAX·sin(2π·t/78)` 各转各的。合起来的瞬时角速度是:盘边恒 4.6°/s,盘心却在 **0.95~8.2°/s 之间起伏 8.7 倍**(正弦会反向,内圈先领先 45° 再落后 45°)。观感因此是「外圈拖着里圈来回荡」,不是漩涡 —— 用户的原话是「两种旋转在一块」。
  现在:
  - **整盘不再自转**。`_frame` 里删掉 `this.yaw += adv`,`yaw` 只由拖拽与惯性改。运动全交给半径差速:盘边(ω = 0)几乎静止,越靠里转得越快,这才是水槽里那个漩涡。
  - **剪切改单调饱和**:`_shear()` 从 `SHEAR_MAX * Math.sin((this.shearT / SHEAR_PERIOD) * Math.PI * 2)` 改成 `SHEAR_MAX * Math.tanh(this.shearT / SHEAR_RISE)`。相位 `shearT` 只朝一个方向推进(`spin < 0` 时为正),所以内圈始终领先外圈、**绝不回摆**;缠到 ±`SHEAR_MAX`(1.05 rad ≈ 60°)就停住,形状稳定在「里圈领跑」的螺旋上,既不来回荡也不会像无界累积那样糊成毛球。
  - 常量 `SHEAR_PERIOD = 78` 换成 `SHEAR_RISE = 8`(tanh 的相位尺度)。相位以 0.08 rad/s 推进 ⇒ 等效时间常数约 100 秒,盘心初始相对角速度 ≈ 0.45°/s,约 3 分钟走完 95%。最初取 2.2(50 秒到位),实测一分钟内整幅盘就完全静止,反而像卡住了,所以放慢到 8。
  - 相位推进改成**有符号**:`const adv = (this.spin < 0 ? 1 : -1) * this.autoRotateSpeed * dt`。这样 `⚙` 的 ↺/↻ 仍然有效(改的是剪切推进方向),且掉头时相位从当前值往回走、盘面不会跳一下。
  - `NEBULA_BUILD` 升到 `neb-1207-vortex2`。
- `verify-sea.mjs` 同步两条断言:原「自转按 spin×dt 积分」改为「星云只有半径差速一套旋转(整盘不再自转)、相位按 spin×dt 推进」,并加了两条反例守卫(`!/this.yaw += adv/`、`!/SHEAR_MAX * Math.sin/`),防止旧的「两套叠加」与「来回摆」被改回来。断言总数仍 **154** 条,全部通过。

## [0.1.35] - 2026-12-08

### Fixed

- **记忆源数量口径写错**:文档里一直写「17 种」而 `src/sources/registry.ts` 实际是 **18 条** `SourceSpec`(0.1.34 已改);这次补齐更细的一层 —— 走通用读取原语 `makeTextStore` 的是 **15 个源**(9 个文件源 + 6 个 SQLite 源),不是 14 个;`sourceRefreshMs` 影响的、以及「prime 之外共用 `rankDocHits` 出口」的都是 **17 个源**,不是 16 个。README 的读取说明、`sourceRefreshMs` 行、局限第 7 条、检索质量段与评测表行一并订正,`scripts/eval-recall.mjs` 里两处标签同步。核对依据:`makeTextStore(` 在 `file-sources.ts` 9 处、`kit.ts` 的 `resolveSqliteSource` 复用 6 处。

## [0.1.34] - 2026-12-08

识别海第三态「星云」上线,并把它的自转从「整盘刚性转」改成绕漩涡中心的**涡旋差速旋转**。

### Added

- **记忆识海的第三态「星云」**。2D 画正面脑、3D 把点撑进纵深,而星云把同一批记忆摆进一颗**有密度波旋臂的星系**:四臂、可调倾角的盘面、核球里更亮的点,五万二千颗星沙铺出参考图那种「黑绒上撒亮沙」的密度。位置来自 `sea-core.js` 新增的星系几何(`placeGalaxy` → `galaxyEcc` / `galaxyTheta0` / `galaxyOrbit`),与 2D/3D 共享的 (u, v) 毫无关系,所以它**不参与 morph**,与另外两态之间只能是 480ms 交叉淡入淡出 —— 硬插值只会得到一团乱连线。
  URL 支持 `?view=nebula&nebYaw=109&nebTilt=52&nebDist=3.0`(角度用「度」写),相机单独记在 `sea.camNebula`,与 3D 的 `sea.cam3d` 分开。
- **相机只改角度不重烘**。盘面在忽略透视时是个纯仿射(绕盘轴旋转 + 按倾角压扁),静态层按**盘面坐标**烘一次之后,每帧只是把它贴回去;视距(dist)也由同一套矩阵吸收,滚轮缩放同样不重烘;只有数据/尺寸/高亮这类内容变化才重烘一次(600 点实测 31ms)。节点屏幕坐标改成每帧按当前相机重算,旋转后悬停命中不再错位。此前每帧重烘 130ms,拖动时实际只有 ~7fps。
- **星云从「整盘刚性转」改成绕中心的涡旋差速旋转**。这是识海里最后一个「看着像假的」的地方:整张盘共用一个转角,哪怕转得再顺,近核心的臂和边缘的臂永远保持同一个夹角 —— 眼睛读到的是「一张照片在转」,不是星系。
  做法:静态层改成**正面**(`yaw=0`、`tilt=0`)烘焙,每帧把它切成 **32 个同心环**,从外往内、每环用**自己的角**贴回,`ang = -shear * omegaRel(r)`,`omegaRel(r) = VORTEX_GAIN * (1 - r)`(`VORTEX_GAIN = 0.75`,r 以盘半径归一,r > 1 时为 0)⇒ 盘心比盘边快 **1.75 倍**、单调降到盘外不动(外圈若继续拧会在光晕边缘甩出一道亮边)。32 环时相邻环角差约 1–3°,落在星沙的颗粒尺度以下;24 环差 2–3°,肉眼能看出阶梯。
  记忆星与连线每帧用同一个公式重算(`_nodeTheta`),闪烁星沙同样跟着环走,呼吸位移(`_ox/_oy`)也一起加 —— 否则它们会相对盘面滑动,一眼看出是两层东西贴在一起。
- **剪切必须有界,否则两分钟就糊**。第一版按「转子角 × omegaRel」无界累加,跑到 100 秒左右旋臂被拧成均匀毛球(实测 rotor = −20 rad 时臂完全消失,只剩一片星尘噪声)。改成**呼吸式剪切**:`shear = SHEAR_MAX * sin(2π·t / SHEAR_PERIOD)`,`SHEAR_MAX = 1.05 rad`、`SHEAR_PERIOD = 78 秒` —— 臂先慢慢拧紧再慢慢松开,永远停在「有序螺旋」区间里。单帧角速度变化只有零点几度,看不出是正弦。
  整盘公转与环内剪切是两件事,分开算:`yaw` 管整盘(逆时针、4.6°/s、按 `dt` 积分)、`shear` 只管环与环之间的差速。把两者混成一个 `rotor` 会让「按住拖动」也带着记忆星在盘面上滑一圈。
  `NEBULA_BUILD` 升到 `neb-1207-shear`(⚙ 面板底部那一行),用来分辨老标签页跑的是哪一版。
- **星云的闲置自转可以关了,并且默认就是开的**。参数浮层 `⚙` 原来只在 3D 出现,现在星云也有;星云只显示「闲置自转」一行 —— 厚度和透视在星系上没有意义,留着只会让人以为是坏了。状态存在 `sea.optsNebula`(默认 `{ autoRotate: true }`),和 3D 的 `sea.opts3d` 各记各的:在星云里关掉自转不会把 3D 的自转也关掉,反之亦然。URL 同样可以 `?view=nebula&nebRotate=off` 直接指定,`?opts=open` 让浮层一进来就是展开的(截图和排查省一次点击)。
- `verify-sea.mjs` 131 → **154** 条断言:新增 section [10]「星云第三态」(第三张画布与默认隐藏、分段按钮、回正按钮、渲染器与相机接口、`sea.camNebula` 键、`?nebYaw=` URL、交叉淡入而不走 morph、星系几何符号 import 完整性、自转逆时针 / 拖拽跟手 / 惯性同号)、自转开关(可关且默认开、`sea.optsNebula`、参数浮层在星云态可见且只显示适用的行)、以及涡旋差速这一层(`omegaRel` 公式与单调性、`RINGS`/`VORTEX_GAIN`/`SHEAR_MAX`/`SHEAR_PERIOD`、剪切有界而非累加、`_drawDisk` 按环贴且环裁剪用 `moveTo` 断子路径、`_nodeTheta` 与 `_drawDisk` 用同一个角、静态层按盘面坐标烘)。
- **自转不再写死方向:新增「旋转方向」开关(↺ 逆时针 / ↻ 顺时针)**。`⚙` 里两颗按钮直接改 `spin = ±1`,状态存进 `sea.optsNebula.spin`(存成 `'ccw'` / `'cw'`,一眼看得懂),URL 也能覆盖:`?nebSpin=cw`。默认 `spin = -1`(逆时针),这个符号由两路独立实测校准:**外围节点的屏幕极角差**与**两张静帧的极坐标互相关**(后者先用 `PIL rotate(±3)` 校准过正负号,免得把测量工具的符号习惯当成物理事实)。同一套测量也验证了按钮真的换向:ccw 档 1.6 秒 +9.5°,cw 档 -9.0°。
- **⚙ 面板加了一行「版本」建置戳(`NEBULA_BUILD`)**。星云模块是从插件目录加载的,`cache-control: no-cache` 只保证「重新加载时回源」—— 已经开着的老标签页会一直跑内存里那份旧代码,于是出现「代码明明改了,用户看到的还是老样子」。这行字由渲染模块**自己**导出、面板照抄:看到它等于「你已经加载到这一版」,看不到就是还没刷。排障先看这一行。

### Fixed

- **星云的自转方向是反的(看屏幕方向定的,不是按物理推的)**。一开始按「拖尾旋臂」的物理推导去定符号,推出来的方向在屏幕上正好是顺时针 —— 用户看到的就是「倒转」。用探针实测确认:视野俯视、屏幕 y 向下,`yaw` 增大时盘右侧的点往下走(顺时针),所以要让画面逆时针转,自转必须是 `this.yaw -= speed/60`。拖拽另算:它要「跟手」(抓住盘面往右拖,内容往右走),所以 `this.yaw = downYaw + dx * SENS` 是加号,惯性 `yawVel` 必须与拖拽同号否则松手先折返。补两条断言同时盯住「自转是逆时针」和「拖拽跟手且惯性同号」这两组符号。
- **自转从「每帧固定增量」改成按真实时间积分**。原来是 `yaw -= speed / 60`,60Hz 与 144Hz 下角速度差一倍多,掉一帧就是一次看得见的顿挫 —— 不稳定的帧率会把「抽」放大。现在 `yaw += spin * autoRotateSpeed * dt`,`dt` 取自 `performance.now()` 并夹在 50ms 以内(切回标签页时不会跳一大步),任何帧率下每秒转角都一样。
- **`resize()` 加了 2px 死区**。面板里滚动条、文字宽度、侧栏动画都会造成 1~2px 的布局抖动,每次抖动都会触发一次 30~50ms 的重烘 —— 它专挑无关的时机发生,看着就像「转着转着卡一下」。死区对着**已提交的尺寸**比,最多错 1px。
- **分环贴回第一版每环都被切成 32 道黑楔形缝**。`ctx.arc()` 连续调用时会自动用一条直线把上一段弧的终点连到下一段弧的起点 —— 外弧画到 `(r1, 0)` 后直接画内弧,就在盘面角 0 处连出一条 1px 径向缝;32 环各转不同角之后,变成 32 道沿半径的楔形缝,核球看起来像被切片,整盘亮度从 mean 12.3 掉到 3.3。修法是内弧之前先 `moveTo(r0, 0)` 断掉子路径,并把外径 +0.75px 外扩,让后画的内环盖住相邻环的半透明抗锯齿边。修后整盘 mean 12.28、转子 0 → −6 rad 之间亮度不掉(12.28 → 12.17)。
- **每帧 32 次 `clip` + `drawImage` 的代价**。刚性版 `_frame` 均值 1.46ms,分环后 1400×900 实测中位 **5.8ms**、p99 **12.4ms**,仍在 60fps 的 16.7ms 预算内;**稳态没有长帧**(30 秒采样 bakes 恒为 2,即启动后没再重烘过)。这一层的开销随环数线性增长,`RINGS` 想往上调要重新量。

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

[Unreleased]: https://github.com/linkpain/dsh-recall-rebuild/compare/v0.1.46...HEAD
[0.1.46]: https://github.com/linkpain/dsh-recall-rebuild/compare/v0.1.45...v0.1.46
[0.1.45]: https://github.com/linkpain/dsh-recall-rebuild/compare/v0.1.44...v0.1.45
[0.1.44]: https://github.com/linkpain/dsh-recall-rebuild/compare/v0.1.43...v0.1.44
[0.1.43]: https://github.com/linkpain/dsh-recall-rebuild/compare/v0.1.42...v0.1.43
[0.1.42]: https://github.com/linkpain/dsh-recall-rebuild/compare/v0.1.41...v0.1.42
[0.1.41]: https://github.com/linkpain/dsh-recall-rebuild/compare/v0.1.40...v0.1.41
[0.1.40]: https://github.com/linkpain/dsh-recall-rebuild/tree/v0.1.40
[0.1.35]: https://github.com/linkpain/dsh-recall-rebuild/compare/v0.1.34...v0.1.35
[0.1.34]: https://github.com/linkpain/dsh-recall-rebuild/compare/v0.1.33...v0.1.34
[0.1.33]: https://github.com/linkpain/dsh-recall-rebuild/compare/v0.1.32...v0.1.33
[0.1.32]: https://github.com/linkpain/dsh-recall-rebuild/compare/v0.1.31...v0.1.32
[0.1.31]: https://github.com/linkpain/dsh-recall-rebuild/compare/v0.1.30...v0.1.31
[0.1.30]: https://github.com/linkpain/dsh-recall-rebuild/compare/v0.1.29...v0.1.30
[0.1.29]: https://github.com/linkpain/dsh-recall-rebuild/compare/v0.1.28...v0.1.29
[0.1.28]: https://github.com/linkpain/dsh-recall-rebuild/compare/v0.1.27...v0.1.28
[0.1.27]: https://github.com/linkpain/dsh-recall-rebuild/compare/v0.1.26...v0.1.27
[0.1.26]: https://github.com/linkpain/dsh-recall-rebuild/compare/v0.1.25...v0.1.26
[0.1.25]: https://github.com/linkpain/dsh-recall-rebuild/releases/tag/v0.1.25
