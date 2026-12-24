/**
 * 记忆识海 · Canvas 2D 渲染器(零依赖,浏览器侧)。
 *
 * 记忆与真实联想绘入静态层，回放新增时的光晕和选中反馈单独绘制。
 */
import {
  BRAIN_ASPECT, nodeMetrics, placeNode,
} from './sea-core.js';
import { connect, drawBirths, drawNetwork, growth } from './sea-growth.js';

/**
 * 各类型记忆的点色。
 *
 * 按来源分色，核心保留类型色，外圈用冷色柔光。
 */
const TYPE_COLOR = {
  // 巩固层五类
  'stable-fact': [137, 201, 255],
  pattern: [102, 229, 250],
  preference: [255, 191, 127],
  relationship: [199, 160, 255],
  mood: [115, 242, 205],
  // 原始层 · 冰蓝族(prime 系与分层/长期存储)
  prime: [112, 225, 214],
  ltm: [151, 209, 254],
  'dsh-memory': [195, 171, 255],
  'dsh-memory-sqlite': [210, 226, 240],
  memory: [141, 204, 255],
  // 原始层 · 靛紫族(mnemon 系)
  lingshu: [196, 224, 255],
  mnemon: [165, 179, 255],
  nebula: [200, 206, 255],
  'memory-engine': [226, 220, 255],
  tiers: [236, 226, 242],
  // 原始层 · 青绿族(活记忆与向量)
  loci: [180, 222, 238],
  living: [127, 235, 214],
  longterm: [206, 232, 226],
  'memory-vector': [198, 238, 240],
  hub: [222, 236, 214],
  // 原始层 · 暖砂族(宫殿与手记)
  palace: [255, 194, 151],
  jipika: [238, 226, 200],
  'auto-memory': [244, 232, 206],
};

const TYPE_LABEL = {
  'stable-fact': '稳定事实',
  pattern: '行为模式',
  preference: '偏好',
  relationship: '关系',
  mood: '情绪',
  prime: 'prime',
  ltm: '长期记忆',
  'dsh-memory': 'dsh-memory',
  'dsh-memory-sqlite': 'dsh-memory(SQLite)',
  memory: '记忆',
  lingshu: '灵枢',
  mnemon: 'mnemon',
  nebula: '星云',
  'memory-engine': '记忆引擎',
  tiers: '分层记忆',
  loci: 'loci',
  living: '活记忆',
  longterm: '长期记忆库',
  'memory-vector': '向量记忆',
  hub: '记忆中枢',
  palace: '记忆宫殿',
  jipika: 'jipika',
  'auto-memory': 'auto-memory',
};

/** 生成辉光贴图(只做一次)。 */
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

/** 生成静态远星层(只做一次)。 */
function makeStars(count) {
  const out = [];
  let seed = 20261126;
  const rnd = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  for (let i = 0; i < count; i += 1) {
    out.push({ x: rnd(), y: rnd(), r: 0.3 + rnd() * 0.9, a: 0.12 + rnd() * 0.5 });
  }
  return out;
}

export class SeaView {
  /**
   * @param {HTMLCanvasElement} canvas 画布。
   * @param {{ onHover?: (node: object | null, x: number, y: number) => void, onSelect?: (node: object | null) => void }} [opts]
   */
  constructor(canvas, opts = {}) {
    this.canvas = canvas;
    this.opts = opts;
    this.ctx = canvas.getContext('2d');
    this.stars = makeStars(420);
    this.glow = makeGlowSprite(96);
    this.nodes = [];
    this.links = [];
    this.metrics = nodeMetrics(0);
    this.hovered = null;
    this.selected = null;
    this.query = '';
    this.w = 0;
    this.h = 0;
    this.dpr = 1;
    this.staticLayer = document.createElement('canvas');
    this.bloomLayer = document.createElement('canvas');
    this.t0 = performance.now();
    this.raf = 0;
    this.dirty = true;
    this.pointer = { x: -1, y: -1 };
    this._onMove = (e) => this._handleMove(e);
    this._onLeave = () => {
      this.pointer = { x: -1, y: -1 };
      this._setHovered(null);
    };
    this._onClick = e => this._handleClick(e);
    canvas.addEventListener('pointermove', this._onMove);
    canvas.addEventListener('pointerleave', this._onLeave);
    canvas.addEventListener('click', this._onClick);
  }

  /** 载入数据(节点 + 边)。 */
  setData(nodes, links, total = nodes.length) {
    const metrics = nodeMetrics(nodes.length, total);
    const prev = new Map(this.nodes.map(n => [n.id, n]));
    const placed = nodes.map(n => {
      const p = (metrics.rimRatio === this.metrics?.rimRatio && prev.get(n.id)) || placeNode(n.id, metrics.rimRatio);
      return { ...n, u: p.u, v: p.v, z: p.z, x: 0, y: 0, scale: 1, color: memoryColor(n.type) };
    });
    this.metrics = metrics;
    connect(this, placed, links, prev);
    this.dirty = true;
    return this;
  }

  /** 搜索高亮(空串 = 清除)。 */
  setQuery(q) {
    this.query = (q ?? '').trim();
    this.dirty = true;
  }

  /** 选中的节点 id。 */
  select(id) {
    this.selected = id ? this.nodes.find((n) => n.id === id) ?? null : null;
    this.dirty = true;
  }

