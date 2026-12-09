/**
 * 记忆识海 · 星系渲染器(第三态,零依赖,浏览器侧)。
 *
 * 与前两个渲染器并列、互不干扰:
 * - 2D(sea-view.js)靠点云描出脑剪影;
 * - 3D(sea-view3d.js)把同一份 (u, v) 鼓成椭球,切换靠 morph 沿深度鼓起来;
 * - 本文件把同一批记忆摆成一颗有旋臂的星系,位置来自 sea-core.js 的 placeGalaxy。
 *
 * 星系位置不映射回脑轮廓,**所以不能用 morph**:morph 的前提是两种投影共享 (u, v),
 * 而这里连横向坐标都是极坐标算出来的。2D/3D 与星系之间改成交叉淡入淡出。
 *
 * 画面分三层,各管一件事(参考真实星系照片的分层,不要混):
 * - 星尘(dust):几百团柔光,负责「雾」和旋臂的连续感;
 * - 星沙(star field):近万颗 1~2px 硬点,负责「密」—— 参考图的第一观感是密,不是亮;
 * - 记忆星(node):几十~几百颗带辉光的亮星,负责「可读」,悬停/点击只认它。
 *
 * 性能策略与 3D 一致:星尘 / 星沙 / 核球 / 远星全烘焙进离屏静态层,只在数据与尺寸
 * 变化时重建(相机怎么转都不重烘)。差别在于贴回的方式:静态层按**盘面坐标**烘,
 * 每帧切成 RINGS 个同心环、各转各的角贴回去 —— 这就是漩涡。节点与连线不烘,
 * 每帧按同一个 _nodeTheta() 投影,才跟得上环。
 *
 * 旋转只有**一套**:半径差速。整盘刚性自转已经去掉 —— 两套叠在一起时盘边匀速、
 * 盘心忽快忽慢,观感是「外圈拖着里圈来回荡」,不是漩涡。
 */
import { galaxyOrbit, galaxyTheta0, placeGalaxy } from './sea-core.js';
import { TYPE_COLOR } from './sea-view.js';

/** 拖动灵敏度(弧度/像素)。 */
const DRAG_SENS = 0.0055;
/** 惯性衰减(每帧)。 */
const INERTIA = 0.93;
/** 惯性停止阈值(弧度/帧)。 */
const INERTIA_MIN = 0.0006;
/** 滚轮缩放倍率(每格)。 */
const ZOOM_STEP = 1.1;
/** 视距范围:太近盘面出画,太远旋臂糊成一个点。 */
const DIST_MIN = 1.5;
const DIST_MAX = 6.5;
/** 默认视距:近端比远端大约 1.2 倍,盘面倾斜但不塌扁。 */
const DIST_DEFAULT = 3.2;
/** 倾角范围:0 是正对盘面(纯俯视),π/2 是侧看(一条线)。 */
const TILT_MIN = 0.35;
const TILT_MAX = 1.45;
/** 默认倾角:约 68°,盘压得更平更像参考图 —— 旋臂仍看得清,但第一眼是「一张铺开的盘」。 */
const TILT_DEFAULT = 1.26;
/** 点击判定。 */
const CLICK_SLOP = 5;
const CLICK_MS = 250;
/** 交叉淡入淡出时长(ms),与 2D/3D 的 MORPH_MS 对齐。 */
export const NEBULA_FADE_MS = 480;

/** 建置戳:面板把它显示在 ⚙ 底下。
 * 存在的理由很实际:星云的模块是从插件目录加载的,cache-control 只保证「重新加载时回源」,
 * 已经开着的老标签页会一直跑内存里那份旧代码。用户报「还是顺时针」时,第一件事不是改代码,
 * 而是让这行字出现 —— 没这行字 = 跑的是旧模块,先硬刷。
 * 改渲染行为就换一次这个字符串。 */
export const NEBULA_BUILD = 'neb-1207-flow';

/** 漩涡差速:记忆星的角速度随半径递减,ω(r) / ω(盘边)。
 * 0.75 ⇒ 盘心比盘边快 1.75 倍。太小(1.1)肉眼看不出「各转各的」,
 * 太大(>2.5)记忆星几十秒就被甩出旋臂、看着像掉帧。 */
const VORTEX_GAIN = 0.75;
/** 缠绕上限(rad):内外圈相对转角的**最大值**,不随运行时间增长。
 * 上一版用 rotor(= 时间积分)直接乘 omegaRel,数学上没错,但差速下相对位移
 * 无界增长:0.08 rad/s × 0.75 ≈ 0.06 rad/s,跑到 20 rad(≈ 2.4 分钟)时
 * 旋臂被搅成均匀毛球,星系整体轮廓消失(实测 preview/vortex3/w20.png)。
 * 1.05 rad ≈ 60°:臂被拉弯到看得出「里圈领跑、外圈落后」,但还没拧成小卷。 */
const SHEAR_MAX = 1.05;
/** 缠绕的饱和尺(相位单位 = rad):剪切量 = SHEAR_MAX·tanh(相位 / SHEAR_RISE)。
 * **单调**:内圈永远领先外圈、只朝一个方向推进,绝不回摆。上一版是
 * SHEAR_MAX·sin —— 一个周期里盘心的瞬时角速度在 0.95~8.2°/s 之间起伏 8.7 倍,
 * 观感是「外圈拖着里圈来回荡」,那正是两套旋转打架的主观来源。
 * 相位按 0.08 rad/s 累加,所以 tanh 的参数是 t/(SHEAR_RISE/0.08) = t/100:
 * 盘心初始相对角速度 = SHEAR_MAX·0.75·0.08/SHEAR_RISE ≈ 0.45°/s,
 * 约 3 分钟走到 95%,之后停在「里圈领跑 60°」的稳定螺旋上(不回摆、也不糊成毛球)。
 * 调大 = 缠得更慢更久(但一开始更不明显);调小 = 更快缠紧并停住。
 * 曾经试过 2.2:一分钟内就彻底停住,整幅图像是静止的,反而像卡了。 */
const SHEAR_RISE = 8;
/** 漩涡分环数:静态图按半径切成这么多圈,每圈各转各的。
 * 24 环时相邻环的转角差只有 2~3°,在颗粒状星沙上看不出接缝;
 * 再少(12 环以下)暗尘带上会露出阶梯。 */
const RINGS = 32;
/** 半径 → 角速度系数(1 = 与盘面同位相,1.75 = 盘心)。r 超出 1 的部分按 1 算。 */
const vortexShape = (r) => Math.max(0, 1 - Math.min(1, Math.abs(r)));
/** 半径 → 相对转角系数(rad/rad):盘边 0、盘心 VORTEX_GAIN。
 * 它乘的是**有界剪切量**,不再乘时间 —— 里外圈的相对转角永远被 SHEAR_MAX 关住,
 * 不会累积成毛球。整盘的自转已经取消,屏幕上只剩这一套旋转。 */
const omegaRel = (r) => VORTEX_GAIN * vortexShape(r);

/** 示踪流线:让盘面「永远在动」的那一层。
 *
 * 静态层只能有界缠绕(tanh 饱和,约 3 分钟后形状定格)—— 这是「不糊成毛球」的
 * 必付代价,付完的代价就是画面最终静止。所以另铺一层**每帧重画**的示踪粒子:
 * 它们不携带旋臂形状,只是沿各自半径单向绕行,所以永远在动、也永远搅不糊;
 * 角度对 2π 取模,绕满一圈正好回到原点,不存在「回绕跳一下」;
 * 相位只朝一个方向累加 ⇒ 绝不反向,不需要「隔几分钟反向往回缓释」那种回摆。
 * 内圈快、外圈慢(vortexShape),所以是水槽里的漩涡,而不是一张照片在转。 */
const FLOW_COUNT = 1400;
/** 示踪粒子的角速度倍率:dθ/dt = FLOW_RATE·(底速 + 差速)·autoRotateSpeed。
 * 底速留给盘边 —— 完全跟着 vortexShape 的话盘边 ω=0、一动不动,整幅图看上去
 * 会退化成「只有核心在打转」。0.22 让外缘仍有约 2°/s、内圈 9.2°/s,
 * 里外差 4.5 倍,漩涡的方向感就靠这个比例读出来。 */
const FLOW_RATE = 2.0;
const FLOW_FLOOR = 0.22;
/** 拖尾时长(秒):一粒示踪粒子画成「当前位置 → 0.22 秒前的位置」之间的一小段,
 * 于是速度越快拖尾越长 —— 内圈的线条明显比外圈长,差速不用盯着看也能读出来。 */
const FLOW_TAIL_T = 0.22;

