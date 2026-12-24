/**
 * 记忆识海 · 人脑模拟。装饰表面与可交互的记忆、联想分开。
 * 切换视图时从原始 2D 坐标插值到脑表面。静止时只更新局部光效。
 */
import {
  BRAIN_ASPECT, BRAIN_DEPTH, FISSURE, halfWidth, hashId, rngFrom, valueNoise,
  brainRadius, clampPitch, nodeMetrics, orbitPoint, perspective, placeNode, placeNode3D, wrapYaw,
} from './sea-core.js';
import { TYPE_COLOR } from './sea-view.js';

/** 拖动灵敏度(弧度/像素):拖满一屏宽约转 360°。 */
const DRAG_SENS = 0.005;
/** 惯性衰减(每帧)。0.92 → 松手后约 1 秒停住。 */
const INERTIA = 0.92;
/** 惯性停止阈值(弧度/帧)。 */
const INERTIA_MIN = 0.0008;
/** 滚轮缩放倍率(每格)。 */
const ZOOM_STEP = 1.12;
/** 相机距离范围。1.2 太近会穿模,8.0 太远成一个小点。 */
const DIST_MIN = 1.2;
const DIST_MAX = 8.0;
/** 默认距离:5.0 是「温和」透视,近点比远点大约 1.5 倍。 */
const DIST_DEFAULT = 5.0;
/** 拖动超过此距离就不再触发点击。 */
const CLICK_SLOP = 5;

