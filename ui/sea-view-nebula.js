/**
 * 记忆识海 · 星云视图。气体、暗尘和星沙共享一组螺旋坐标，只生成一次盘面纹理。
 * 核球和记忆星在屏幕空间独立投影。只有记忆星参与拾取和联想展示。
 */
import { galaxyOrbit, galaxyTheta0, placeGalaxy, hashId, rngFrom } from './sea-core.js';
import { memoryColor } from './sea-view.js';
import { connect, growth } from './sea-growth.js';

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
/** 正交投影的基准缩放距离。 */
const DIST_DEFAULT = 3.2;
/** 倾角范围:0 是正对盘面(纯俯视),π/2 是侧看(一条线)。 */
const TILT_MIN = 0.35;
const TILT_MAX = 1.45;
// 留足旋臂和暗带的可见宽度；拖动与滚轮仍可自由取景。
const TILT_DEFAULT = 0.84;
const YAW_DEFAULT = -0.32;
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
export const NEBULA_BUILD = 'neb-growth-0.1.42';

const TAU = Math.PI * 2;
// 旋臂是稳定的密度图案。恒星和尘埃有各自的轨道，长期运行也不会把纹理缠紧。
const PATTERN_RATE = TAU / 150;
const FLOW_COUNT = 1250;
const FLOW_TAIL_T = 0.052;
export const NEBULA_SPEEDS = [0.5, 1, 2];

const DISK_EDGE = 1.15;
const smooth = (x) => x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x);
const bell = (x) => Math.exp(-x * x);

// 双主臂 + 两条较短的支臂。相位随半径对数增长，中心较紧，盘缘逐渐展开。
function winding(r) {
  return 2.85 * Math.log((r + 0.14) / 0.31) + 0.16 + 0.075 * Math.sin(14 * r);
}

function armAngle(r, arm) {
  return winding(r) + arm * Math.PI / 2 + 0.085 * Math.sin(r * 11 + arm * 2.3);
}

function normal(rand) {
  return (rand() + rand() + rand() + rand() - 2) * 1.73;
}

// 周期噪声纹理只在首次生成星系时使用。对气体坐标做扰动，避免规则的同心粒子带。
function noiseField(rand) {
  const table = Float32Array.from({ length: 65536 }, () => rand() * 2 - 1);
  return (x, y) => {
    const i = Math.floor(x);
    const j = Math.floor(y);
    const u = smooth(x - i);
    const v = smooth(y - j);
    const a = (j & 255) << 8;
    const b = ((j + 1) & 255) << 8;
    const l = i & 255;
    const h = (i + 1) & 255;
    return (1 - v) * (table[a + l] * (1 - u) + table[a + h] * u)
      + v * (table[b + l] * (1 - u) + table[b + h] * u);
  };
}