  start() {
    if (this.raf) return;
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
    this.canvas.removeEventListener('pointermove', this._onMove);
    this.canvas.removeEventListener('pointerleave', this._onLeave);
    this.canvas.removeEventListener('click', this._onClick);
  }

  /** 尺寸变化时重算投影。 */
  resize() {
    const rect = this.canvas.getBoundingClientRect();
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = Math.max(320, Math.round(rect.width));
    const h = Math.max(240, Math.round(rect.height));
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

  /**
   * 脑图在画布里的放置框:等比缩放,**同时**受宽高约束。
   * 之前只按宽度算,宽扁窗口会把脑的上下切掉。
   */
  _fit() {
    const pad = Math.min(this.w, this.h) * 0.07;
    const availW = Math.max(80, this.w - pad * 2);
    const availH = Math.max(80, this.h - pad * 2);
    const bw = Math.min(availW, availH / BRAIN_ASPECT);
    return { pad, bw, ox: (this.w - bw) / 2, oy: (this.h - bw * BRAIN_ASPECT) / 2 };
  }

  /** 归一化坐标 → 屏幕坐标。 */
  _project(u, v, z) {
    const { bw, ox, oy } = this._fit();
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

  /** 重绘静态层(节点 + 连线)。 */
  _buildStatic() {
    const g = this.staticLayer.getContext('2d');
    const { w, h, dpr } = this;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, h);

    drawNetwork(this, g, n => this._project(n.u, n.v, n.z));
    this.dirty = false;
  }

  /** 每帧。 */
  _frame() {
    this.resize();
    if (this.dirty) this._buildStatic();
    const g = this.ctx;
    const { w, h, dpr } = this;
    const t = (performance.now() - this.t0) / 1000;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);

    // 底色
    const bg = g.createRadialGradient(w / 2, h * 0.48, 0, w / 2, h * 0.48, Math.max(w, h) * 0.78);
    bg.addColorStop(0, '#0a1020');
    bg.addColorStop(1, '#05070d');
    g.fillStyle = bg;
    g.fillRect(0, 0, w, h);

    // 远星
    g.save();
    const sky = growth(this.nodes.length, 30, 460);
    for (let i = 0; i < Math.floor(this.stars.length * sky); i++) {
      const s = this.stars[i];
      g.globalAlpha = s.a * (0.75 + 0.25 * Math.sin(t * 0.6 + s.x * 30));
      g.fillStyle = '#cfe0ff';
      g.fillRect(s.x * w, s.y * h, s.r, s.r);
    }
    g.restore();

    g.drawImage(this.staticLayer, 0, 0, w, h);
    drawBirths(this, g, performance.now());

    // 悬停 / 选中的强调
    if (this.selected || this.hovered) this._drawFocus(g, t);

    // bloom:缩到 1/4 再放大叠回,是"好看"的分水岭
    const b = this.bloomLayer.getContext('2d');
    b.clearRect(0, 0, this.bloomLayer.width, this.bloomLayer.height);
    b.drawImage(this.canvas, 0, 0, this.bloomLayer.width, this.bloomLayer.height);
    g.save();
    g.globalCompositeOperation = 'lighter';
    g.globalAlpha = 0.18;
    g.drawImage(this.bloomLayer, 0, 0, w, h);
    g.restore();

    // 搜索时压暗未命中的点
    if (this.query) this._drawDim(g);
  }

  /** 高亮选中/悬停节点的连线与光晕。 */
  _drawFocus(g, t) {
    const focus = this.hovered ?? this.selected;
    if (!focus) return;
    g.save();
    g.globalCompositeOperation = 'lighter';
    const pulse = 0.55 + 0.45 * Math.sin(t * 3.4);
    for (const e of this.links) {
      if (e.a !== focus && e.b !== focus) continue;
      const other = e.a === focus ? e.b : e.a;
      g.strokeStyle = `rgba(210,236,255,${(0.35 + 0.35 * pulse).toFixed(3)})`;
      g.lineWidth = 1.1;
      g.beginPath();
      g.moveTo(focus.x, focus.y);
      g.lineTo(other.x, other.y);
      g.stroke();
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

  /** 搜索:压暗不匹配的节点。 */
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

  _hit(x, y) {
    let best = null;
    let bestD = Infinity;
    for (const n of this.nodes) {
      const d = Math.hypot(n.x - x, n.y - y);
      const r = Math.max(12, this.metrics.size * n.scale * 0.34);
      if (d < r && d < bestD) {
        best = n;
        bestD = d;
      }
    }
    return best;
  }

  _handleMove(e) {
    const rect = this.canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    this.pointer = { x, y };
    const hit = this._hit(x, y);
    this.canvas.style.cursor = hit ? 'pointer' : 'default';
    this._setHovered(hit, e.clientX, e.clientY);
  }

  _handleClick(e) {
    const rect = this.canvas.getBoundingClientRect();
    const hit = this._hit(e.clientX - rect.left, e.clientY - rect.top);
    this.selected = hit;
    this.dirty = true;
    this.opts.onSelect?.(hit);
  }

  _setHovered(node, cx, cy) {
    if (this.hovered === node) {
      if (node) this.opts.onHover?.(node, cx, cy);
      return;
    }
    this.hovered = node;
    this.opts.onHover?.(node, cx, cy);
  }
}

export function memoryColor(type) {
  return 'rgb(' + (TYPE_COLOR[type] ?? [180, 214, 255]).join(',') + ')';
}

export { TYPE_LABEL, TYPE_COLOR };