/** 生成辉光贴图(与 2D 同款,保证切换时点的大小不变)。 */
function makeGlowSprite(size, color = "130,175,232") {
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const g = c.getContext('2d');
  const r = size / 2;
  const grad = g.createRadialGradient(r, r, 0, r, r, r);
  grad.addColorStop(0, 'rgba(244,250,255,1)');
  grad.addColorStop(0.12, 'rgba(' + color + ',0.85)');
  grad.addColorStop(0.28, 'rgba(' + color + ',0.34)');
  grad.addColorStop(0.58, 'rgba(' + color + ',0.09)');
  grad.addColorStop(1, 'rgba(110,160,225,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, size, size);
  return c;
}

/**
 * 远星层:每颗星带一个球壳上的 (x, y, z),
 * 这样转动相机时它们会反向滑动,纵深立刻出来(纯 2D 噪点会暴露「背景是贴图」)。
 */
function makeStars(count) {
  const out = [];
  let seed = 20261126;
  const rnd = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  for (let i = 0; i < count; i += 1) {
    const a = rnd() * Math.PI * 2;
    const r = 2.2 + rnd() * 1.6;
    out.push({
      x: Math.cos(a) * r,
      y: (rnd() * 2 - 1) * 1.5,
      z: Math.sin(a) * r,
      r: 0.3 + rnd() * 0.9,
      a: 0.12 + rnd() * 0.5,
    });
  }
  return out;
}

const PI = Math.PI;
const unit = x => Math.max(0, Math.min(1, x));
const bell = x => Math.exp(-x * x);

// 从额极到枕极的横截面。每个截面分别指定上缘、下缘和半宽，给颞叶及小脑留出空间。
const SECTIONS = [
  [0.314, 0.314, 0], [0.146, 0.456, 0.56], [0.082, 0.484, 0.73],
  [0.047, 0.475, 0.82], [0.028, 0.586, 0.89], [0.019, 0.615, 0.94],
  [0.021, 0.602, 0.98], [0.033, 0.569, 1], [0.063, 0.531, 0.98],
  [0.107, 0.509, 0.90], [0.173, 0.497, 0.77], [0.252, 0.480, 0.55],
  [0.387, 0.387, 0],
];

function section(t) {
  const x = unit(t) * (SECTIONS.length - 1);
  const i = Math.min(Math.floor(x), SECTIONS.length - 2);
  const f = x - i;
  const a = SECTIONS[Math.max(i - 1, 0)], b = SECTIONS[i];
  const c = SECTIONS[i + 1], d = SECTIONS[Math.min(i + 2, SECTIONS.length - 1)];
  function at(k) {
    const m = (c[k] - a[k]) / 2, n = (d[k] - b[k]) / 2;
    return b[k] + f * (m + f * ((3 - 2 * f) * (c[k] - b[k]) + (f - 2) * m + (f - 1) * n));
  }
  // 两端用圆顶收口，避免线性插值造成尖角。
  if (i === 0 || i === SECTIONS.length - 2) {
    const first = i === 0;
    const tip = first ? a : d;
    const edge = first ? c : b;
    const k = first ? f : 1 - f;
    const r = Math.sqrt(k) * (1.18 - 0.18 * k);
    const middle = tip[0] + ((edge[0] + edge[1]) / 2 - tip[0]) * k;
    const h = (edge[1] - edge[0]) * r / 2;
    return [middle - h, middle + h, r * edge[2]];
  }
  return [at(0), at(1), at(2)];
}

// a 从半球内侧上缘经过外侧走向底面。主沟控制分区，扭曲的等值线生成细小沟回。
// 存储归一化深度 z，切换厚度只需调整投影比例。
function cortexPoint(t, a, side, split) {
  const [top, bottom, width] = section(t);
  const u = 0.042 + 0.916 * t;
  const y = (top + bottom) / 2;
  const s = Math.sin(a), c = Math.cos(a);
  // 额极、枕极处改用局部平面坐标，防止沟回放射状地汇集成单点。
  const polar = unit((0.66 - width) / 0.43);
  const x = t * 9.6 + (t < 0.5 ? 1 : -1) * s * width * polar * 1.8;
  const v = 4.4 + (a * 2.8 - 4.4) * (1 - polar) - c * width * 3.7 * polar;
  const p = x + 1.44 * valueNoise(x * 0.9, v * 0.8) + 0.27 * Math.sin(3.4 * v + side);
  const q = v + 1.72 * valueNoise(v * 0.76, x * 0.85 + 11) + 0.29 * Math.cos(2.7 * x);
  const ridges = 0.77 * valueNoise(p, q + side * 0.21) + 0.23 * valueNoise(p * 1.9, q * 2.1);
  const sulcus = Math.abs(ridges - 0.5) * 5.6;
  const central = Math.abs(t - 0.594 + 0.082 * a + 0.017 * Math.sin(8 * a)) / 0.038 + Math.max(0, a - 1.57) * 5;
  const lateral = Math.abs(a - 2.31 + t * 1.12 + 0.052 * Math.sin(19 * t)) / 0.15 +
    20 * Math.max(0, 0.245 - t, t - 0.775);
  const ridge = Math.min(sulcus + 0.16, central, lateral);
  const relief = 1 - bell(ridge / 0.53);
  const inset = (1 - relief) * 0.092 + 0.068 * bell(lateral / 0.62);
  const seam = split ? 0.22 * bell(s / 0.32) : 0;
  const gap = split ? 0.048 + 0.014 * Math.sin(t * 28) : 0;
  return {
    u: u + (0.5 - t) * (0.38 * inset * width + seam * width * 0.18),
    v: y - (bottom - top) * 0.5 * c * (1 - inset - seam),
    z: side * (gap + (1 - gap) * width * s ** 0.83) * (1 - inset),
    light: relief, ridge,
  };
}

function hindPoint(t, a, side) {
  const b = (t - 0.5) * PI;
  const r = Math.cos(b);
  const leaf = Math.cos(t * 95 + 3 * Math.sin(3 * a));
  return {
    u: 0.744 + 0.146 * r * Math.cos(a) - 0.028 * Math.sin(b),
    v: 0.592 + 0.103 * Math.sin(b) - 0.036 * r * Math.cos(a),
    z: side * r * Math.sin(a) * (0.63 + 0.024 * leaf),
    light: 0.55 + 0.37 * leaf,
  };
}

// 真实记忆以原有的确定性位置取样。2D 坐标保留给过渡动画，3D 坐标随脑表面起伏。
function memoryPosition(node, rimRatio, split) {
  const { u, v, z } = placeNode3D(node.id, rimRatio, { depth: 1, fissure: 0 });
  const side = z < 0 ? -1 : 1;
  const rim = ((hashId(node.id) >>> 11) % 1000) / 1000 < rimRatio;
  const depth = unit(Math.abs(z) * 2 / halfWidth(u, v));
  const rand = rngFrom(hashId('cortex:' + node.id));
  const t = 0.014 + 0.97 * (0.75 * (u - 0.045) / 0.9 + rand() * 0.25);
  const [top, bottom] = section(t);
  const f = unit((v - top) / (bottom - top));
  const hind = u > 0.615 && v > bottom && v > 0.54;
  const p = hind ? hindPoint(0.1 + rand() * 0.8, rand() * PI, side)
    : cortexPoint(t, rim && rand() < 0.55 ? PI * rand()
      : 0.69 * Math.acos(1 - 2 * f) + 0.31 * PI * rand(), side, split);
  if (!rim) p.z *= (split ? 0.16 : 0) + 0.83 * depth;
  return p;
}


// 对脑沟两侧做等值线插值。只在首次显示或切换纵裂时计算，不按帧重建。
function foldLines(side, split, lines) {
  const N = 132;
  const row = j => Array.from({ length: N + 1 }, (_, i) =>
    cortexPoint((1 - Math.cos(PI * i / N)) / 2, j / N * PI, side, split));
  let prev = row(0);
  for (let j = 1; j <= N; j++) {
    const next = row(j);
    for (let i = 1; i <= N; i++) {
      const quad = [prev[i - 1], prev[i], next[i], next[i - 1]];
      for (let k = 0; k < 4; k++) {
        const a = quad[k], b = quad[(k + 1) % 4];
        const level = 0.41;
        if ((a.ridge < level) === (b.ridge < level)) continue;
        const f = (level - a.ridge) / (b.ridge - a.ridge);
        lines.push({ u: a.u + (b.u - a.u) * f, v: a.v + (b.v - a.v) * f, z: a.z + (b.z - a.z) * f });
      }
    }
    prev = next;
  }
}

function stemPoint(t, a) {
  const r = (0.047 + 0.022 * bell((t - 0.42) / 0.18)) * (1 - 0.48 * t);
  return { u: 0.536 + 0.071 * t + r * Math.cos(a), v: 0.49 + 0.255 * t,
    z: r * 3 * Math.sin(a), light: 0.78 };
}

function brainSurface(split) {
  const rand = rngFrom(20261224);
  const points = [], lines = [];
  for (const side of [-1, 1]) {
    foldLines(side, split, lines);
    // 分离的半球沿内缘保留少量轮廓。
    if (split) {
      for (let i = 0; i < 160; i++) {
        lines.push(cortexPoint(i / 160, 0, side, split), cortexPoint((i + 1) / 160, 0, side, split));
      }
    }
    for (let j = 1; j < 19; j++) {
      for (let i = 0; i < 48; i++) {
        lines.push(hindPoint(j / 19, i / 48 * PI, side), hindPoint(j / 19, (i + 1) / 48 * PI, side));
      }
    }
  }
  for (let i = 0; i < 25000; i++) {
    const side = rand() > 0.5 ? 1 : -1;
    let p;
    if (i % 19 === 0) {
      // 脑干从小脑前侧向下收细。
      p = stemPoint(rand(), rand() * PI * 2);
    } else if (i % 9 === 0) {
      p = hindPoint(0.5 + Math.asin(2 * rand() - 1) / PI, rand() * PI, side);
    } else {
      p = cortexPoint(rand(), rand() * PI, side, split);
    }
    p.light *= 0.56 + 0.44 * rand();
    points.push(p);
  }
  for (let j = 0; j < 12; j++) {
    const a = j * PI / 6;
    for (let i = 0; i < 18; i++) lines.push(stemPoint(i / 18, a), stemPoint((i + 1) / 18, a));
  }
  return { points, lines };
}

export class SeaViewBrain {
  /**
   * @param {HTMLCanvasElement} canvas
   * @param {{ onHover?: Function, onSelect?: Function, onCamera?: Function }} [opts]
   */
  constructor(canvas, opts = {}) {
    this.canvas = canvas;
    this.opts = opts;
    this.ctx = canvas.getContext('2d');
    this.stars = makeStars(420);
    this.glow = makeGlowSprite(96);
    this.blue = makeGlowSprite(96, '31,154,255');
    this.violet = makeGlowSprite(96, '154,99,255');
    this.gold = makeGlowSprite(96, '255,162,54');
    this.nodes = [];
    this.links = [];
    this.linkSets = [];
    this.visibleLinks = [];
    this.metrics = nodeMetrics(0);
    this.hovered = null;
    this.selected = null;
    this.query = '';
    this.w = 0;
    this.h = 0;
    this.dpr = 1;

    // 相机
    this.yaw = -0.471;      // 默认 3/4 侧视(-27°):既看得出脑形,又看得出厚度
    this.pitch = 0.209;     // 12°
    this.dist = DIST_DEFAULT;
    this.yawVel = 0;
    this.pitchVel = 0;
    this.autoRotate = false;
    this.autoRotateSpeed = 0.105; // ≈6°/s

    // 几何与外观
    this.depth = BRAIN_DEPTH;
    this.fissure = FISSURE;
    this.surface = null;
    this.fitSc = 0;          // 当前取景缩放(随视角自适应,带缓动)
    this.fitReady = false;
    this.morph = 1;         // 0 = 完全 2D 投影,1 = 完全 3D

    // 交互状态
    this.dragging = false;
    this.dragMoved = 0;
    this.pointer = { x: -1, y: -1 };
    this.last = { x: 0, y: 0 };

    this.staticLayer = document.createElement('canvas');
    this.bloomLayer = document.createElement('canvas');
    this.t0 = performance.now();
    this.raf = 0;
    this.dirty = true;
    this.frameTimes = [];
    this.lodLevel = 0;      // 0 全量，1、2 逐步降低装饰粒子和背景连线密度

    this._onDown = (e) => this._handleDown(e);
    this._onMove = (e) => this._handleMove(e);
    this._onUp = (e) => this._handleUp(e);
    this._onLeave = () => { this.pointer = { x: -1, y: -1 }; this._setHovered(null); };
    this._onWheel = (e) => this._handleWheel(e);
    this._onDbl = () => this.resetCamera();
    this._onClick = e => this._handleClick(e);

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
    const metrics = nodeMetrics(nodes.length);
    this.metrics = metrics;
    const placed = nodes.map((n) => {
      const p3 = memoryPosition(n, metrics.rimRatio, this.fissure);
      const p2 = placeNode(n.id, metrics.rimRatio);
      return {
        ...n,
        u: p2.u, v: p2.v,
        position: p3,
        heat: unit(Number(n.confidence ?? 0.55)),
        color: 'rgb(' + (TYPE_COLOR[n.type] ?? [214, 232, 255]).join(',') + ')',
        z2: p2.z,
        x: 0,
        y: 0,
        scale: 1,
      };
    });
    const byId = new Map(placed.map((n) => [n.id, n]));
    const edges = [];
    for (const e of links) {
      const a = byId.get(e.source);
      const b = byId.get(e.target);
      if (a && b) edges.push({ a, b, w: Math.max(0.15, Math.min(1, e.weight ?? 0.5)) });
    }
    this.nodes = placed;
    this.links = edges.sort((a, b) => b.w - a.w);
    this.linkSets = [];
    this.selected = byId.get(this.selected?.id) ?? null;
    this.hovered = null;
    this.dirty = true;
    return this;
  }

  setQuery(q) {
    this.query = (q ?? '').trim();
  }

  select(id) {
    this.selected = id ? this.nodes.find((n) => n.id === id) ?? null : null;
  }

  /* ───────────────────────── 相机 ───────────────────────── */

  setCamera(yaw, pitch) {
    this.yaw = wrapYaw(yaw);
    this.pitch = clampPitch(pitch);
    this.dirty = true;
    this.opts.onCamera?.(this.cameraState());
  }

  /** 滚轮/外部设置缩放(视距)。 */
  setZoom(dist) {
    const d = Number(dist);
    if (!Number.isFinite(d)) return;
    this.dist = Math.max(DIST_MIN, Math.min(DIST_MAX, d));
    this.dirty = true;
    this.opts.onCamera?.(this.cameraState());
  }

  resetCamera() {
    this.yawVel = 0;
    this.pitchVel = 0;
    this.dist = DIST_DEFAULT;
    this.setCamera(-0.471, 0.209);
  }

  cameraState() {
    return { yaw: this.yaw, pitch: this.pitch, dist: this.dist };
  }

  setDepth(depth) {
    this.depth = depth;
    this.dirty = true;
  }

  setFissure(on) {
    const gap = on ? FISSURE : 0;
    if (this.fissure === gap) return;
    this.fissure = gap;
    this.surface = null;
    for (const n of this.nodes) n.position = memoryPosition(n, this.metrics.rimRatio, gap);
    this.dirty = true;
  }

  setAutoRotate(on) {
    this.autoRotate = !!on;
  }

  setMorph(t) {
    this.morph = Math.max(0, Math.min(1, t));
    this.dirty = true;
  }

  /* ───────────────────────── 生命周期 ───────────────────────── */

  start() {
    if (this.raf) return;
    this.t0 = performance.now();
    this._prevFrame = null;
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
    const dpr = Math.min(2, window.devicePixelRatio || 1, Math.sqrt(4300000 / (w * h)));
    if (w !== this.w || h !== this.h) this.fitReady = false;
    if (w === this.w && h === this.h && dpr === this.dpr) return;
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

  /** 2D 投影,逐字复刻 sea-view.js:229-240(含 fit 与 7% 缩放)。 */
  _project2D(u, v, z) {
    const pad = Math.min(this.w, this.h) * 0.07;
    const availW = Math.max(80, this.w - pad * 2);
    const availH = Math.max(80, this.h - pad * 2);
    const bw = Math.min(availW, availH / BRAIN_ASPECT);
    const ox = (this.w - bw) / 2;
    const oy = (this.h - bw * BRAIN_ASPECT) / 2;
    const s = 1 / (1 + z * 0.07);
    const cx = ox + bw / 2;
    const cy = oy + (bw * BRAIN_ASPECT) / 2;
    return {
      x: cx + (ox + u * bw - cx) * s,
      y: cy + (oy + v * bw - cy) * s,
      s,
      alpha: 0.25 + 0.75 * ((z + 1) / 2),
    };
  }

  /**
   * 取景缩放:按**当前视角**下椭球的投影包围盒算,而不是外接球。
   * 外接球是「最坏角度也能装下」的保守解,默认 3/4 侧视下只能用到 68%,
   * 画面比 2D 小一圈;按包围盒算,任何角度都刚好填满,且随转动平滑缓动。
   */
  _fitScale() {
    const A = 0.5;                 // x 半轴
    const B = BRAIN_ASPECT / 2;    // y 半轴
    const C = this.depth * 0.5;    // z 半轴(depth 是厚度比,不是半轴)
    const cy = Math.cos(this.yaw);
    const sy = Math.sin(this.yaw);
    const cp = Math.cos(this.pitch);
    const sp = Math.sin(this.pitch);
    const halfW = Math.sqrt(A * A * cy * cy + C * C * sy * sy);
    const halfH = Math.sqrt(B * B * cp * cp + (A * A * sy * sy + C * C * cy * cy) * sp * sp);
    const FIT = 0.78;              // 留出透视近端放大的余量(近点 k≈dist/(dist-C))
    return Math.min((this.w * FIT) / (2 * halfW), (this.h * FIT) / (2 * halfH));
  }

  /** 3D 投影:轨道相机 + 透视。取景缩放用 this.fitSc(由 _buildStatic 每帧更新)。 */
  _project3D(u, v, z) {
    const p = orbitPoint(u, v, z, this.yaw, this.pitch);
    const r = brainRadius(this.depth);
    const sc = this.fitSc || (Math.min(this.w, this.h) * 0.86) / (2 * r);
    const k = perspective(p.z, this.dist);
    // 深度归一:0 = 最远,1 = 最近。透视本身在这个视距下只差 ~11%(近似正交),
    // 立体感必须靠「亮度 + 大小」这两条更强烈的线索,否则转起来像一张平面图在转。
    const t = Math.max(0, Math.min(1, (p.z + r) / (2 * r)));
    const fog = 0.20 + 0.80 * t ** 1.15;
    // 近处更大:0.62 → 1.38 倍,配合亮度差就能读出前后
    const size = k * (0.62 + 0.76 * t);
    return {
      x: this.w / 2 + p.x * k * sc,
      y: this.h / 2 + p.y * k * sc,
      s: size,
      alpha: fog,
      z2: p.z,
      depthT: t,
    };
  }

  /** 当前节点的屏幕坐标(morph 插值:位置、缩放、亮度一起过渡)。 */
  _screenNode(n) {
    if (this.morph <= 0) return this._project2D(n.u, n.v, n.z2);
    const { u, v, z } = n.position;
    const b = this._project3D(u, v, z * this.depth / 2);
    if (this.morph >= 1) return b;
    const a = this._project2D(n.u, n.v, n.z2);
    const t = this.morph;
    return {
      x: a.x + (b.x - a.x) * t,
      y: a.y + (b.y - a.y) * t,
      s: a.s + (b.s - a.s) * t,
      alpha: a.alpha + (b.alpha - a.alpha) * t,
      z2: b.z2 ?? 0,
      depthT: b.depthT ?? 0.5,
    };
  }

  /* ───────────────────────── 静态层 ───────────────────────── */

  _drawSurface(g) {
    if (this.morph <= 0) return;
    const { points, lines } = this.surface ??= brainSurface(this.fissure);
    // 与 orbitPoint 相同的旋转矩阵，整层共用一组系数，投影时复用工作坐标。
    const cy = Math.cos(this.yaw), sy = Math.sin(this.yaw);
    const cp = Math.cos(this.pitch), sp = Math.sin(this.pitch);
    const half = this.depth / 2;
    let x, y, z;
    const project = p => {
      const u = p.u - 0.5, v = p.v - BRAIN_ASPECT / 2;
      const d = p.z * half * cy - u * sy;
      z = v * sp + d * cp;
      const k = this.fitSc * perspective(z, this.dist);
      x = this.w / 2 + (u * cy + p.z * half * sy) * k;
      y = this.h / 2 + (v * cp - d * sp) * k;
    };
    const scale = Math.max(0.65, Math.min(2.6, this.fitSc / 880));
    const fade = this.morph * this.morph;
    const step = 1 << this.lodLevel;
    g.save();
    g.globalCompositeOperation = 'lighter';
    // 远侧压暗。不同深度的粒子分批绘制，近侧呈青色。
    const colors = ['#5445d2', '#5664ff', '#429fff', '#6be5ff'];
    const paths = colors.map(() => new Path2D());
    for (let i = 0; i < lines.length; i += 2) {
      project(lines[i]);
      if (this.lodLevel && z < -0.16) continue;
      const path = paths[Math.floor(unit(0.5 + z * 1.65) * 3.999)];
      path.moveTo(x, y);
      project(lines[i + 1]);
      path.lineTo(x, y);
    }
    for (let layer = 0; layer < paths.length; layer++) {
      g.strokeStyle = colors[layer];
      g.lineCap = this.lodLevel === 2 ? 'butt' : 'round';
      g.lineWidth = 0.95 * scale;
      g.globalAlpha = fade * [0.03, 0.09, 0.24, 0.46][layer];
      g.stroke(paths[layer]);
    }
    const grain = scale * [1, 1.23, 1.48][this.lodLevel];
    const batches = Array.from({ length: 12 }, () => new Path2D());
    for (let i = 0; i < points.length; i += step) {
      const p = points[i];
      project(p);
      const near = unit(0.5 + z * 1.65);
      const layer = Math.floor(near * 3.999);
      const size = (0.55 + near * 0.56 + p.light * 0.49) * grain;
      batches[layer * 3 + Math.floor(p.light * 2.999)].rect(x - size / 2, y - size / 2, size, size);
    }
    for (let i = 0; i < batches.length; i++) {
      const layer = Math.floor(i / 3);
      g.globalAlpha = fade * [0.09, 0.19, 0.46, 0.78][layer] * [0.16, 0.61, 1][i % 3];
      g.fillStyle = colors[layer];
      g.fill(batches[i]);
    }
    g.restore();
  }

  _buildStatic() {
    const g = this.staticLayer.getContext('2d');
    const { w, h, dpr } = this;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, h);
    const m = this.metrics;

    // 取景缩放:目标值随视角变,缓动过去(否则转动时画面会「呼吸」)
    const target = this._fitScale();
    if (!this.fitReady || !Number.isFinite(this.fitSc)) {
      this.fitSc = target;
      this.fitReady = true;
    } else {
      const d = target - this.fitSc;
      this.fitSc += Math.abs(d) < 0.5 ? d : d * 0.28;
    }

    // 远星(带视差)
    const sc = this.fitSc;
    g.save();
    for (const s of this.stars) {
      const p = orbitPoint(s.x * 0.5 + 0.5, s.y * 0.5 + BRAIN_ASPECT / 2, s.z * 0.5, this.yaw, this.pitch);
      const k = perspective(p.z, this.dist);
      g.globalAlpha = s.a * (0.55 + 0.45 * k);
      g.fillStyle = '#cfe0ff';
      g.fillRect(w / 2 + p.x * k * sc, h / 2 + p.y * k * sc, s.r, s.r);
    }
    g.restore();

    this._drawSurface(g);
    for (const n of this.nodes) {
      const p = this._screenNode(n);
      n.x = p.x;
      n.y = p.y;
      n.scale = p.s;
      n.alpha = p.alpha;
    }

    // 强联想优先。每条线和脉冲都使用同一对已投影的真实端点。
    const budget = [1100, 680, 360][this.lodLevel];
    this.visibleLinks = this.linkSets[this.lodLevel] ??= this.links.slice(0, budget);
    g.save();
    g.globalCompositeOperation = 'lighter';
    g.strokeStyle = '#69c4ff';
    for (const { a, b, w } of this.visibleLinks) {
      const dist = Math.hypot(a.x - b.x, a.y - b.y) / this.fitSc;
      g.globalAlpha = (0.08 + w * 0.18) * (a.alpha + b.alpha) * 0.5 / (1 + 4 * dist);
      g.lineWidth = 0.66 + w * 0.32;
      g.beginPath();
      g.moveTo(a.x, a.y);
      g.lineTo(b.x, b.y);
      g.stroke();
    }

    for (const n of this.nodes) {
      const muted = n.status === 'dormant' || n.status === 'superseded';
      const size = Math.max(9, Math.min(36, m.size) * n.scale * (0.42 + 0.43 * n.heat));
      const alpha = muted ? 0.33 : unit(n.alpha * 1.44);
      const sprite = n.heat > 0.84 ? this.gold : n.type === 'relationship' ? this.violet : this.blue;
      g.globalAlpha = alpha * 0.73;
      g.drawImage(sprite, n.x - size / 2, n.y - size / 2, size, size);
      g.globalAlpha = alpha;
      g.fillStyle = n.heat > 0.84 ? '#ffe6a5' : n.color;
      g.beginPath();
      g.arc(n.x, n.y, Math.max(0.94, size * 0.085), 0, 2 * PI);
      g.fill();
    }
    g.restore();
    this.dirty = Math.abs(this.fitSc - target) > 0.5;
  }

  /* ───────────────────────── 每帧 ───────────────────────── */

  _frame() {
    const now = performance.now();
    const dt = this._prevFrame == null ? 0 : (now - this._prevFrame) / 1000;
    this.resize();

    // 惯性 + 自转:相机自己在动,就要重画
    let moved = false;
    if (!this.dragging) {
      if (Math.abs(this.yawVel) > INERTIA_MIN || Math.abs(this.pitchVel) > INERTIA_MIN) {
        this.yaw = wrapYaw(this.yaw + this.yawVel);
        this.pitch = clampPitch(this.pitch + this.pitchVel);
        this.yawVel *= INERTIA;
        this.pitchVel *= INERTIA;
        moved = true;
      } else if (this.yawVel || this.pitchVel) {
        this.yawVel = 0;
        this.pitchVel = 0;
      }
      if (this.autoRotate && this.morph > 0.5) {
        this.yaw = wrapYaw(this.yaw + this.autoRotateSpeed * (dt < 0.3 ? dt : 0));
        moved = true;
      }
    }
    if (moved) this.dirty = true;
    if (this.dirty) {
      this._buildStatic();
      if (this.hovered && this._hit(this.pointer.x, this.pointer.y) !== this.hovered) {
        this._setHovered(null);
        if (!this.dragging) this.canvas.style.cursor = 'grab';
      }
      const b = this.bloomLayer.getContext('2d');
      b.clearRect(0, 0, b.canvas.width, b.canvas.height);
      b.drawImage(this.staticLayer, 0, 0, b.canvas.width, b.canvas.height);
    }

    const g = this.ctx;
    const { w, h, dpr } = this;
    const t = (now - this.t0) / 1000;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);

    const bg = g.createRadialGradient(w / 2, h * 0.45, 0, w / 2, h * 0.45, Math.max(w, h) * 0.63);
    bg.addColorStop(0, '#0b2043');
    bg.addColorStop(0.64, '#050b1d');
    bg.addColorStop(1, '#010410');
    g.fillStyle = bg;
    g.fillRect(0, 0, w, h);
    g.drawImage(this.staticLayer, 0, 0, w, h);
    g.save();
    g.globalCompositeOperation = 'lighter';
    g.globalAlpha = 0.30;
    g.drawImage(this.bloomLayer, 0, 0, w, h);
    g.restore();
    if (this.query) this._drawDim(g);
    if (this.selected || this.hovered) this._drawFocus(g, t);
    else this._activity(g, t);

    this._trackPerf(now);
  }

  /** 连续掉帧则降低装饰密度。长时间稳定后尝试恢复。 */
  _trackPerf(now) {
    if (this._prevFrame == null) {
      this._prevFrame = now;
      return;
    }
    const dt = now - this._prevFrame;
    this._prevFrame = now;
    if (dt > 300 || dt <= 0) return;
    if (!this.dragging && !this.autoRotate) {
      if (this.lodLevel && !this.yawVel && !this.pitchVel) {
        this.lodLevel = 0;
        this.dirty = true;
      }
      return;
    }
    this.frameTimes.push(dt);
    if (this.frameTimes.length < 12) return;
    const avg = this.frameTimes.reduce((a, b) => a + b, 0) / this.frameTimes.length;
    this.frameTimes = [];
    this.fastBatches = avg < 18 ? (this.fastBatches ?? 0) + 1 : 0;
    if (avg > 26 && this.lodLevel < 2) {
      this.lodLevel++;
      this.dirty = true;
    } else if (this.fastBatches >= 16 && this.lodLevel > 0) {
      this.fastBatches = 0;
      this.lodLevel--;
      this.dirty = true;
    }
  }

  _pulse(g, a, b, t, strength) {
    const u = t - Math.floor(t);
    const x = a.x + (b.x - a.x) * u;
    const y = a.y + (b.y - a.y) * u;
    const tail = Math.min(u, 0.085);
    g.globalAlpha = strength * Math.sin(PI * u);
    g.strokeStyle = '#74eaff';
    g.lineWidth = 1.2;
    g.beginPath();
    g.moveTo(x - (b.x - a.x) * tail, y - (b.y - a.y) * tail);
    g.lineTo(x, y);
    g.stroke();
    g.drawImage(this.blue, x - 9, y - 9, 18, 18);
    g.drawImage(this.glow, x - 4, y - 4, 8, 8);
    g.globalAlpha = strength * bell((1 - u) / 0.13);
    g.drawImage(this.blue, b.x - 17, b.y - 17, 34, 34);
  }

  _activity(g, t) {
    if (!this.nodes.length || this.morph <= 0 || this.dragging || this.query) return;
    g.save();
    g.globalCompositeOperation = 'lighter';
    const links = this.visibleLinks;
    const count = Math.min(16, links.length);
    for (let i = 0; i < count; i++) {
      const phase = t * (0.32 + i % 4 * 0.05) + i * 0.618;
      const index = (Math.floor(i * links.length / count) + Math.floor(phase)) % links.length;
      const { a, b, w } = links[index];
      if (a.status === 'dormant' || b.status === 'dormant') continue;
      this._pulse(g, a, b, phase, this.morph * (0.24 + 0.53 * w));
    }

    // 周期性照亮真实节点所在的小片脑区。按三维距离挑选邻居，避免照亮另一侧半球。
    for (let i = 0; i < 3; i++) {
      const cycle = t / 5.8 + i / 3;
      const anchor = this.nodes[(Math.floor(cycle) * 47 + i * 131) % this.nodes.length];
      const center = anchor.position;
      const strength = Math.sin(PI * (cycle % 1)) ** 2 * this.morph * anchor.alpha;
      const r = this.fitSc * 0.19;
      const glow = i === 1 ? this.violet : this.blue;
      g.globalAlpha = 0.42 * strength;
      g.drawImage(glow, anchor.x - r, anchor.y - r, r * 2, r * 2);
      for (const n of this.nodes) {
        const pos = n.position;
        const d = (pos.u - center.u) ** 2 + (pos.v - center.v) ** 2 + ((pos.z - center.z) * this.depth / 2) ** 2;
        if (d >= 0.018 || n.status === 'dormant') continue;
        g.globalAlpha = strength * (1 - d / 0.018);
        g.drawImage(glow, n.x - 18, n.y - 18, 36, 36);
      }
    }
    g.restore();
  }

  _drawFocus(g, t) {
    const focus = this.hovered ?? this.selected;
    if (!focus) return;
    g.save();
    g.globalCompositeOperation = 'lighter';
    const pulse = 0.55 + 0.45 * Math.sin(t * 3.4);
    let paths = 0;
    for (const e of this.links) {
      if (e.a !== focus && e.b !== focus) continue;
      const other = e.a === focus ? e.b : e.a;
      g.strokeStyle = `rgba(210,236,255,${(0.35 + 0.35 * pulse).toFixed(3)})`;
      g.lineWidth = 1.1;
      g.beginPath();
      g.moveTo(focus.x, focus.y);
      g.lineTo(other.x, other.y);
      g.stroke();
      if (paths < 10) this._pulse(g, focus, other, t * 0.62 + paths++ * 0.18, 1);
      g.globalAlpha = 1;
    }
    const size = Math.max(26, this.metrics.size * focus.scale * 1.5);
    g.globalAlpha = 0.85;
    g.drawImage(this.glow, focus.x - size / 2, focus.y - size / 2, size, size);
    g.globalAlpha = 0.9;
    g.strokeStyle = `rgba(226,242,255,${(0.5 + 0.4 * pulse).toFixed(3)})`;
    g.lineWidth = 1.2;
    g.beginPath();
    g.arc(focus.x, focus.y, 8 + 3 * pulse, 0, Math.PI * 2);
    g.stroke();
    g.restore();
  }

  _drawDim(g) {
    const q = this.query.toLowerCase();
    g.save();
    g.fillStyle = 'rgba(5,7,13,0.62)';
    g.fillRect(0, 0, this.w, this.h);
    g.globalCompositeOperation = 'lighter';
    for (const n of this.nodes) {
      if (!String(n.content ?? '').toLowerCase().includes(q)) continue;
      const size = Math.max(20, this.metrics.size * n.scale * 1.15);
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
      // 命中半径随缩放走:远处点不该还有 12px 的命中圈
      const r = Math.max(9, Math.min(22, this.metrics.size * n.scale * 0.34));
      if (d < r && d < bestD) {
        best = n;
        bestD = d;
      }
    }
    return best;
  }

  _local(e) {
    const rect = this.canvas.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  }

  _handleDown(e) {
    const p = this._local(e);
    this.pointer = p;
    this.dragging = true;
    this.dragMoved = 0;
    this.last = p;
    this.yawVel = 0;
    this.pitchVel = 0;
    this.canvas.style.cursor = 'grabbing';
    try { this.canvas.setPointerCapture(e.pointerId); } catch { /* 忽略 */ }
  }

  _handleMove(e) {
    const p = this._local(e);
    this.pointer = p;
    if (this.dragging) {
      const dx = p.x - this.last.x;
      const dy = p.y - this.last.y;
      this.dragMoved += Math.hypot(dx, dy);
      this.last = p;
      this.yawVel = -dx * DRAG_SENS * 0.6;
      this.pitchVel = dy * DRAG_SENS * 0.6;
      this.yaw = wrapYaw(this.yaw - dx * DRAG_SENS);
      this.pitch = clampPitch(this.pitch + dy * DRAG_SENS);
      this.dirty = true;
      // 拖动中不弹卡片,否则卡片跟着鼠标乱飞
      this._setHovered(null);
      return;
    }
    const hit = this._hit(p.x, p.y);
    this.canvas.style.cursor = hit ? 'pointer' : 'grab';
    this._setHovered(hit, e.clientX, e.clientY);
  }

  _handleUp(e) {
    if (!this.dragging) return;
    this.dragging = false;
    this.canvas.style.cursor = 'grab';
    try { this.canvas.releasePointerCapture(e.pointerId); } catch { /* 忽略 */ }
    this.dirty = true;
    // 用户接管了,自转交还给他
    if (this.autoRotate && this.dragMoved > CLICK_SLOP) {
      this.autoRotate = false;
      this.opts.onCamera?.(this.cameraState());
    }
  }

  _handleWheel(e) {
    e.preventDefault();
    const dir = e.deltaY > 0 ? 1 : -1;
    this.dist = Math.max(DIST_MIN, Math.min(DIST_MAX, this.dist * (dir > 0 ? ZOOM_STEP : 1 / ZOOM_STEP)));
    this.dirty = true;
    this.opts.onCamera?.(this.cameraState());
  }

  _handleClick(e) {
    if (this.dragMoved >= CLICK_SLOP) return;
    const { x, y } = this._local(e);
    const hit = this._hit(x, y);
    this.selected = hit;
    this.opts.onSelect?.(hit);
  }

  _setHovered(node, cx, cy) {
    if (this.hovered === node) {
      if (node) this.opts.onHover?.(node, cx, cy);
      return;
    }
    this.hovered = node;
    // 自转时悬停点移开，已点击的记忆卡仍保持可读。
    if (!node && this.selected) this.opts.onHover?.(this.selected, null, null);
    else this.opts.onHover?.(node, cx, cy);
  }
}