function gasMap(size, rand) {
  const surface = document.createElement('canvas');
  surface.width = surface.height = size;
  const ctx = surface.getContext('2d');
  const image = ctx.createImageData(size, size);
  const data = image.data;
  const noise = noiseField(rand);
  const unit = 2 * DISK_EDGE / size;
  for (let j = 0; j < size; j++) {
    const y = (j + 0.5) * unit - DISK_EDGE;
    for (let i = 0; i < size; i++) {
      const x = (i + 0.5) * unit - DISK_EDGE;
      const r = Math.sqrt(x * x + y * y);
      if (r > 1.1) continue;
      const theta = Math.atan2(y, x);
      const sw = winding(r);
      const u = r * Math.cos(theta - sw * 0.72);
      const v = r * Math.sin(theta - sw * 0.72);
      const clouds = noise(u * 6, v * 6);
      const wisps = noise(u * 19, v * 19) * 0.56 + noise(u * 45, v * 45) * 0.3
        + noise(u * 100, v * 100) * 0.19 + noise(u * 230, v * 230) * 0.12;
      const f = clouds * 0.58 + wisps;
      const phi = theta - sw + f * 0.23 + 0.09 * Math.sin(theta * 3 + 8 * r);
      const d = Math.sin(phi);
      const s = Math.cos(phi + 0.15 + clouds * 0.19);
      const width = 0.26 + 0.13 * smooth((0.4 - r) / 0.27) + 0.07 * clouds;
      const strength = 0.64 + 0.36 * Math.cos(13 * r + theta + f);
      const main = bell(d / width) + 0.45 * bell(d / (width * 2.45));
      const branch = bell(s / (width * 1.1)) * (0.32 + 0.52 * strength) * smooth((1 - r) / 0.32);
      const lane = bell((Math.sin(phi + 0.35) + 0.13 * wisps) / 0.135);
      const dust = 1 - 0.78 * lane * smooth((r - 0.05) / 0.18);
      const fade = smooth((1.07 - r + 0.07 * f) / 0.4);
      const body = (0.11 + main + branch) * fade * dust * (1.15 - r * 0.55)
        * (0.84 + 0.22 * strength) * Math.exp(f * 1.04) * smooth(r / 0.21);
      // 压缩高光，在明亮的星团内部保留细密的气体纹理。
      const light = body / (1 + 0.19 * body);
      const warm = bell(r / 0.305) * (0.88 + f * 0.31) * dust;
      const violet = smooth(noise(4 * x + 40, 4 * y) + 0.32);
      const knots = Math.max(0, f - 0.24) * light;
      const k = (j * size + i) * 4;
      data[k] = light * (28 + violet * 31) + knots * 37 + warm * 141;
      data[k + 1] = light * (63 - violet * 17) + knots * 39 + warm * 81;
      data[k + 2] = light * (122 + violet * 7) + knots * 34 + warm * 43;
      data[k + 3] = 255;
    }
  }
  ctx.putImageData(image, 0, 0);
  return surface;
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
    this.backdrop = document.createElement('canvas');
    this.halo = makeTintSprite(256, [255, 164, 77]);
    this.glow = makeGlowSprite(96);
    this.stellarGlows = [
      makeTintSprite(64, [106, 173, 255]), makeTintSprite(64, [255, 176, 88]),
      makeTintSprite(64, [71, 248, 240]), makeTintSprite(64, [153, 124, 255]),
    ];
    this.stars = makeStars(1500);
    this.sky = 0;
    this.core = 0;
    this.disk = 0;
    this.flow = 0;
    this.clusters = 0;

    this.nodes = [];
    this.links = [];
    this.query = '';
    this.selected = null;
    this.hovered = null;

    this.yaw = YAW_DEFAULT;
    this.tilt = TILT_DEFAULT;
    this.dist = DIST_DEFAULT;
    this.yawVel = 0;
    this.tiltVel = 0;
    this.autoRotate = true;
    this.spin = -1;
    this.speed = 1;
    this.orbit = 0;
    this.lightTime = 0;

    this.w = 0;
    this.h = 0;
    this.dpr = 1;
    this.dirty = true;
    this.raf = 0;
    this._prevT = null;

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
    this._onClick = (ev) => this._handleClick(ev);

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
    // 先长出贴近真实记忆的星团，随后点亮核球、旋臂和流动尘埃。
    const count = nodes.length;
    const sky = Math.round(growth(count, 35, 520) * 32) / 32;
    if (this.sky !== sky) this.lastProjection = null;
    this.sky = sky;
    this.core = growth(count, 55, 340);
    this.disk = growth(count, 110, 650);
    this.flow = growth(count, 175, 650);
    this.clusters = growth(count, 16, 135) * (1 - this.disk);
    const placed = nodes.map((n) => {
      const p = placeGalaxy(n.id);
      const rand = rngFrom(hashId('spiral:' + n.id));
      const r = p.kind === 'bulge' ? p.r : 0.15 + 0.84 * Math.sqrt(rand());
      const arm = Math.floor(rand() * 4);
      const theta = p.kind === 'bulge' ? p.theta : armAngle(r, arm) + normal(rand) * 0.29;
      const heat = clamp(Number(n.confidence ?? 0.5) * 0.75 + Math.log1p(n.touchCount || 0) * 0.09, 0, 1);
      return {
        ...n,
        r, theta, arm, heat,
        phase: rand() * TAU,
        color: memoryColor(n.type),
        gz: p.kind === 'bulge' ? normal(rand) * 0.075 : p.z + normal(rand) * 0.018,
        bulge: p.kind === 'bulge',
        x: 0,
        y: 0,
        scale: 1,
        alpha: 1,
      };
    });
    connect(this, placed, links);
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

  // 改变角速度只影响下一帧的增量，不重置相位。
  setSpeed(speed) {
    this.speed = NEBULA_SPEEDS.includes(speed) ? speed : 1;
  }

  setSpin(dir) {
    this.spin = Number(dir) < 0 ? -1 : 1;
  }

  /** 当前方向：-1 逆时针，+1 顺时针。 */
  getSpin() {
    return this.spin;
  }

  resetCamera() {
    this.yawVel = 0;
    this.tiltVel = 0;
    this.dist = DIST_DEFAULT;
    this.setCamera(YAW_DEFAULT, TILT_DEFAULT);
  }

  cameraState() {
    return { yaw: this.yaw, tilt: this.tilt, dist: this.dist };
  }

  /* ───────────────────────── 生命周期 ───────────────────────── */

  start() {
    if (this.raf) return;
    this._prevT = null;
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
    const w = Math.max(320, Math.round(rect.width));
    const h = Math.max(240, Math.round(rect.height));
    // 高分屏限制合成像素数，保留原有 CSS 坐标以便拾取。
    const dpr = Math.min(2, window.devicePixelRatio || 1, Math.sqrt(4200000 / (w * h)));
    if (Math.abs(w - this.w) < 2 && Math.abs(h - this.h) < 2 && dpr === this.dpr) return;
    this.w = w;
    this.h = h;
    this.dpr = dpr;
    this.canvas.width = Math.round(w * dpr);
    this.canvas.height = Math.round(h * dpr);
    this.backdrop.width = this.canvas.width;
    this.backdrop.height = this.canvas.height;
    this.lastProjection = null;
  }

  /* ───────────────────────── 投影 ───────────────────────── */

  /** 盘半径 1 → 屏幕像素。留边距,转到任何倾角都不出画。 */
  _scale() {
    return Math.min(this.w * 0.465, this.h * 0.595);
  }

  /** 正交投影，星盘按倾角压缩，盘外星点沿法线保留真实的高度偏移。 */
  _project(r, theta, z) {
    const u = Math.cos(theta) * r;
    const v = Math.sin(theta) * r;
    const ct = Math.cos(this.tilt);
    const cyaw = Math.cos(this.yaw);
    const syaw = Math.sin(this.yaw);
    const bx = u;
    const by = v * ct - z * Math.sin(this.tilt);
    const px = bx * cyaw - by * syaw;
    const py = bx * syaw + by * cyaw;
    const sc = this._scale() * (DIST_DEFAULT / this.dist);
    return {
      x: this.w / 2 + px * sc,
      y: this.h / 2 + py * sc,
      t: clamp(0.5 + 0.55 * (v * Math.sin(this.tilt) + z * ct), 0, 1),
      k: 1,
    };
  }

  /* ───────────────────────── 静态层 ───────────────────────── */

  _wavePoint(r, rand) {
    const theta0 = galaxyTheta0(r, rand);
    const p = galaxyOrbit(r, theta0, rand() < 0.5 ? 1 : 0);
    // 轨道半径不等于极半径(椭圆偏心的必然结果),钳一下免得外圈飞出画
    return { r: Math.min(1.14, Math.hypot(p.x, p.y)), theta: Math.atan2(p.y, p.x) };
  }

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

  _buildStatic() {
    // 方形离屏纹理可完整容纳外臂，窗口缩放、相机变化及时间轴回放都复用同一张。
    const side = 1600;
    const center = side / 2;
    const sc = center / DISK_EDGE;
    const rand = rngFrom(27041);
    this.staticLayer.width = this.staticLayer.height = side;
    const g = this.staticLayer.getContext('2d');
    g.drawImage(gasMap(864, rand), 0, 0, side, side);
    g.globalCompositeOperation = 'lighter';
    const colors = STAR_RGB.map(rgb => 'rgb(' + rgb + ')');
    const star = (x, y, tint, alpha, sz) => {
      g.globalAlpha = Math.min(1, alpha);
      g.fillStyle = colors[tint];
      g.fillRect(x, y, sz, sz);
    };
    // 较松散的老恒星盘穿插在蓝色旋臂之间，边缘逐渐消失。
    for (let i = 0; i < 66000; i++) {
      let r = 0.014 + Math.pow(rand(), 0.82);
      const onArm = rand() < 0.74;
      let theta;
      if (onArm) {
        const arm = (rand() < 0.5 ? 0 : 2) + (rand() < 0.3 ? 1 : 0);
        theta = armAngle(r, arm) + normal(rand) * (0.1 + 0.16 * rand());
      } else {
        const p = this._wavePoint(r, rand);
        r = p.r;
        theta = p.theta;
      }
      const x = center + Math.cos(theta) * r * sc;
      const y = center + Math.sin(theta) * r * sc;
      const light = Math.pow(rand(), 4);
      const a = (0.15 + light * 0.67) * smooth((1.04 - r) / 0.32) * (onArm ? 1 : 0.56);
      star(x, y, starTint(r, rand()), a, 0.62 + light * 1.35);
    }

    // 小片恒星形成区：散布在主臂边缘的星团带有青蓝或玫红色的电离气体。
    const nebulae = [[86, 170, 255], [251, 80, 151], [80, 235, 245], [167, 103, 255]]
      .map(c => makeTintSprite(96, c));
    for (let i = 0; i < 320; i++) {
      const r = 0.22 + rand() * 0.71;
      const theta = armAngle(r, i % 4) + normal(rand) * 0.13;
      const x = center + Math.cos(theta) * r * sc;
      const y = center + Math.sin(theta) * r * sc;
      const size = 9 + rand() ** 2 * 53;
      const tint = rand() < 0.65 ? 0 : 1 + Math.floor(rand() * 3);
      g.globalAlpha = (0.08 + 0.38 * rand()) * smooth((1 - r) / 0.21);
      g.drawImage(nebulae[tint], x - size, y - size, size * 2, size * 2);
      for (let j = 0; j < 27; j++) {
        const spread = size * 0.27;
        star(x + normal(rand) * spread, y + normal(rand) * spread, tint === 1 ? 4 : 2,
          (0.2 + 0.62 * rand()) * smooth((1 - r) / 0.26), 0.5 + rand() * 1.4);
      }
    }
    g.globalAlpha = 1;
    g.globalCompositeOperation = 'source-over';
    this.dirty = false;
  }

  _drawCore(g) {
    // 核球厚度独立于星盘，接近侧视时仍能看出中央隆起。
    const sc = this._scale() * DIST_DEFAULT / this.dist;
    g.save();
    g.translate(this.w / 2, this.h / 2);
    g.rotate(this.yaw);
    g.scale(1, Math.hypot(Math.cos(this.tilt), 0.65 * Math.sin(this.tilt)));
    g.globalCompositeOperation = 'lighter';
    const pulse = Math.sin(this.lightTime * TAU / 8.5);
    const radii = [0.38, 0.18, 0.082, 0.033];
    for (const r of radii) {
      const size = r * sc * (0.38 + 0.62 * this.core) * (1 + 0.045 * pulse);
      g.globalAlpha = this.core * (r > 0.3 ? 0.32 : 0.66) * (1 + 0.08 * pulse);
      g.drawImage(r < 0.04 ? this.glow : this.halo, -size, -size, size * 2, size * 2);
    }
    g.restore();
  }

  _paintBackdrop(g) {
    const { w, h, dpr } = this;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    const bg = g.createRadialGradient(w / 2, h * 0.5, 0, w / 2, h * 0.5, Math.max(w, h) * 0.72);
    bg.addColorStop(0, '#0c1533');
    bg.addColorStop(0.58, '#05091a');
    bg.addColorStop(1, '#01030a');
    g.fillStyle = bg;
    g.fillRect(0, 0, w, h);
    this._drawBackdrop(g);
  }

  _drawBackdrop(g) {
    const w = this.w;
    const h = this.h;
    const sc = this._scale();
    const spin = this.yaw * 0.21;
    g.save();
    g.globalCompositeOperation = 'lighter';
    g.fillStyle = '#cfe0ff';
    for (let i = 0; i < Math.floor(this.stars.length * this.sky); i++) {
      const s = this.stars[i];
      const px = w / 2 + (s.x * Math.cos(spin) - s.z * Math.sin(spin)) * sc;
      const py = h / 2 + (s.y * 0.79 + s.z * 0.25 * Math.sin(spin)) * sc;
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
    for (const n of this.nodes) {
      const p = this._project(n.r, this._nodeTheta(n), n.gz);
      n.x = p.x;
      n.y = p.y;
      n.scale = 0.8 + 0.5 * p.t;
      n.alpha = 0.45 + 0.55 * p.t;
    }
    // 星点会自行移出静止的鼠标，及时收起旧提示，保留点击选中的记忆。
    if (this.hovered && Math.hypot(this.hovered.x - this.hoverX, this.hovered.y - this.hoverY) > 14) {
      this._onLeave();
      if (!this.dragging) this.canvas.style.cursor = 'grab';
    }
  }

  /* ───────────────────────── 每帧 ───────────────────────── */

  _advance(dt) {
    if (this.dragging || !this.autoRotate || dt <= 0 || dt > 0.3) return;
    this.orbit += this.spin * PATTERN_RATE * this.speed * dt;
    this.lightTime += dt;
  }

  _frame() {
    const now = performance.now();
    this.resize();
    // 页面恢复时丢弃后台时长，避免视图重新打开后突然快进。
    const dt = this._prevT == null ? 0 : (now - this._prevT) / 1000;
    this._prevT = now;
    this._advance(dt);

    if (!this.dragging) {
      if (Math.abs(this.yawVel) > INERTIA_MIN || Math.abs(this.tiltVel) > INERTIA_MIN) {
        this.yaw += this.yawVel;
        this.tilt = clamp(this.tilt + this.tiltVel, TILT_MIN, TILT_MAX);
        this.yawVel *= INERTIA;
        this.tiltVel *= INERTIA;
      } else if (this.yawVel || this.tiltVel) {
        this.yawVel = 0;
        this.tiltVel = 0;
      }
    }
    // 小数据无需生成整张星盘。达到可见阈值后只烘焙一次，回放复用纹理。
    if (this.dirty && this.disk > 0.004) this._buildStatic();

    const g = this.ctx;
    const w = this.w;
    const h = this.h;
    const t = this.lightTime;
    g.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);

    // 远景只跟随观察方向，不参与旋转。旋臂和核球在远景上独立绘制。
    if (this.lastProjection !== this.yaw) {
      this._paintBackdrop(this.backdrop.getContext('2d'));
      this.lastProjection = this.yaw;
    }
    g.drawImage(this.backdrop, 0, 0, w, h);
    if (this.disk > 0.004) this._drawDisk(g);
    if (this.core) this._drawCore(g);
    if (this.flow) this._drawFlow(g);
    this._syncNodes();
    this._drawNodes(g, now);

    // 星沙是烘焙的静态图,闪不起来;于是每帧补几十颗会呼吸的亮星 ——
    // 整片星空「活着」的感觉几乎全来自这几十颗,成本却只有几十次 drawImage。
    g.save();
    g.globalCompositeOperation = 'lighter';
    const lights = this.flow ? this._twinkles() : [];
    for (let i = 0; i < Math.floor(lights.length * this.flow); i++) {
      const s = lights[i];
      const p = this._project(s.r, s.theta + this.orbit * (0.82 + 2.4 * (1 - s.r) ** 2), s.z);
      const a = 0.09 + 0.67 * (0.5 + 0.5 * Math.sin(t * s.sp + s.ph)) ** 3;
      const size = Math.max(2, s.size * (0.7 + 0.5 * p.t));
      g.globalAlpha = a * (0.45 + 0.7 * p.t);
      g.drawImage(this.glow, p.x - size * 2, p.y - size * 2, size * 4, size * 4);
    }
    g.restore();

    if (this.query) this._drawDim(g);
    if (this.selected || this.hovered) this._drawFocus(g, t);
  }

  _nodeTheta(n) {
    // 核球里的星绕行更快。臂上的记忆只在臂宽范围内漂移，始终跟随原来的星群。
    if (n.bulge) return n.theta + this.orbit * (1.25 + 1.7 * (1 - n.r / 0.24));
    const drift = this.orbit * (0.7 + 2.2 * (1 - n.r));
    return n.theta + this.orbit + 0.085 * (Math.sin(n.phase + drift) - Math.sin(n.phase));
  }

  _drawDisk(g) {
    const R = this._scale() * DISK_EDGE * DIST_DEFAULT / this.dist;
    g.save();
    g.translate(this.w / 2, this.h / 2);
    g.rotate(this.yaw);
    g.scale(1, Math.cos(this.tilt));
    // 在盘面内旋转，投影后的椭圆长轴和相机保持稳定。
    g.rotate(this.orbit);
    g.globalCompositeOperation = 'lighter';
    g.globalAlpha = this.disk;
    g.drawImage(this.staticLayer, -R, -R, R * 2, R * 2);
    g.restore();
  }

  _flow() {
    if (this.flowParts) return this.flowParts;
    const rand = rngFrom(20261224);
    this.flowParts = Array.from({ length: FLOW_COUNT }, (_, i) => ({
      arm: (i % 2) * 2 + (rand() < 0.28 ? 1 : 0),
      start: rand(),
      drift: 0.26 + 0.45 * rand(),
      spread: normal(rand) * 0.145,
      height: normal(rand) * 0.015,
      size: 0.62 + rand() ** 3 * 1.16,
      tint: Math.floor(rand() * 3),
    }));
    return this.flowParts;
  }

  _dustPoint(p, angle) {
    // 由半径反求旋臂上的角度。相同的径向位移在内圈扫过更大的角度。
    // 逆时针向内，顺时针向外；两端渐隐，粒子回绕时不会跨越整个星盘。
    const progress = p.start + angle * p.drift;
    const u = progress - Math.floor(progress);
    const r = 0.065 + 0.92 * u;
    const theta = armAngle(r, p.arm) + angle + p.spread;
    const point = this._project(r, theta, p.height);
    point.opacity = smooth(u / 0.12) * smooth((1 - u) / 0.2);
    point.radius = r;
    return point;
  }

  _drawFlow(g) {
    const particles = this._flow();
    const sc = this._scale() * DIST_DEFAULT / this.dist;
    const trail = this.spin * PATTERN_RATE * this.speed * FLOW_TAIL_T;
    g.save();
    g.globalCompositeOperation = 'lighter';
    g.lineCap = 'round';
    const colors = ['#a4dbff', '#ccc5ff', '#fff3e5'];
    for (let i = 0; i < Math.floor(particles.length * this.flow); i++) {
      const star = particles[i];
      const a = this._dustPoint(star, this.orbit);
      if (a.opacity < 0.01) continue;
      if (i % 12 === 0) {
        // 随流线移动的气团，纹理上的尘埃带保留在原处。
        const size = sc * (0.048 + 0.038 * star.size);
        const sprite = this.stellarGlows[a.radius < 0.25 ? 1 : star.tint === 1 ? 3 : 0];
        g.globalAlpha = a.opacity * 0.15;
        g.drawImage(sprite, a.x - size / 2, a.y - size / 2, size, size);
      }
      const b = this._dustPoint(star, this.orbit - trail);
      if (Math.abs(a.radius - b.radius) > 0.5) continue;
      g.globalAlpha = a.opacity * (0.18 + 0.25 * star.size);
      g.strokeStyle = a.radius < 0.23 ? '#ffe4ad' : colors[star.tint];
      g.lineWidth = star.size;
      g.beginPath();
      g.moveTo(a.x, a.y);
      g.lineTo(b.x, b.y);
      g.stroke();
    }
    g.restore();
  }

  /** 记忆星按置信度、活跃状态和高度分层，新增节点短暂亮起。 */
  _drawNodes(g, now) {
    g.save();
    g.globalCompositeOperation = 'lighter';
    const densityScale = clamp(Math.sqrt(650 / Math.max(1, this.nodes.length)), 0.63, 1.14);
    const sc = this._scale() * DIST_DEFAULT / this.dist;
    for (const n of this.nodes) {
      const muted = n.muted;
      const born = muted || n.birth < 0 ? 0 : clamp(1 - (now - n.birth) / 1200, 0, 1);
      if (this.clusters && !muted) {
        const r = sc * (0.044 + 0.04 * n.heat);
        g.globalAlpha = this.clusters * n.alpha * 0.27;
        g.drawImage(this.stellarGlows[n.bulge ? 1 : 0], n.x - r, n.y - r, 2 * r, 2 * r);
        // 沿同一轨道投影星团内的细小星尘，不能拾取。
        const theta = this._nodeTheta(n);
        g.fillStyle = '#acd8ff';
        for (let i = 0; i < 6; i++) {
          const angle = i * 2.4 + n.phase;
          const dr = (i + 1) * 0.006;
          const p = this._project(Math.max(0, n.r + dr * Math.cos(angle)),
            theta + dr * Math.sin(angle) / Math.max(0.1, n.r), n.gz);
          g.globalAlpha = this.clusters * n.alpha * (0.79 - i * 0.1);
          g.fillRect(p.x, p.y, 1, 1);
        }
      }
      const strength = (0.55 + n.heat * 0.83) * densityScale * n.scale;
      const base = (11 + 9 * n.heat + 20 * born) * strength;
      const tint = born > 0 ? 2 : n.bulge || n.heat > 0.79 ? 1 : n.phase > 4.8 ? 3 : 0;
      const glow = this.stellarGlows[tint];
      g.globalAlpha = n.alpha * (muted ? 0.21 : 0.64);
      g.drawImage(glow, n.x - base / 2, n.y - base / 2, base, base);
      g.globalAlpha = muted ? 0.38 : 0.9;
      g.fillStyle = n.color;
      g.beginPath();
      g.arc(n.x, n.y, Math.max(0.72, 1.24 * strength), 0, TAU);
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
    // 只显现当前焦点的强联想。弧线上的光点指示关联路径。
    const related = focus.related ??= this.links.filter(e => e.a === focus || e.b === focus)
      .sort((a, b) => b.w - a.w).slice(0, 8);
    for (const e of related) {
      const other = e.a === focus ? e.b : e.a;
      const x = other.x - focus.x;
      const y = other.y - focus.y;
      const mx = focus.x + x * 0.5 - y * 0.13;
      const my = focus.y + y * 0.5 + x * 0.13;
      g.strokeStyle = 'rgba(141,211,255,' + (0.2 + 0.3 * e.w) + ')';
      g.lineWidth = 1;
      g.beginPath();
      g.moveTo(focus.x, focus.y);
      g.quadraticCurveTo(mx, my, other.x, other.y);
      g.stroke();
      const u = (t * 0.45 + other.phase) % 1;
      const bend = 0.26 * u * (1 - u);
      g.drawImage(this.glow, focus.x + x * u - y * bend - 5, focus.y + y * u + x * bend - 5, 10, 10);
      g.drawImage(this.glow, other.x - 9, other.y - 9, 18, 18);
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
      this.hoverX = mx;
      this.hoverY = my;
      this.hovered = hit;
      this.canvas.style.cursor = hit ? 'pointer' : 'grab';
      this.opts.onHover?.(hit, mx, my);
      return;
    }
    this._moved = Math.max(this._moved, Math.hypot(ev.clientX - this._downX, ev.clientY - this._downY));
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

  _handleClick(ev) {
    if (this._moved > CLICK_SLOP || performance.now() - this._downAt > CLICK_MS + 400) return;
    const rect = this.canvas.getBoundingClientRect();
    const hit = this._hit(ev.clientX - rect.left, ev.clientY - rect.top);
    this.select(hit ? hit.id : null);
    this.opts.onSelect?.(hit ?? null);
  }
}