/**
 * 星尘调色。**按半径取色,不按旋臂取色** —— 先用旋臂分色试过一版,
 * 结果是四条各一色的大香肠,完全不像真星系:真实星系的颜色是
 * 「核球暖黄 → 盘中间白 → 外圈蓝」的径向梯度,粉/青只是散落的 HII 区。
 */
const DUST_COLORS = [
  [255, 226, 186], // 0 核球暖黄(老年星)
  [214, 228, 255], // 1 盘内侧白
  [150, 190, 255], // 2 盘外侧蓝(年轻星团)
  [178, 162, 255], // 3 紫(电离氢)
  [255, 150, 190], // 4 粉(Hα 发射区,稀疏打点)
  [140, 235, 232], // 5 青(OIII 区,稀疏打点)
];

/** 半径 + 一枚随机数 → 调色板下标。见 DUST_COLORS 的注释。 */
function dustTint(r, u) {
  if (r < 0.22) return u < 0.75 ? 0 : 1;
  if (r < 0.45) return u < 0.45 ? 1 : u < 0.78 ? 2 : 3;
  if (u < 0.62) return 2;
  if (u < 0.78) return 3;
  return u < 0.92 ? 4 : 5;
}

/**
 * 星点取色:比星尘更冷、更淡。
 * 星点负责「密」,星尘负责「雾」,两者分开取色,叠起来才不会糊成一坨奶油。
 */
const STAR_RGB = [
  '255,240,220', // 0 核球:暖白
  '236,242,255', // 1 盘内:近白
  '198,216,255', // 2 盘外:冷蓝
  '186,170,255', // 3 紫
  '255,196,214', // 4 粉
];

/** 半径 + 一枚随机数 → STAR_RGB 下标。 */
function starTint(r, u) {
  if (r < 0.18) return u < 0.62 ? 0 : 1;
  if (r < 0.42) return u < 0.5 ? 1 : u < 0.86 ? 2 : 3;
  if (u < 0.46) return 2;
  if (u < 0.82) return 3;
  return u < 0.93 ? 1 : 4;
}

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

function makeGlowSprite(size) {
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const g = c.getContext('2d');
  const r = size / 2;
  const grad = g.createRadialGradient(r, r, 0, r, r, r);
  grad.addColorStop(0, 'rgba(244,250,255,1)');
  grad.addColorStop(0.12, 'rgba(226,240,255,0.86)');
  grad.addColorStop(0.3, 'rgba(176,208,246,0.30)');
  grad.addColorStop(0.62, 'rgba(130,175,232,0.07)');
  grad.addColorStop(1, 'rgba(110,160,225,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, size, size);
  return c;
}

/** 单色柔光贴图(星尘用):中心亮、外圈极慢衰减,叠起来才像气体而不是点。 */
function makeTintSprite(size, rgb) {
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const g = c.getContext('2d');
  const r = size / 2;
  const head = 'rgba(' + rgb[0] + ',' + rgb[1] + ',' + rgb[2] + ',';
  const grad = g.createRadialGradient(r, r, 0, r, r, r);
  grad.addColorStop(0, head + '0.75)');
  grad.addColorStop(0.28, head + '0.34)');
  grad.addColorStop(0.6, head + '0.11)');
  grad.addColorStop(1, head + '0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, size, size);
  return c;
}

/** 远景星场:球壳上的点,转动相机时反向滑动,纵深才出得来。 */
function makeStars(count) {
  const out = [];
  let seed = 20261206;
  const rnd = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  for (let i = 0; i < count; i += 1) {
    out.push({
      x: (rnd() * 2 - 1) * 1.9,
      y: (rnd() * 2 - 1) * 1.9,
      z: (rnd() * 2 - 1) * 1.9,
      r: 0.4 + rnd() * 1.1,
      a: 0.06 + rnd() * 0.32,
    });
  }
  return out;
}

export class SeaViewNebula {
  /**
   * @param {HTMLCanvasElement} canvas 画布。
   * @param {{ onHover?: Function, onSelect?: Function, onCamera?: Function }} [opts]
   */
  constructor(canvas, opts = {}) {
    this.canvas = canvas;
    this.opts = opts;
    this.ctx = canvas.getContext('2d');
    this.staticLayer = document.createElement('canvas');
    this.bloomLayer = document.createElement('canvas');
    this.glow = makeGlowSprite(96);
    this.dustSprites = new Map();
    this.stars = makeStars(520);

    this.nodes = [];
    this.links = [];
    this.query = '';
    this.selected = null;
    this.hovered = null;

    this.yaw = 0.55;
    this.tilt = TILT_DEFAULT;
    this.dist = DIST_DEFAULT;
    this.yawVel = 0;
    this.tiltVel = 0;
    this.autoRotate = true;
    // 涡旋推进速率(rad/s,不是 rad/帧):每帧再乘 dt,刷新率从 60 换到 144 也不变。
    // 它现在是**剪切相位**的推进速率,不再直接是屏幕角速度 —— 实际转角由
    // _shear() 的 tanh 饱和曲线给出。
    this.autoRotateSpeed = 0.08;
    // 涡旋的绕向:-1 = 逆时针(默认),+1 = 顺时针。⚙ 的两个按钮改它。
    // 它决定剪切相位往哪边累加:内圈在屏幕上朝哪边领跑,整盘只有这一套运动。
    // 符号来自实测:相位累加为正 ⇒ 记忆星 theta 减小 ⇒ 盘右缘的点往上走 ⇒ 逆时针。
    this.spin = -1;
    // 剪切相位(秒,**有符号**):只随时间单向推进,不随帧率。
    // 掉头时它从当前值往回走,所以改绕向不会让盘面跳一下。
    this.shearT = 0;

    this.w = 0;
    this.h = 0;
    this.dpr = 1;
    this.dirty = true;
    this.raf = 0;
    this.t0 = 0;

    this.dragging = false;
    this._downX = 0;
    this._downY = 0;
    this._downYaw = 0;
    this._downTilt = 0;
    this._downAt = 0;
    this._moved = 0;

    this._onDown = (ev) => this._handleDown(ev);
    this._onMove = (ev) => this._handleMove(ev);
    this._onUp = (ev) => this._handleUp(ev);
    this._onLeave = () => {
      if (this.hovered) {
        this.hovered = null;
        this.opts.onHover?.(null, 0, 0);
      }
    };
    this._onWheel = (ev) => {
      ev.preventDefault();
      this.setZoom(this.dist * (ev.deltaY > 0 ? ZOOM_STEP : 1 / ZOOM_STEP));
    };
    this._onDbl = () => this.resetCamera();
    this._onClick = () => this._handleClick();

    canvas.addEventListener('pointerdown', this._onDown);
    canvas.addEventListener('pointermove', this._onMove);
    canvas.addEventListener('pointerup', this._onUp);
    canvas.addEventListener('pointercancel', this._onUp);
    canvas.addEventListener('pointerleave', this._onLeave);
    canvas.addEventListener('wheel', this._onWheel, { passive: false });
    canvas.addEventListener('dblclick', this._onDbl);
    canvas.addEventListener('click', this._onClick);
  }

  /* ───────────────────────── 数据 ───────────────────────── */

  setData(nodes, links) {
    const now = performance.now();
    const prev = new Map(this.nodes.map((n) => [n.id, n]));
    const placed = nodes.map((n) => {
      const p = placeGalaxy(n.id);
      const old = prev.get(n.id);
      return {
        ...n,
        r: p.r,
        theta: p.theta,
        gz: p.z,
        arm: p.arm,
        bulge: p.kind === 'bulge',
        birth: old ? -1 : now,
        x: 0,
        y: 0,
        scale: 1,
        alpha: 1,
      };
    });
    const byId = new Map(placed.map((n) => [n.id, n]));
    const edges = [];
    for (const e of links) {
      const a = byId.get(e.source);
      const b = byId.get(e.target);
      if (a && b) edges.push({ a, b, w: clamp(e.weight ?? 0.5, 0.15, 1) });
    }
    this.nodes = placed;
    this.links = edges;
    this.hovered = null;
    this.dirty = true;
    return this;
  }

  // 查询与选中只影响外面的描边/压暗,_frame 每帧都会画,不需要重烘五万颗星。
  setQuery(q) {
    this.query = (q ?? '').trim();
  }

  select(id) {
    this.selected = id ? this.nodes.find((n) => n.id === id) ?? null : null;
  }

  /* ───────────────────────── 相机 ───────────────────────── */

  // 相机三件事(偏航/倾角/距离)全由 _frame 里的 2×2 矩阵吸收,一次重烘都不要。
  setCamera(yaw, tilt) {
    if (Number.isFinite(yaw)) this.yaw = yaw;
    this.tilt = clamp(Number.isFinite(tilt) ? tilt : this.tilt, TILT_MIN, TILT_MAX);
    this.opts.onCamera?.(this.cameraState());
  }

  setZoom(dist) {
    const d = Number(dist);
    if (!Number.isFinite(d)) return;
    this.dist = clamp(d, DIST_MIN, DIST_MAX);
    this.opts.onCamera?.(this.cameraState());
  }

  setAutoRotate(on) {
    this.autoRotate = !!on;
    // 关掉时清掉残留的惯性:否则开关写着「关」,画面还会自己滑一段。
    if (!this.autoRotate) {
      this.yawVel = 0;
      this.tiltVel = 0;
    }
  }

  /**
   * 转动方向(屏幕上的):-1 → yaw 减小 → 逆时针(默认);+1 → yaw 增大 → 顺时针。
   * 面板里 ⚙ 的两个按钮直接改它,不用改代码猜用户想要哪一边。
   */
  setSpin(dir) {
    this.spin = Number(dir) < 0 ? -1 : 1;
  }

  /** 当前方向:+1 逆时针 / -1 顺时针(面板回读用)。 */
  getSpin() {
    return this.spin;
  }

  resetCamera() {
    this.yawVel = 0;
    this.tiltVel = 0;
    this.dist = DIST_DEFAULT;
    this.setCamera(0.55, TILT_DEFAULT);
  }

  cameraState() {
    return { yaw: this.yaw, tilt: this.tilt, dist: this.dist };
  }

  /* ───────────────────────── 生命周期 ───────────────────────── */

  start() {
    if (this.raf) return;
    this.t0 = performance.now();
    const loop = () => {
      this._frame();
      this.raf = requestAnimationFrame(loop);
    };
    this.raf = requestAnimationFrame(loop);
  }

  stop() {
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
  }

  destroy() {
    this.stop();
    const c = this.canvas;
    c.removeEventListener('pointerdown', this._onDown);
    c.removeEventListener('pointermove', this._onMove);
    c.removeEventListener('pointerup', this._onUp);
    c.removeEventListener('pointercancel', this._onUp);
    c.removeEventListener('pointerleave', this._onLeave);
    c.removeEventListener('wheel', this._onWheel);
    c.removeEventListener('dblclick', this._onDbl);
    c.removeEventListener('click', this._onClick);
  }

  resize() {
    const rect = this.canvas.getBoundingClientRect();
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = Math.max(320, Math.round(rect.width));
    const h = Math.max(240, Math.round(rect.height));
    // 尺寸变化要有「死区」:面板里 1~2px 的布局抖动(滚动条、文字宽度、侧栏动画)
    // 不该触发重烘 —— 烘一次 30~50ms,正好是一眼能看见的顿挫,且发生在无关时机上,
    // 看起来就像「转着转着卡一下」。死区对着**已提交的尺寸**比,所以最多错 1px。
    if (Math.abs(w - this.w) < 2 && Math.abs(h - this.h) < 2 && dpr === this.dpr) return;
    this.w = w;
    this.h = h;
    this.dpr = dpr;
    this.canvas.width = Math.round(w * dpr);
    this.canvas.height = Math.round(h * dpr);
    this.staticLayer.width = this.canvas.width;
    this.staticLayer.height = this.canvas.height;
    this.bloomLayer.width = Math.max(1, Math.round(this.canvas.width / 4));
    this.bloomLayer.height = Math.max(1, Math.round(this.canvas.height / 4));
    this.dirty = true;
  }

  /* ───────────────────────── 投影 ───────────────────────── */

  /** 盘半径 1 → 屏幕像素。留边距,转到任何倾角都不出画。 */
  _scale() {
    // 参考图里盘几乎铺满画幅:0.47 时四周留了一大圈黑,像「一颗星配一圈虚空」。
    return Math.min(this.w, this.h) * 0.56;
  }

  /** 星系坐标 → 屏幕:绕盘轴偏航,再按倾角压扁,最后整体缩放。**正交,不是透视。**
   *
   * 这里原来有透视(k = dist / (dist - z2))。那是「抽一下回到原位」的根因:
   * 透视是**非线性**的,一旦把它烘进静态层,之后换个角度就只能整张位图乘 2×2 仿射,
   * 两者永远对不上 —— 于是每转 0.34 弧度必须重烘一次,画面「啪」地跳一帧再继续,
   * 看着就像一张循环的 GIF。正交投影下整个投影是纯线性的,相机怎么转都不用重烘。
   * 何况 dist≈3、盘半径≈1 这种尺度,真照片里近端远端也几乎等大。
   * 顺带,原来 dist 只在 k 的分母里出现、盘心处恒为 1,滚轮几乎不起作用;现在它是真缩放。
   */
  _project(r, theta, z) {
    const u = Math.cos(theta) * r;
    const v = Math.sin(theta) * r;
    const ct = Math.cos(this.tilt);
    const cyaw = Math.cos(this.yaw);
    const syaw = Math.sin(this.yaw);
    // **压扁必须在偏航之前冻结**。盘面高度 v 先按倾角压成 v*ct(再叠加 z 的抬起),
    // 然后整体绕盘轴转 —— 这样每个点都被同一个常数矩阵作用,静态层烘一次就能靠
    // 一个 3×2 矩阵跟住任何 yaw/tilt/dist,永远不用重烘。反过来的顺序(先转再压)
    // 压扁发生在旋转后的坐标系里,矩阵对不上,只能每转一点重烘一次 —— 那就是「抽」。
    const bx = u;
    // 盘厚度也要先进压缩轴再做偏航,否则 z 项同样无法被常数矩阵跟住。
    // 取 3.0 ≈ tan(TILT_DEFAULT) —— 在默认倾角下与原来的 v*ct - z*st 完全等价,
    // 只是把「按倾角抬升」换成了「先按固定厚度叠进 v、再统一压扁」。
    const by = (v - z * 3.0) * ct;
    const px = bx * cyaw - by * syaw;
    const py = bx * syaw + by * cyaw;
    const sc = this._scale() * (DIST_DEFAULT / this.dist);
    return {
      x: this.w / 2 + px * sc,
      y: this.h / 2 + py * sc,
      // 没有透视就没有「近大远亮」,t 退化成常量乘子(各处公式都按 0.5 校准过)。
      t: 0.5,
      k: 1,
    };
  }

  /* ───────────────────────── 静态层 ───────────────────────── */

  _dustSprite(i) {
    let s = this.dustSprites.get(i);
    if (!s) {
      s = makeTintSprite(128, DUST_COLORS[i % DUST_COLORS.length]);
      this.dustSprites.set(i, s);
    }
    return s;
  }

  /**
   * 密度波落点:给定极半径 → 椭圆轨道 → 盘面极坐标。
   *
   * 旋臂不是「按 l = arm + r*TWIST 画四条线」,而是**挤**出来的:
   * sea-core.js 的 galaxyTheta0 会把参数角往椭圆长轴两端(线速度最慢、
   * 恒星滞留最久、密度最高)收。星尘和星沙都走这里,臂才会是
   * 「密度的结果」而不是「描的边」。
   */
  _wavePoint(r, rand) {
    const theta0 = galaxyTheta0(r, rand);
    const p = galaxyOrbit(r, theta0, rand() < 0.5 ? 1 : 0);
    // 轨道半径不等于极半径(椭圆偏心的必然结果),钳一下免得外圈飞出画
    return { r: Math.min(1.14, Math.hypot(p.x, p.y)), theta: Math.atan2(p.y, p.x) };
  }

  /**
   * 星尘场:沿旋臂独立撒一遍,和记忆节点**无关**。
   *
   * 第一版是「每条记忆撒三团」,出来是四串断续的大光斑 —— 节点稀疏的地方臂就断了。
   * 真星系的旋臂是连续气体,记忆只是嵌在臂里的亮星,所以这里单独生成一份场,
   * 密度按半径衰减、横向抖动随半径放大,臂才连得起来。
   */
  _dustField() {
    if (this.dust) return this.dust;
    let seed = 20261206;
    const rand = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    const out = [];
    // 星尘也走密度波:_wavePoint 已经把点挤到臂上,这里只负责「雾」的浓淡。
    // 以前按 a/ARMS 四条等角线撒,出来是四条等粗的带 —— 臂没有粗细和断口。
    // 数量从 1500 砍到 700、亮度再降一半:参考图里几乎没有「雾」,
    // 整片盘都是细点。星尘留多了只会把星沙糊成棉花糖(上一版截图就是这么废的),
    // 它现在只干一件事 —— 在两颗星之间垫一层极淡的底,免得盘面看着像撒沙子的黑板。
    for (let i = 0; i < 700; i += 1) {
      // 径向密度:pow < 1 让点聚在内圈,外圈自然稀
      const t = Math.pow(rand(), 0.62);
      const r = 0.1 + t * 0.92;
      const w = this._wavePoint(r, rand);
      out.push({
        r: w.r,
        theta: w.theta,
        z: (rand() - 0.5) * 0.07 * (1 - 0.45 * t),
        size: 0.062 + 0.1 * t + rand() * 0.035,
        alpha: (0.018 - 0.013 * t) * (0.6 + 0.8 * rand()),
        tint: dustTint(r, rand()),
      });
    }
    // 少量 HII 亮结:几颗小的高亮粉/青点,给臂上加点「结」
    for (let i = 0; i < 110; i += 1) {
      const t = Math.pow(rand(), 0.55);
      const r = 0.24 + t * 0.74;
      const w = this._wavePoint(r, rand);
      out.push({
        r: w.r,
        theta: w.theta,
        z: (rand() - 0.5) * 0.05,
        size: 0.03 + rand() * 0.05,
        alpha: 0.055 + rand() * 0.07,
        tint: rand() < 0.5 ? 4 : 5,
      });
    }
    this.dust = out;
    return out;
  }

  /**
   * 星点场:密到像一团星沙,而不是几颗亮星。
   *
   * 参考图的关键不是「四条臂上的几百颗」,是「几万颗小米粒铺满整个盘」——
   * 所以这里按盘面撒点(指数分布:核球密、外圈稀),旋臂只做**弱**调制
   * (接受概率 0.74±0.26),结构还在,但第一眼看到的是密。
   */
  _starField() {
    if (this.stars2) return this.stars2;
    let seed = 20261211;
    const rand = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    const out = [];
    // 参考图里是「几万颗」而不是「几千颗」:9000 颗在 1400px 的盘上仍看得出一颗颗
    // 独立的点,加密到 34000 之后粒度细到 1px 以下,第一眼才是「一片星沙」而不是
    // 「撒了一把亮豆子」。成本只是一次性烘焙,拖动时重建也就多几毫秒。
    const COUNT = 52000;
    for (let i = 0; i < COUNT; i += 1) {
      // 参考图里星点是从中心一路铺到盘边、密度只是「慢慢变稀」,
      // 所以用 pow(rand, 0.85) 而不是指数分布 —— 指数分布会把 90% 的点
      // 全塞进内核,外盘只剩稀稀几颗,看着像「一颗星配一圈虚边」。
      const t = Math.pow(rand(), 0.85) * 1.02;
      const r = 0.03 + t;
      // 超界**丢弃**而不是钳位:钳到 1.06 会让 4% 的点全钉在同一半径上,
      // 盘边出现一圈串珠似的硬边(截图实测),这正是参考图里没有的东西。
      // 指数分布本来就该自己淡出,不需要人为画边。
      if (r > 1.05) continue;
      // 外缘**软收**:pow 分布在 1.05 处还有可观密度,直接截断会在盘边留下
      // 一道硬椭圆轮廓(截图实测,像给星系贴了圈灰边)。让 alpha 从 0.62 起
      // 二次衰减、约 1.04 归零 —— 盘的边界要「化开到黑」,不能「切一刀」。
      const taper = r < 0.62 ? 1 : Math.max(0, 1 - (r - 0.62) / 0.42);
      const edge = taper * taper;
      if (edge < 0.004) continue;
      // 绝大多数点走密度波(被挤到臂上),均匀散点只留一成且压暗一半:
      // 臂能不能读出来,取决于**臂间是不是黑的**。散点给多了,臂间就是一层
      // 灰噪,再密的臂也浮不出来(上一版截图整张盘发灰就是这个原因)。
      const onArm = rand() < 0.84;
      let pr = r;
      let theta = rand() * Math.PI * 2;
      if (onArm) {
        const w = this._wavePoint(r, rand);
        pr = w.r;
        theta = w.theta;
      }
      out.push({
        r: pr,
        theta,
        z: (rand() - 0.5) * 0.11 * Math.max(0.22, 1 - r),
        // 颗粒必须小于 1px:超过 1.5px 就变成「豆子」,再密也糊不成星沙
        size: 0.62 + rand() * 1.1 + (r < 0.2 ? 0.5 : 0),
        // 参考图里星点是**看得见的一颗颗**,不是一层雾。alpha 给到 0.3~0.95
        // 并留出很大的方差的理由:绝大多数是暗米粒,少数几颗特别亮 ——
        // 均匀的中等亮度叠出来只会是一张灰纸。
        alpha:
          (0.3 + Math.pow(rand(), 2.2) * 0.65) *
          (onArm ? 1 : 0.4) *
          (r < 0.16 ? 0.5 : 1) *
          edge,
        tint: starTint(r, rand()),
      });
    }
    this.stars2 = out;
    return out;
  }

  /** 少数会闪的星:静态层是死的,闪烁每帧补几十颗就够,成本可忽略。 */
  _twinkles() {
    if (this.twinkles) return this.twinkles;
    let seed = 20261212;
    const rand = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    const out = [];
    for (let i = 0; i < 70; i += 1) {
      const t = -Math.log(1 - rand() * 0.92) / 2.2;
      const r = 0.05 + t;
      if (r > 1.0) continue; // 同上:钳位会让闪烁星在最外圈排成一环
      out.push({
        r,
        theta: rand() * Math.PI * 2,
        z: (rand() - 0.5) * 0.06,
        size: 3 + rand() * 4.5,
        sp: 0.55 + rand() * 1.7,
        ph: rand() * Math.PI * 2,
      });
    }
    this.twinkles = out;
    return out;
  }

  /**
   * 暗尘带:旋臂**内侧**的一把把黑纱。
   *
   * 这是参考图里最重要的结构,也是最容易漏的一层:星系的旋臂之所以看得出来,
   * 不是因为臂里星多(密度差只有 1.4 倍,肉眼几乎分不出),而是因为**臂和臂之间
   * 挡着一条更黑的尘埃带**。只叠加不加暗,盘面永远是一团均匀的雾。
   *
   * 用 destination-out 反向擦除已画好的亮层,所以必须排在星尘/星沙之后、
   * 核球与节点之前 —— 核和记忆星不能被擦。
   */
  _lanes() {
    if (this.lanes2) return this.lanes2;
    let seed = 20261213;
    const rand = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    const out = [];
    // 只在盘晕退到背景之后才敢用:暗带擦的是星沙,擦不到「一层灰雾」,
    // 否则会露出斑块状的灰色涂抹(上一版截图实测)。
    const COUNT = 190;
    for (let i = 0; i < COUNT; i += 1) {
      // 只在中外盘出现:核球区被擦会露出一个黑洞,反而假
      const t = Math.pow(rand(), 0.7);
      const r = 0.24 + t * 0.7;
      const w = this._wavePoint(r, rand);
      // 偏到**臂与臂之间**:四条臂的角间距是 π/2,只看臂上压一道黑,那是把臂
      // 自己挖暗,反而更看不出结构。真正让臂读出来的是「臂亮、臂间黑」,
      // 所以暗带要落在 π/4 附近,宽度覆盖得住,又不能盖到臂心。
      // lag 必须**随机得足够宽**:上一版锁死在 -0.16..-0.46 一个窄带里,加上 190 个
      // 点沿臂等距排开,就成了「一串等间距的珠子」——那正是臂上那股编织感的来源。
      // 现在把落点摊开到 -0.08..-0.62,再叠径向抖动,暗带才连成一条有粗有细的纱。
      const lag = -(0.08 + rand() * 0.54);
      out.push({
        // 径向也抖一点:否则所有暗带都精确贴在同一条等 r 曲线上,还是会露出等距感。
        r: Math.min(1.06, Math.max(0.2, w.r + (rand() - 0.5) * 0.06)),
        theta: w.theta + lag,
        z: (rand() - 0.5) * 0.05,
        // 长度随半径放大:内圈细碎,外圈成条
        size: 0.035 + 0.075 * t + rand() * 0.045,
        // 沿臂方向拉长 1.1~3.2 倍:圆点叠圆点必然成珠,拉长的斑块才会接成条。
        len: 1.1 + rand() * 2.1,
        alpha: (0.1 + rand() * 0.16) * (1 - 0.3 * t),
      });
    }
    this.lanes2 = out;
    return out;
  }

  /** 暗带用的柔边圆:纯 black 的径向渐变,靠 destination-out 把亮度擦掉。 */
  _laneSprite() {
    if (this.laneSprite) return this.laneSprite;
    const size = 128;
    const c = document.createElement('canvas');
    c.width = size;
    c.height = size;
    const g = c.getContext('2d');
    const r = size / 2;
    const grad = g.createRadialGradient(r, r, 0, r, r, r);
    grad.addColorStop(0, 'rgba(0,0,0,0.92)');
    grad.addColorStop(0.45, 'rgba(0,0,0,0.5)');
    grad.addColorStop(0.78, 'rgba(0,0,0,0.16)');
    grad.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = grad;
    g.fillRect(0, 0, size, size);
    this.laneSprite = c;
    return c;
  }

  _buildStatic() {
    const g = this.staticLayer.getContext('2d');
    const w = this.w;
    const h = this.h;
    g.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    g.clearRect(0, 0, w, h);
    // 静态层现在按**盘面坐标**烘:yaw = 0、tilt = 0、dist = 默认值。
    // 原因是漩涡要用「按半径分环、每环各转各的」来实现 —— 烘的时候把相机
    // 烘进去,环就只能整张转,又回到「一张照片在转」的观感。相机三项
    // (偏航/倾角/距离)全部留给 _drawDisk 里的那个 2×2,所以照样不用重烘。
    const savedCam = { yaw: this.yaw, tilt: this.tilt, dist: this.dist };
    this.yaw = 0;
    this.tilt = 0;
    this.dist = DIST_DEFAULT;
    const sc = this._scale();
    // 这里原来有 skipHeavy(拖拽时跳过星尘和暗尘带,换 30% 的烘焙速度)。
    // 相机已经不再驱动重烘了,这条快路径失去意义;而且它本身就是第二个「抽动源」:
    // 松手瞬间星尘和暗纱突然从无到有,像雾被补画上去。删掉。


    // 1) 远景星场不在这一层了。它以前烘在这儿,而这一层现在整张被 2×2 矩阵转 ——
    //    远景会跟着盘一起转,「视差」就没了。改到 _frame 里每帧画(见 _drawBackdrop)。


    // 2) 盘的整体辉光:一个压扁的椭圆渐变,给整颗星系打底
    g.save();
    g.translate(w / 2, h / 2);
    g.scale(1, Math.max(0.18, Math.abs(Math.cos(this.tilt))));
    // 半径铺到 1.28 并压低内侧:盘晕的边缘要「化开」,不能停出一道椭圆轮廓线
    // 盘晕只负责「星系外面那层极淡的光晕」。之前的 0.15 铺到 1.28 半径,
    // 在深色背景上直接显出一道灰色椭圆边 —— 参考图里盘是没有边界的,
    // 亮度一路化开到黑,所以这里压低一半、半径拉到 1.62。
    const diskGrad = g.createRadialGradient(0, 0, sc * 0.08, 0, 0, sc * 1.62);
    // 再压一半:盘晕本来是给「盘在哪」兜底的,但 52000 颗星自己就能说明盘在哪。
    // 它现在就剩一层几乎看不见的底色,作用是避免星沙之间露出生硬的黑洞。
    diskGrad.addColorStop(0, 'rgba(190,214,255,0.028)');
    diskGrad.addColorStop(0.38, 'rgba(150,180,245,0.018)');
    diskGrad.addColorStop(0.7, 'rgba(120,150,225,0.008)');
    diskGrad.addColorStop(1, 'rgba(110,140,220,0)');
    g.fillStyle = diskGrad;
    g.beginPath();
    g.arc(0, 0, sc * 1.62, 0, Math.PI * 2);
    g.fill();
    g.restore();

    // 3) 星尘:独立于节点的连续气体场。这是「像星系」的主笔 ——
    //    点云本身只是嵌在臂里的星,气体才把臂连起来。
    g.save();
    g.globalCompositeOperation = 'lighter';
    for (const d of this._dustField()) {
      const p = this._project(d.r, d.theta, d.z);
      const size = sc * d.size * (0.82 + 0.4 * p.t);
      g.globalAlpha = Math.min(1, d.alpha * (0.5 + 0.7 * p.t));
      g.drawImage(this._dustSprite(d.tint), p.x - size / 2, p.y - size / 2, size, size);
    }
    g.restore();

    // 3.5) 星沙:几万颗小米粒铺满整个盘。这一层才是「像参考图」的主笔 ——
    //     星尘给雾,星沙给密度,两者都不是节点,节点只是里面更亮的几颗。
    g.save();
    g.globalCompositeOperation = 'lighter';
    for (const s of this._starField()) {
      const p = this._project(s.r, s.theta, s.z);
      if (p.x < -4 || p.x > w + 4 || p.y < -4 || p.y > h + 4) continue;
      // **对齐到整像素**再画。这是整张图「清不清」的分水岭:0.9px 的矩形落在半像素上
      // 会被抗锯齿摊成 2×2 的 25% 灰点,五万颗这样的灰点叠起来就是一张均匀的雾纸;
      // 对齐之后每颗都是实打实的 1px,该黑的地方就真的黑,颗粒才浮出来。
      const raw = s.size * (0.72 + 0.55 * p.t);
      const size = raw < 1.35 ? 1 : Math.round(raw);
      g.globalAlpha = Math.min(1, s.alpha * (0.55 + 0.9 * p.t));
      g.fillStyle = 'rgb(' + STAR_RGB[s.tint] + ')';
      g.fillRect(Math.round(p.x - size / 2), Math.round(p.y - size / 2), size, size);
    }
    g.restore();

    // 3.8) 暗尘带:唯一一层**减光**的。旋臂能不能看出来全靠它 ——
    //     只叠加不加暗,40 万像素叠完就是一团均匀的雾,臂的 1.4 倍密度差肉眼分不出。
    //     用 destination-out 擦已画的亮层,所以必须在星尘/星沙之后、核球之前。
    g.save();
    g.globalCompositeOperation = 'destination-out';
    const laneSprite = this._laneSprite();
    for (const l of this._lanes()) {
      const p = this._project(l.r, l.theta, l.z);
      const size = sc * l.size * 2.1 * (0.82 + 0.4 * p.t);
      // 沿旋臂切向拉长:取臂上相邻两点量出局部方向,再把圆点压成椭圆。
      // 这一步是「编织感」的根治 —— 圆形图章等距叠放,接缝处就是一颗颗珠子;
      // 顺着臂拉长之后,相邻两块自然叠成一条连续的暗纱。
      const q = this._project(l.r + 0.02, l.theta + 0.05, l.z);
      const ang = Math.atan2(q.y - p.y, q.x - p.x);
      const len = size * (l.len ?? 1.6);
      g.globalAlpha = Math.min(1, l.alpha * (0.5 + 0.7 * p.t));
      g.save();
      g.translate(p.x, p.y);
      g.rotate(ang);
      g.drawImage(laneSprite, -len / 2, -size / 2, len, size);
      g.restore();
    }
    g.restore();

    // 4) 核球:中心一团亮核
    {
      const c = this._project(0, 0, 0);
      // 0.22 → 0.19:上一版核球半径太大,加上核点是 lighter 叠加,中心整整
      // 一片死白,把里面几百颗星全吞了。核该「小而亮」,不是「大而白」。
      const coreR = sc * 0.19;
      // 核不能再亮了:上一版加到 0.85 直接烧成一团死白,星系核该是
      // 「中间饱和、往外三段柔降」,把亮度摊到半径上,而不是全堆在中心。
      const core = g.createRadialGradient(c.x, c.y, 0, c.x, c.y, coreR);
      // 参考图的核是「亮但有颗粒」,不是一块烧白。中心压到 0.3、半径收到 0.3,
      // 让核球里那几百颗星自己透出来 —— 核是靠星星堆出来的,不是靠渐变涂出来的。
      // 四段亮度:0.34 → 0.5 小时核球还是有「一团暖光」的存在感,
      // 再靠半径 0.25 把它收住,不会糊成一块死白。
      core.addColorStop(0, 'rgba(255,246,226,0.24)');
      core.addColorStop(0.16, 'rgba(255,228,190,0.16)');
      core.addColorStop(0.44, 'rgba(236,208,186,0.075)');
      core.addColorStop(0.74, 'rgba(206,190,208,0.026)');
      core.addColorStop(1, 'rgba(200,180,200,0)');
      g.save();
      g.globalCompositeOperation = 'lighter';
      g.fillStyle = core;
      g.beginPath();
      g.arc(c.x, c.y, coreR, 0, Math.PI * 2);
      g.fill();
      // 核点:参考图中心有个明确的小亮核,不是均匀发光。半径只有 coreR 的 8%,
      // 但中心打到全白 —— 整张图最亮的那一点必须在这里,视线才落得住。
      const nucleus = g.createRadialGradient(c.x, c.y, 0, c.x, c.y, coreR * 0.15);
      // 0.72 → 0.5、半径 0.22 → 0.15:全白只留在最中心那一小点,
      // 往外立刻让给星沙的颗粒,核才不会糊成一块没有结构的白斑。
      nucleus.addColorStop(0, 'rgba(255,252,240,0.5)');
      nucleus.addColorStop(0.35, 'rgba(255,240,205,0.22)');
      nucleus.addColorStop(1, 'rgba(255,226,180,0)');
      g.fillStyle = nucleus;
      g.beginPath();
      g.arc(c.x, c.y, coreR * 0.15, 0, Math.PI * 2);
      g.fill();
      g.restore();
    }

    // 5) 连线与 6) 记忆星**不烘了**:漩涡差速下每一环的转角不同,静烘一张图
    //    就等于把所有环钉死在同一个角度上。连线跟节点走(同一个 theta),
    //    节点每帧只画三百来颗,成本可以忽略。见 _frame 里的 _drawLinks/_drawNodes。

    // 相机还回去。静态层本身是「盘面坐标」的,和相机无关。
    this.yaw = savedCam.yaw;
    this.tilt = savedCam.tilt;
    this.dist = savedCam.dist;
    this.dirty = false;
  }

  /** 远景星场:只用 yaw 的 0.35 倍慢转,所以盘转一圈它才挪一点点 —— 这就是视差纵深感。
   *  每帧 520 个 fillRect,比一次重烘便宜三个数量级,所以不烘。
   */
  _drawBackdrop(g) {
    const w = this.w;
    const h = this.h;
    const sc = this._scale();
    const spin = this.yaw * 0.35;
    g.save();
    g.globalCompositeOperation = 'lighter';
    g.fillStyle = '#cfe0ff';
    for (const s of this.stars) {
      const px = w / 2 + (s.x * Math.cos(spin) - s.z * Math.sin(spin)) * sc * 0.9;
      const py = h / 2 + (s.y * 0.5 + s.z * 0.2 * Math.sin(spin)) * sc * 0.9;
      if (px < -8 || px > w + 8 || py < -8 || py > h + 8) continue;
      g.globalAlpha = s.a;
      g.fillRect(px, py, s.r, s.r);
    }
    g.restore();
  }

  /** 用**当前**相机把每个节点的屏幕坐标刷一遍。
   *
   * 节点坐标原先只在 _buildStatic 里写一次。相机转动已经不重烘了,这里不刷的话,
   * 命中测试和聚焦环拿的是上次烘焙时的旧角度坐标 —— 转 19° 之后悬停就会点错星。
   * 三百来个节点,一帧几百次乘加,成本可以忽略。
   */
  _syncNodes() {
    const ox = this._ox ?? 0;
    const oy = this._oy ?? 0;
    for (const n of this.nodes) {
      const p = this._project(n.r, this._nodeTheta(n), n.gz);
      n.x = p.x + ox;
      n.y = p.y + oy;
      n.scale = 0.8 + 0.5 * p.t;
      n.alpha = 0.45 + 0.55 * p.t;
    }
  }

  /* ───────────────────────── 每帧 ───────────────────────── */

  _frame() {
    const now = performance.now();
    if (this.t0 === 0) this.t0 = now;
    this.resize();
    // 帧间隔取真实时间并夹到 50ms:切回标签页时 dt 会是好几秒,不夹的话
    // 画面一次转掉一大截 —— 那才是真的「抽一下」。
    const dt = Math.min(0.05, Math.max(0, (now - (this._prevT || now)) / 1000));
    this._prevT = now;

    let moved = false;
    if (!this.dragging) {
      if (Math.abs(this.yawVel) > INERTIA_MIN || Math.abs(this.tiltVel) > INERTIA_MIN) {
        this.yaw += this.yawVel;
        this.tilt = clamp(this.tilt + this.tiltVel, TILT_MIN, TILT_MAX);
        this.yawVel *= INERTIA;
        this.tiltVel *= INERTIA;
        moved = true;
      } else if (this.yawVel || this.tiltVel) {
        this.yawVel = 0;
        this.tiltVel = 0;
      }
      if (this.autoRotate && dt > 0) {
        // **盘面不再整体自转**。整盘刚性转 + 半径差速是两套旋转叠加:盘心的瞬时
        // 角速度会在 0.95~8.2°/s 之间起伏 8.7 倍(盘边恒 4.6°/s),观感像外圈
        // 拖着里圈来回荡,不是漩涡。现在整盘不动,运动全由半径差速承担 ——
        // 盘边几乎静止,越靠里转得越快,这才是水槽里那个漩涡。
        // 相位按真实时间推进(乘 dt):60Hz 与 144Hz 下推进速率一致,掉帧不会顿一下。
        // 光晕与星沙保持在盘面上不动,只有「里外圈的相对转角」在变 —— 这就是漩涡。
        // 有符号:改绕向时相位从当前值往回走,盘面不会跳。
        const adv = (this.spin < 0 ? 1 : -1) * this.autoRotateSpeed * dt;
        this.shearT += adv;
        moved = true;
      }
    }
    if (moved) this.cameraDirty = true;
    // **相机变了绝不重烘**。烘一次静态层 30~50ms,以前每到 0.34 弧度就撞一次:
    // 画面「啪」地跳一帧再继续,正是「像个 GIF、抽一下回到原位」的根因。
    // 静态层按**盘面坐标**烘(yaw=0、tilt=0),相机三项全由 _drawDisk 里的一次
    // 2×2 吸收;只有**内容**真变(setData / resize)才重烘。
    if (this.dirty) this._buildStatic();

    const g = this.ctx;
    const w = this.w;
    const h = this.h;
    const t = (now - this.t0) / 1000;
    g.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);

    const bg = g.createRadialGradient(w / 2, h * 0.5, 0, w / 2, h * 0.5, Math.max(w, h) * 0.72);
    // 背景必须真的接近黑。上一版中心 #080d1a(亮度 13)把整幅图的地板抬高了,
    // 星点再亮也只是「深灰纸上的浅灰点」,永远出不来参考图那种「黑绒上撒亮沙」。
    bg.addColorStop(0, '#05070e');
    bg.addColorStop(1, '#000000');
    g.fillStyle = bg;
    g.fillRect(0, 0, w, h);
    this._drawBackdrop(g);

    // 呼吸位移。这里以前在拖动时把位移归零(「否则手感发飘」),
    // 但归零本身就是一次 4px 的整体位移 —— 按下和松手各跳一下,和「抽」是同一种观感。
    // 幅度只有千分之三,拖着时根本察觉不到,不如让它一直呼吸。
    const dx = Math.sin(t * 0.19) * w * 0.003;
    const dy = Math.cos(t * 0.16) * h * 0.003;
    // 呼吸位移是整幅图的平移,记忆星与连线也得跟着,否则它们会相对盘面漂
    // 到 4px 之外 —— 那点位移在静止时看不出来,转动时就是「星在盘上滑」。
    this._ox = dx;
    this._oy = dy;
    // 盘面按半径分环贴回去:每一环各转各的角速度,这才是漩涡。
    this._drawDisk(g, dx, dy);
    // 静态层缠到上限就定格了,让画面「永远在动」的是这一层示踪流线。
    this._drawFlow(g);
    // 连线与记忆星跟着各自的环一起走 —— 它们在 _buildStatic 里已经不再烘了,
    // 因为差速旋转没有「整盘一个转角」这回事。
    this._drawLinks(g);
    // 节点坐标必须每帧跟着相机刷新(hit-test / 聚焦环 / 搜索高亮都吃它)。
    this._syncNodes();
    this._drawNodes(g);

    // 星沙是烘焙的静态图,闪不起来;于是每帧补几十颗会呼吸的亮星 ——
    // 整片星空「活着」的感觉几乎全来自这几十颗,成本却只有几十次 drawImage。
    g.save();
    g.globalCompositeOperation = 'lighter';
    for (const s of this._twinkles()) {
      // 闪烁星也要跟着自己的环转,否则它们相对盘面是「钉住」的,漩涡观感会被拖回刚性。
      const q = this._project(s.r, s.theta - this._shear() * omegaRel(s.r), s.z);
      const p = { x: q.x + this._ox, y: q.y + this._oy };
      const a = 0.10 + 0.42 * (0.5 + 0.5 * Math.sin(t * s.sp + s.ph));
      const size = Math.max(2, s.size * (0.7 + 0.5 * p.t));
      g.globalAlpha = a * (0.45 + 0.7 * p.t);
      g.drawImage(this.glow, p.x - size * 2, p.y - size * 2, size * 4, size * 4);
    }
    g.restore();

    if (this.selected || this.hovered) this._drawFocus(g, t);
    if (this.query) this._drawDim(g);

    // bloom 以前在拖动时关掉(省一次降采样)。但关掉等于拖动期间整幅图暗一档:
    // 按下暗、松手亮,又是一次「抽」。一次 1/4 降采样 + 一次放大在现代浏览器上可以忽略。
    {
      const b = this.bloomLayer.getContext('2d');
      b.clearRect(0, 0, this.bloomLayer.width, this.bloomLayer.height);
      b.drawImage(this.canvas, 0, 0, this.bloomLayer.width, this.bloomLayer.height);
      g.save();
      g.globalCompositeOperation = 'lighter';
      g.globalAlpha = 0.2;
      g.drawImage(this.bloomLayer, 0, 0, w, h);
      g.restore();
    }
  }

  /** 记忆星的当前相位:在**盘面坐标**里各转各的。
   * 只吃剪切相位,不含 drag —— 拖动改的是观察角度,
   * 不该让记忆星在盘面上额外滑一圈,否则松手后它们的位置和离心力都对不上。
   */
  _nodeTheta(n) {
    // 只有**半径差速**这一项:盘边(omegaRel = 0)一点都不动,盘心最多领先/落后
    // |_shear()|·VORTEX_GAIN(≈ 45°)。整体转不在这里做 —— 那是相机 yaw 的事,
    // 两边都加就会把观感速度翻倍。
    return n.theta - this._shear() * omegaRel(n.r);
  }

  /** 当前剪切量(rad,**有界且单调**):SHEAR_MAX·tanh(相位 / SHEAR_RISE)。
   * 相位只朝一个方向累加,所以内圈始终领先外圈、绝不回摆 —— 屏幕上只有一个旋转,
   * 不会出现「整盘正转 + 内圈来回荡」互相打抵消。缠到 ±SHEAR_MAX 就停住,
   * 形状固定在「里圈领跑」的螺旋上,不会像无界累积那样糊成毛球。 */
  _shear() {
    return SHEAR_MAX * Math.tanh(this.shearT / SHEAR_RISE);
  }

  /** 把烘焙好的盘面按半径分环贴回去。**漩涡就差这一段**:
   * 每一环按 omegaRel(r) 各转各的角,内圈快、外圈慢,所以臂会被越缠越紧;
   * 整张图刚性转的话,看起来始终是「一张照片在转」,不是漩涡。
   *
   * 裁剪必须建在**盘面坐标**里:倾角把盘压扁到 0.31 之后,屏幕上的圆
   * 根本不对应盘上的环(环在屏幕上是扁椭圆)。所以先把该环的矩阵装上去、
   * 在盘面坐标里切出圆环,再贴图 —— 停在任何倾角上都不会串环。
   */
  _drawDisk(g, dx, dy) {
    const w = this.w;
    const h = this.h;
    const cx = w / 2;
    const cy = h / 2;
    const U = this._scale();
    // 盘外还有星沙(r 最大到 1.14)和盘晕(1.62,是一个**径向对称**的渐变)。
    // 最外环取到 2.4U:盘晕比盘大一圈,裁剪线必须落在晕外面,否则会在
    // 极淡的光晕上切出一道硬边(那是最刺眼的一种接缝)。
    const R = U * 2.4;
    const step = R / RINGS;
    const q = DIST_DEFAULT / this.dist;
    const ct = Math.cos(this.tilt);
    const cyaw = Math.cos(this.yaw);
    const syaw = Math.sin(this.yaw);
    const TAU = Math.PI * 2;
    // 从外往里贴:每环的裁剪块是圆环,内圈随后覆盖外圈在环内侧的残留。
    for (let i = RINGS - 1; i >= 0; i -= 1) {
      // 环的内外沿各向外多留 0.75px:相邻两环在共同边界上各只画一半 alpha,
      // 不留这段重叠就会在盘面上转出 32 圈极淡的暗环(叠加后肉眼可见)。
      // 内环后画、盖住外环的外沿,重叠带不到 1px,亮度差看不出来。
      const r1 = (i + 1) * step + 0.75;
      const r0 = i * step;
      // 整环取一个角速度(取环心):和环内星沙的实际速度差 < 4%,看不出分层。
      // 和 _nodeTheta 必须逐字同源,否则记忆星会相对盘面滑(看着像在盘上打转)。
      const ang = -this._shear() * omegaRel((r0 + r1) / 2 / U);
      const ca = Math.cos(ang);
      const sa = Math.sin(ang);
      // M = q · R(yaw) · diag(1, cos(tilt)) · R(环转角)
      // 压扁夹在两次旋转中间,和 _project 逐字一致 —— 顺序换掉就会错位。
      const m11 = (cyaw * ca - syaw * ct * sa) * q;
      const m21 = (syaw * ca + cyaw * ct * sa) * q;
      const m12 = (-cyaw * sa - syaw * ct * ca) * q;
      const m22 = (-syaw * sa + cyaw * ct * ca) * q;
      g.save();
      g.translate(cx + dx, cy + dy);
      g.transform(m11, m21, m12, m22, 0, 0);
      // 圆环必须用两条独立子路径拼:外圈 false + 内圈 true,中间**不能**让
      // arc 自动连线 —— 否则每条弧的起点都会被一条从 r1 连到 r0 的直线接上,
      // 在盘面上切出 32 道沿半径的黑缝(核球被切成楔形就是这么来的)。
      g.beginPath();
      g.arc(0, 0, Math.max(0.5, r1), 0, TAU, false);
      if (i > 0) {
        g.moveTo(r0, 0);
        g.arc(0, 0, r0, 0, TAU, true);
      }
      g.closePath();
      g.clip();
      g.drawImage(this.staticLayer, -w / 2, -h / 2, w, h);
      g.restore();
    }
  }

  /** 示踪粒子(与记忆、旋臂都无关的一层「星沙」,只为把运动画出来)。
   * 八成初始落在旋臂上,所以刚开始盘面还是那个四臂星系;差速把它们陆续甩开后,
   * 会慢慢铺成均匀的一层 —— 这变化是单向、几十秒尺度的,不像「呼吸式剪切」
   * 那样来回摆,也不会把旋臂搅糊:它们是点,不携带形状。 */
  _flow() {
    if (this.flowParts) return this.flowParts;
    let seed = 20261224;
    const rand = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    const out = [];
    for (let i = 0; i < FLOW_COUNT; i += 1) {
      const r = 0.06 + Math.pow(rand(), 0.85);
      if (r > 1.0) continue;
      let pr = r;
      let theta = rand() * Math.PI * 2;
      if (rand() < 0.8) {
        const w = this._wavePoint(r, rand);
        pr = Math.min(1.0, w.r);
        theta = w.theta;
      }
      out.push({
        r: pr,
        theta0: theta,
        z: (rand() - 0.5) * 0.09 * Math.max(0.25, 1 - pr),
        a: 0.14 + rand() * 0.26,
        tint: starTint(pr, rand()),
        // 角速度只和半径有关,建一次就够 —— 每帧再算 1400 次 Math 没必要。
        om: 0,
      });
    }
    for (const p of out) {
      p.om = FLOW_RATE * (FLOW_FLOOR + (1 - FLOW_FLOOR) * vortexShape(p.r));
    }
    this.flowParts = out;
    return out;
  }

  /** 按 色 × alpha 分桶,只做一次分组(粒子集合是固定的,每帧分组纯属浪费)。 */
  _flowGroups() {
    if (this.flowGroups) return this.flowGroups;
    const groups = new Map();
    for (const p of this._flow()) {
      // alpha 量化成 4 档:1400 条线段分 20 组画,批次少、观感上仍是一层层深浅
      const b = clamp(Math.floor(((p.a - 0.14) / 0.26) * 3.999), 0, 3);
      const key = p.tint * 4 + b;
      let grp = groups.get(key);
      if (!grp) {
        grp = { tint: p.tint, b, list: [] };
        groups.set(key, grp);
      }
      grp.list.push(p);
    }
    this.flowGroups = [...groups.values()];
    return this.flowGroups;
  }

  /** 画示踪流线。用「一条极短的线段」而不是一个点:点在静止背景上像噪点或闪烁,
   * 短线段才读得出**运动方向**;长度正比于角速度,于是内圈拖得长、外圈拖得短。
   *
   * 相位直接吃 this.shearT(**不经过 tanh**)—— 被 _shear() 包住的话,静态层
   * 一饱和,这层就跟着一起定格,又回到「画面不动」。shearT 本身是无界的有符号
   * 相位,只单向累加,所以示踪粒子永远朝一个方向走、绝不回摆。 */
  _drawFlow(g) {
    const groups = this._flowGroups();
    if (!groups.length) return;
    const ox = this._ox ?? 0;
    const oy = this._oy ?? 0;
    const phase = this.shearT;
    const rate = this.autoRotateSpeed;
    g.save();
    g.globalCompositeOperation = 'lighter';
    g.lineCap = 'round';
    for (const grp of groups) {
      g.strokeStyle = 'rgba(' + STAR_RGB[grp.tint] + ',' + (0.12 + 0.085 * grp.b).toFixed(3) + ')';
      g.lineWidth = 0.9 + 0.3 * grp.b;
      g.beginPath();
      for (const p of grp.list) {
        const om = p.om;
        const th = p.theta0 - om * phase;
        // 拖尾 = 角速度 × 一个固定时长,于是「内快外慢」直接画成「内长外短」
        const tail = om * rate * FLOW_TAIL_T;
        const a = this._project(p.r, th, p.z);
        const b = this._project(p.r, th + tail, p.z);
        g.moveTo(a.x + ox, a.y + oy);
        g.lineTo(b.x + ox, b.y + oy);
      }
      g.stroke();
    }
    g.restore();
  }

  /** 连线:跟着两端的环一起转,所以只能每帧画。只留最强的那批,否则盘面被网格糊住。 */
  _drawLinks(g) {
    g.save();
    g.globalCompositeOperation = 'lighter';
    const ox = this._ox ?? 0;
    const oy = this._oy ?? 0;
    for (const e of this.links) {
      if (e.w < 0.72) continue;
      const pa = this._project(e.a.r, this._nodeTheta(e.a), e.a.gz);
      const pb = this._project(e.b.r, this._nodeTheta(e.b), e.b.gz);
      pa.x += ox;
      pa.y += oy;
      pb.x += ox;
      pb.y += oy;
      g.strokeStyle = 'rgba(178,206,255,' + (0.035 + 0.05 * e.w).toFixed(3) + ')';
      g.lineWidth = 0.6;
      g.beginPath();
      g.moveTo(pa.x, pa.y);
      g.lineTo(pb.x, pb.y);
      g.stroke();
    }
    g.restore();
  }

  /** 记忆星:每帧按各自的环重画。三百来颗,几十微秒,不值得为它开缓存。 */
  _drawNodes(g) {
    g.save();
    g.globalCompositeOperation = 'lighter';
    const ox = this._ox ?? 0;
    const oy = this._oy ?? 0;
    for (const n of this.nodes) {
      const q = this._project(n.r, this._nodeTheta(n), n.gz);
      const p = { x: q.x + ox, y: q.y + oy };
      const conf = clamp(Number(n.confidence) || 0.5, 0.2, 1);
      const base = (n.bulge ? 9 : 6.4) * (0.7 + 0.7 * conf) * n.scale;
      const rgb = TYPE_COLOR[n.type] ?? [214, 232, 255];
      g.globalAlpha = Math.min(1, n.alpha * 0.66);
      g.drawImage(this.glow, p.x - base / 2, p.y - base / 2, base, base);
      g.globalAlpha = Math.min(1, n.alpha);
      g.fillStyle = 'rgb(' + rgb[0] + ',' + rgb[1] + ',' + rgb[2] + ')';
      g.beginPath();
      g.arc(p.x, p.y, Math.max(0.85, base * 0.1), 0, Math.PI * 2);
      g.fill();
    }
    g.restore();
  }

  _drawFocus(g, t) {
    const focus = this.hovered ?? this.selected;
    if (!focus) return;
    g.save();
    g.globalCompositeOperation = 'lighter';
    const pulse = 0.55 + 0.45 * Math.sin(t * 3.2);
    for (const e of this.links) {
      if (e.a !== focus && e.b !== focus) continue;
      const other = e.a === focus ? e.b : e.a;
      g.strokeStyle = 'rgba(210,236,255,' + (0.3 + 0.3 * pulse).toFixed(3) + ')';
      g.lineWidth = 1.1;
      g.beginPath();
      g.moveTo(focus.x, focus.y);
      g.lineTo(other.x, other.y);
      g.stroke();
    }
    const size = Math.max(26, 30 * focus.scale);
    g.globalAlpha = 0.85;
    g.drawImage(this.glow, focus.x - size / 2, focus.y - size / 2, size, size);
    g.globalAlpha = 0.9;
    g.strokeStyle = 'rgba(226,242,255,' + (0.5 + 0.4 * pulse).toFixed(3) + ')';
    g.lineWidth = 1.2;
    g.beginPath();
    g.arc(focus.x, focus.y, 7 + 3 * pulse, 0, Math.PI * 2);
    g.stroke();
    g.restore();
  }

  _drawDim(g) {
    const q = this.query.toLowerCase();
    g.save();
    g.fillStyle = 'rgba(3,5,11,0.6)';
    g.fillRect(0, 0, this.w, this.h);
    g.globalCompositeOperation = 'lighter';
    for (const n of this.nodes) {
      if (!String(n.content ?? '').toLowerCase().includes(q)) continue;
      const size = Math.max(20, 18 * n.scale * 1.2);
      g.globalAlpha = 0.95;
      g.drawImage(this.glow, n.x - size / 2, n.y - size / 2, size, size);
    }
    g.restore();
  }

  /* ───────────────────────── 交互 ───────────────────────── */

  _hit(x, y) {
    let best = null;
    let bestD = Infinity;
    for (const n of this.nodes) {
      const d = Math.hypot(n.x - x, n.y - y);
      const r = Math.max(8, Math.min(18, 9 * n.scale));
      if (d < r && d < bestD) {
        best = n;
        bestD = d;
      }
    }
    return best;
  }

  _handleDown(ev) {
    this.dragging = true;
    this._moved = 0;
    this._downX = ev.clientX;
    this._downY = ev.clientY;
    this._downYaw = this.yaw;
    this._downTilt = this.tilt;
    this._downAt = performance.now();
    this.yawVel = 0;
    this.tiltVel = 0;
    this.canvas.setPointerCapture?.(ev.pointerId);
  }

  _handleMove(ev) {
    const rect = this.canvas.getBoundingClientRect();
    const mx = ev.clientX - rect.left;
    const my = ev.clientY - rect.top;
    if (!this.dragging) {
      const hit = this._hit(mx, my);
      if (hit !== this.hovered) {
        this.hovered = hit;
      }
      this.canvas.style.cursor = hit ? 'pointer' : 'grab';
      this.opts.onHover?.(hit, mx, my);
      return;
    }
    this._moved += Math.abs(ev.clientX - this._downX) + Math.abs(ev.clientY - this._downY) > 0 ? 1 : 0;
    // 正号 = 「抓住盘面拖」:鼠标向右,盘顶部的星跟着往右走,眼睛看到的是内容跟着手。
    // 注意这和 3D 态(sea-view3d.js:647 里是减号)**符号相反但手感相同** —— 3D 的 yaw 是
    // 相机方位角(转相机),星云的 yaw 是直接加在盘的点上的,两者天然差一个负号。
    // 惯性的符号必须和这里一致(yawVel 同号),否则松手那一下画面会先折返。
    // 这里**不能**置 dirty:置了就是每帧重烘五万颗星(实测 130ms/帧 → 7fps)。
    // 相机改动全部由 _frame 里的 2×2 仿射吸收,一次重烘都不需要。
    this.yaw = this._downYaw + (ev.clientX - this._downX) * DRAG_SENS;
    this.tilt = clamp(this._downTilt - (ev.clientY - this._downY) * DRAG_SENS, TILT_MIN, TILT_MAX);
    this.canvas.style.cursor = 'grabbing';
  }

  _handleUp(ev) {
    if (!this.dragging) return;
    this.dragging = false;
    this.canvas.style.cursor = 'grab';
    // 松手带上一点惯性:星系就该慢慢转,不是一松就钉住
    this.yawVel = (ev.clientX - this._downX) * DRAG_SENS * 0.06;
    this.tiltVel = -(ev.clientY - this._downY) * DRAG_SENS * 0.06;
    this.opts.onCamera?.(this.cameraState());
  }

  _handleClick() {
    if (this._moved > CLICK_SLOP || performance.now() - this._downAt > CLICK_MS + 400) return;
    const hit = this.hovered;
    this.select(hit ? hit.id : null);
    this.opts.onSelect?.(hit ?? null);
  }
}
