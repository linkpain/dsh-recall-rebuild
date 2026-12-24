/**
 * 记忆识海 · 页面装配(零依赖)。
 *
 * 共享记忆、搜索、时间轴和选中状态。每个视图独立管理画布、相机与动画。
 */
import { SeaView, TYPE_LABEL, TYPE_COLOR } from './sea-view.js';
import { SeaView3D, MORPH_MS } from './sea-view3d.js';
import { SeaViewBrain } from './sea-view-brain.js';
import { SeaViewNebula, NEBULA_FADE_MS, NEBULA_BUILD, NEBULA_SPEEDS } from './sea-view-nebula.js';

const canvas2d = document.getElementById('sea');
const canvas3d = document.getElementById('sea3d');
const canvasBrain = document.getElementById('seaBrain');
const canvasNebula = document.getElementById('seaNebula');
const cardEl = document.getElementById('card');
const subEl = document.getElementById('sub');
const legendEl = document.getElementById('legend');
const emptyEl = document.getElementById('empty');
const qEl = document.getElementById('q');
const timeEl = document.getElementById('time');
const timeLabelEl = document.getElementById('timeLabel');
const playEl = document.getElementById('play');
const switchEl = document.getElementById('switch');
const modeEl = document.getElementById('mode');
const resetEl = document.getElementById('resetView');
const optToggleEl = document.getElementById('optToggle');
const optsEl = document.getElementById('opts');
const buildStampEl = document.getElementById('buildStamp');
const emptyTitleEl = document.getElementById('emptyTitle');
const emptyBodyEl = document.getElementById('emptyBody');

/** 空态文案随数据源变:两路「空」的原因完全不同,不能共用一句话。 */
const EMPTY_TEXT = {
  consolidated: ['还没有巩固记忆', '聊天内容会先成为碎片,<br />夜间巩固后才会在这里点亮。'],
  raw: ['没有读到记忆条目', '没有检测到可读的记忆库。<br />装一个记忆插件(灵枢 / mnemon / prime)后这里会自动点亮。'],
};

const VIEWS = ['2d', '3d', 'nebula', 'brain'];
const is3d = view => view === '3d' || view === 'brain';
const MODE_KEY = 'sea.mode';
const CAM_KEY = 'sea.cam3d';
const BRAIN_CAM_KEY = 'sea.camBrain';
const BRAIN_OPT_KEY = 'sea.optsBrain';
/** 星云的相机是「偏航 + 倾角 + 视距」,和 3D 的 yaw/pitch 不是一套,单独存。 */
const NEB_CAM_KEY = 'sea.camNebula';
/** 星云的造形参数单独存:它只有「闲置自转」一项,混进 sea.opts3d 会和 3D 互相污染。 */
const NEB_OPT_KEY = 'sea.optsNebula';
/** 3D 造型参数和相机分开存:相机是「从哪看」,这三项是「长什么样」。 */
const OPT_KEY = 'sea.opts3d';
const FADE_MS = 240;
/** 透视强度在实现上就是视距:远 = 温和(近似正交),近 = 强烈。 */
const PERSP_DIST = { soft: 5.0, strong: 1.8 };
// nebRotate 默认开着:星云是一颗星系,不动就像一张贴图。用户关掉后照样记住。
// nebSpin 是星云**在屏幕上的**转动方向,符号经两路实测校准
// (节点屏幕极角 + 静帧像素互相关,见 README:367):-1 = 逆时针(默认),+1 = 顺时针。
// 盘面投影下内圈先走、外圈螺旋滞后,同一份几何看久了既可能读成顺时针也可能读成逆时针,
// 所以方向做成可切的参数而不是写死 —— 用户说反了,点一下就反,不用改代码重新发版。
const OPT_DEFAULT = { depth: 0.6, autoRotate: false, perspective: 'soft', nebRotate: true, nebSpin: -1, nebSpeed: 1 };

// 首屏不指定 source,由服务端默认值决定(配置里改默认,面板自动跟随);
// 用户点了切换按钮之后才显式带上 ?source=。
let source = null;

/* ───────────────────────── 渲染器 ───────────────────────── */

let mode = '2d';
let selectedId = null;
const opts = { ...OPT_DEFAULT };
const brainOpts = { depth: OPT_DEFAULT.depth, autoRotate: OPT_DEFAULT.autoRotate, perspective: OPT_DEFAULT.perspective };
let brainOptsTouched = false;
/** 用户手动改过参数(存过 / URL 指定过)→ 配置里的默认值不再覆盖。 */
let optsTouched = false;
let optsOpen = false;
let morphRaf = 0;
const fadeTimers = new Map();

const view2d = new SeaView(canvas2d, {
  onHover: (node, cx, cy) => showCard(node, cx, cy),
  onSelect: onSelectNode,
});

const view3d = new SeaView3D(canvas3d, {
  onHover: (node, cx, cy) => showCard(node, cx, cy),
  onSelect: onSelectNode,
  onCamera: saveCamera,
});

const viewBrain = new SeaViewBrain(canvasBrain, {
  onHover: (node, cx, cy) => showCard(node, cx, cy),
  onSelect: onSelectNode,
  onCamera: saveBrainCamera,
});

const viewNebula = new SeaViewNebula(canvasNebula, {
  onHover: (node, cx, cy) => showCard(node, cx, cy),
  onSelect: onSelectNode,
  onCamera: saveNebulaCamera,
});

// 拖动结束后不会走 onCamera(只有自转/滚轮会),这里补一次落盘
canvas3d.addEventListener('pointerup', () => saveCamera(view3d.cameraState()));
canvas3d.addEventListener('pointercancel', () => saveCamera(view3d.cameraState()));

canvasBrain.addEventListener('pointerup', () => saveBrainCamera(viewBrain.cameraState()));
canvasBrain.addEventListener('pointercancel', () => saveBrainCamera(viewBrain.cameraState()));

const views = { '2d': view2d, '3d': view3d, brain: viewBrain, nebula: viewNebula };

function currentView() {
  return views[mode];
}

function saveBrainCamera(cam) {
  writeJSON(BRAIN_CAM_KEY, cam);
  if (viewBrain.autoRotate !== brainOpts.autoRotate) {
    brainOpts.autoRotate = viewBrain.autoRotate;
    brainOptsTouched = true;
    writeJSON(BRAIN_OPT_KEY, brainOpts);
    paintOpts();
  }
}

function saveNebulaCamera(cam) {
  if (!cam || !Number.isFinite(cam.dist)) return;
  writeJSON(NEB_CAM_KEY, { yaw: cam.yaw, tilt: cam.tilt, dist: cam.dist });
}

function onSelectNode(node) {
  selectedId = node ? node.id : null;
  showCard(node, null, null, !!node);
  // 其余渲染器同步选中态,切过去时不会丢
  for (const v of Object.values(views)) if (v !== currentView()) v.select(selectedId);
}

/* ───────────────────────── 2D / 3D 切换 ───────────────────────── */

function storedMode() {
  try {
    const v = localStorage.getItem(MODE_KEY);
    return VIEWS.includes(v) ? v : null;
  } catch {
    return null;
  }
}

function readJSON(key) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function writeJSON(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* 隐私模式 / 配额满:记忆失效不影响功能 */
  }
}

function save3dOpts() {
  const { depth, autoRotate, perspective } = opts;
  writeJSON(OPT_KEY, { depth, autoRotate, perspective });
}

function saveCamera(cam) {
  if (!cam) return;
  writeJSON(CAM_KEY, { yaw: cam.yaw, pitch: cam.pitch, dist: cam.dist });
  // 渲染器会因为「用户一拖动」自行关掉自转;以它为准,否则刷新后开关和画面不一致。
  if (view3d.autoRotate !== opts.autoRotate) {
    opts.autoRotate = view3d.autoRotate;
    save3dOpts();
    paintOpts();
  }
}

function paintMode() {
  document.body.classList.toggle('mode-3d', is3d(mode));
  document.body.classList.toggle('mode-nebula', mode === 'nebula');
  for (const btn of modeEl.querySelectorAll('button[data-view]')) {
    btn.classList.toggle('on', btn.dataset.view === mode);
    btn.setAttribute('aria-pressed', String(btn.dataset.view === mode));
  }
  paintOpts();
}

/* ───────────────────────── 3D 造型参数 ───────────────────────── */

function clampDepth(d) {
  return Math.max(0.3, Math.min(0.9, d));
}

function storedOpts(key = OPT_KEY) {
  const v = readJSON(key);
  if (!v || typeof v !== 'object') return null;
  const out = {};
  if (Number.isFinite(v.depth)) out.depth = clampDepth(v.depth);
  if (typeof v.autoRotate === 'boolean') out.autoRotate = v.autoRotate;
  if (v.perspective === 'soft' || v.perspective === 'strong') out.perspective = v.perspective;
  return Object.keys(out).length ? out : null;
}

function storedNebOpts() {
  const v = readJSON(NEB_OPT_KEY);
  if (!v || typeof v !== 'object') return null;
  const out = {};
  if (typeof v.autoRotate === 'boolean') out.nebRotate = v.autoRotate;
  // 方向存成 'cw' / 'ccw'(读存储时一眼看得懂是哪边);±1 留给手写的老数据。
  if (v.spin === 'cw' || v.spin === 'ccw') out.nebSpin = v.spin === 'ccw' ? -1 : 1;
  else if (v.spin === 1 || v.spin === -1) out.nebSpin = v.spin;
  if (NEBULA_SPEEDS.includes(v.speed)) out.nebSpeed = v.speed;
  return Object.keys(out).length ? out : null;
}

function paintOpts() {
  const shape = mode === 'brain' ? brainOpts : opts;
  const visible = optsOpen && (is3d(mode) || mode === 'nebula');
  optsEl.classList.toggle('on', visible);
  optToggleEl.classList.toggle('on', visible);
  // 不适用的行直接藏起来:留着只会让人以为「点了没反应」。
  const rows = mode === 'nebula' ? ['spin', 'speed', 'autoRotate'] : ['depth', 'autoRotate', 'persp'];
  for (const row of optsEl.querySelectorAll('.row[data-row]')) {
    row.hidden = !rows.includes(row.dataset.row);
  }
  for (const btn of optsEl.querySelectorAll('button[data-val]')) {
    const group = btn.closest('.seg')?.dataset.opt;
    let on = false;
    if (group === 'depth') on = Math.abs(Number(btn.dataset.val) - shape.depth) < 0.001;
    else if (group === 'rotate') on = (btn.dataset.val === 'on') === (mode === 'nebula' ? opts.nebRotate : shape.autoRotate);
    // 按钮标签就是用户的语言:ccw 亮 ⇔ 屏幕上转的是逆时针那一边(spin = -1)。
    else if (group === 'spin') on = btn.dataset.val === (opts.nebSpin < 0 ? 'ccw' : 'cw');
    else if (group === 'speed') on = Number(btn.dataset.val) === opts.nebSpeed;
    else if (group === 'persp') on = btn.dataset.val === shape.perspective;
    btn.classList.toggle('on', on);
    btn.setAttribute('aria-pressed', String(on));
  }
  // 建置戳只在星云态露出来:它唯一的作用是回答「这个标签页跑的是哪一版渲染代码」。
  // 老标签页会一直跑内存里的旧模块,看不到这行字就等于「你还没加载到新代码」。
  if (buildStampEl) {
    buildStampEl.hidden = mode !== 'nebula';
    const v = buildStampEl.querySelector('span');
    if (v && v.textContent !== NEBULA_BUILD) v.textContent = NEBULA_BUILD;
  }
}

function applyBrainOpts(zoom = false) {
  viewBrain.setDepth(brainOpts.depth);
  viewBrain.setAutoRotate(brainOpts.autoRotate);
  if (zoom) viewBrain.setZoom(PERSP_DIST[brainOpts.perspective]);
}

function applyNebulaOpts() {
  viewNebula.setAutoRotate(opts.nebRotate);
  viewNebula.setSpin(opts.nebSpin);
  viewNebula.setSpeed(opts.nebSpeed);
}

/**
 * 把参数落到渲染器上。
 * zoom 默认不动视距:用户可能自己滚轮调过,改厚度不该把视角拉回默认。
 */
function applyOpts({ persist = true, zoom = false } = {}) {
  view3d.setDepth(opts.depth);
  view3d.setAutoRotate(opts.autoRotate);
  applyNebulaOpts();
  if (zoom) view3d.setZoom(PERSP_DIST[opts.perspective] ?? PERSP_DIST.soft);
  paintOpts();
  if (persist) {
    if (mode === 'nebula') {
      writeJSON(NEB_OPT_KEY, { autoRotate: opts.nebRotate, spin: opts.nebSpin < 0 ? 'ccw' : 'cw', speed: opts.nebSpeed });
      return;
    }
    save3dOpts();
    optsTouched = true;
  }
}

/** morph 补间:0 = 完全 2D 投影,1 = 完全 3D。 */
function tweenMorph(view, from, to, ms, done) {
  if (morphRaf) cancelAnimationFrame(morphRaf);
  const start = performance.now();
  const step = () => {
    const t = Math.min(1, (performance.now() - start) / ms);
    const e = t < 0.5 ? 2 * t * t : 1 - ((-2 * t + 2) ** 2) / 2; // easeInOutQuad
    view.setMorph(from + (to - from) * e);
    if (t < 1) morphRaf = requestAnimationFrame(step);
    else {
      morphRaf = 0;
      done?.();
    }
  };
  morphRaf = requestAnimationFrame(step);
}

/** 每张画布独立收尾，避免切换时取消另一张画布的隐藏和停帧。 */
function fadeCanvas(canvas, opacity, ms, done) {
  clearTimeout(fadeTimers.get(canvas));
  canvas.style.transition = `opacity ${ms}ms ease`;
  canvas.style.opacity = String(opacity);
  fadeTimers.set(canvas, window.setTimeout(() => {
    fadeTimers.delete(canvas);
    done?.();
  }, ms + 30));
}

/** 3D 和人脑模拟从 2D 进入时各自做深度过渡。其他切换只做淡入淡出。 */
function activateView(previous) {
  if (morphRaf) cancelAnimationFrame(morphRaf);
  morphRaf = 0;
  const old = views[previous];
  const view = currentView();
  const canvas = view.canvas;
  const fromFlat = previous === '2d' && is3d(mode);

  if (previous !== '2d') {
    old.canvas.style.pointerEvents = 'none';
    if (is3d(previous) && mode === '2d') tweenMorph(old, old.morph, 0, Math.min(MORPH_MS, 220));
    fadeCanvas(old.canvas, 0, FADE_MS, () => {
      old.canvas.hidden = true;
      old.stop();
    });
  }
  if (mode !== '2d' && !fromFlat) view2d.stop();

  canvas.hidden = false;
  canvas.style.pointerEvents = '';
  view.resize();
  syncData(view);
  view.setQuery(qEl.value);
  view.select(selectedId);
  if (is3d(mode)) view.setMorph(fromFlat ? 0 : 1);
  view.start();
  if (mode !== '2d') {
    canvas.style.transition = 'none';
    canvas.style.opacity = '0';
    void canvas.offsetWidth;
    fadeCanvas(canvas, 1, mode === 'nebula' ? NEBULA_FADE_MS : FADE_MS);
  }
  if (fromFlat) tweenMorph(view, 0, 1, MORPH_MS, () => view2d.stop());
}

function setMode(next, { persist = true } = {}) {
  if (!VIEWS.includes(next)) return;
  if (next === mode) {
    paintMode();
    return;
  }
  const previous = mode;
  mode = next;
  if (persist) {
    try {
      localStorage.setItem(MODE_KEY, mode);
    } catch {
      /* 忽略 */
    }
  }
  paintMode();
  activateView(previous);
}

modeEl.addEventListener('click', (ev) => {
  const btn = ev.target.closest('button[data-view]');
  if (!btn) return;
  setMode(btn.dataset.view);
});

resetEl.addEventListener('click', () => {
  if (mode === 'nebula') {
    viewNebula.resetCamera();
    saveNebulaCamera(viewNebula.cameraState());
    return;
  }
  currentView().resetCamera();
});

optToggleEl.addEventListener('click', () => {
  optsOpen = !optsOpen;
  paintOpts();
});

optsEl.addEventListener('click', (ev) => {
  const btn = ev.target.closest('button[data-val]');
  if (!btn) return;
  const group = btn.closest('.seg')?.dataset.opt;
  const val = btn.dataset.val;
  const shape = mode === 'brain' ? brainOpts : opts;
  if (group === 'depth') shape.depth = clampDepth(Number(val));
  // 星云的方向:点下去立刻按新方向走,不用等重新加载。
  else if (group === 'spin') opts.nebSpin = val === 'ccw' ? -1 : 1;
  else if (group === 'speed' && NEBULA_SPEEDS.includes(Number(val))) opts.nebSpeed = Number(val);
  else if (group === 'rotate') {
    if (mode === 'nebula') opts.nebRotate = val === 'on';
    else shape.autoRotate = val === 'on';
  }
  else if (group === 'persp') {
    shape.perspective = val === 'strong' ? 'strong' : 'soft';
    currentView().setZoom(PERSP_DIST[shape.perspective]);
  } else return;
  if (mode === 'brain') {
    brainOptsTouched = true;
    applyBrainOpts();
    writeJSON(BRAIN_OPT_KEY, brainOpts);
    paintOpts();
    return;
  }
  applyOpts();
});

/* ───────────────────────── 数据 ───────────────────────── */

let allNodes = [];
let allLinks = [];
let lastNodes = [];
let lastLinks = [];
let dataVersion = 0;
const seenVersion = new WeakMap();
let lastKey = null;
let minT = 0;
let maxT = 0;
let playing = 0;

/** 只在数据真的变了才把几何算进某个渲染器(3D 建点很贵,回放时别每帧重算)。 */
function syncData(view) {
  if (seenVersion.get(view) === dataVersion) return;
  view.setData(lastNodes, lastLinks, allNodes.length);
  view.select(selectedId);
  seenVersion.set(view, dataVersion);
}

function fmtDate(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function showCard(node, cx, cy, pinned = false) {
  if (!node) {
    if (!pinned) cardEl.classList.remove('on');
    return;
  }
  const degree = lastLinks.filter((l) => l.source === node.id || l.target === node.id).length;
  const statusText = node.status === 'dormant' ? '休眠' : node.status === 'superseded' ? '已被取代' : '活跃';
  cardEl.innerHTML =
    `<div>${escapeHtml(node.content ?? '')}</div>` +
    `<div class="meta">` +
    `<span class="type">${TYPE_LABEL[node.type] ?? node.type ?? '记忆'}</span>` +
    `<span>${statusText}</span>` +
    `<span>置信 ${Math.round((node.confidence ?? 0) * 100)}%</span>` +
    `<span>${degree} 条联想</span>` +
    `<span>${fmtDate(node.createdAt)}</span>` +
    `</div>`;
  cardEl.classList.add('on');
  if (cx != null && cy != null) {
    const pad = 16;
    const rect = cardEl.getBoundingClientRect();
    let x = cx + pad;
    let y = cy + pad;
    if (x + rect.width > window.innerWidth - 12) x = cx - rect.width - pad;
    if (y + rect.height > window.innerHeight - 12) y = cy - rect.height - pad;
    cardEl.style.left = `${Math.max(8, x)}px`;
    cardEl.style.top = `${Math.max(8, y)}px`;
  } else {
    cardEl.style.left = '24px';
    cardEl.style.top = '70px';
  }
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

/** 图例最多显示几类;17 个源全铺开会挤满一整行。 */
const LEGEND_MAX = 7;

function renderLegend(nodes) {
  const counts = new Map();
  for (const n of nodes) counts.set(n.type, (counts.get(n.type) ?? 0) + 1);
  const sorted = [...counts.entries()].sort((a, b) => b[1] - a[1]);
  const shown = sorted.slice(0, LEGEND_MAX);
  const rest = sorted.slice(LEGEND_MAX);
  const restCount = rest.reduce((sum, [, c]) => sum + c, 0);
  legendEl.innerHTML =
    shown
      .map(([type, c]) => {
        const rgb = TYPE_COLOR[type] ?? [214, 232, 255];
        return `<span><i style="background:rgb(${rgb.join(',')})"></i>${TYPE_LABEL[type] ?? type} ${c}</span>`;
      })
      .join('') +
    (rest.length > 0
      ? `<span title="${escapeHtml(rest.map(([t]) => TYPE_LABEL[t] ?? t).join('、'))}">其他 ${rest.length} 类 ${restCount}</span>`
      : '');
}

function applyTime(cutoff) {
  const nodes = cutoff < 0 ? [] : allNodes.filter((n) => !cutoff || (n.createdAt ?? 0) <= cutoff);
  // 回放时每帧都会进来,但节点集合只在跨过某条记忆的 createdAt 时才变;
  // 用「条数 + 末位 id」判断是否真的变了(节点已按时间排序)。
  const key = `${nodes.length}|${nodes.length ? nodes[nodes.length - 1].id : ''}`;
  if (key !== lastKey) {
    const keep = new Set(nodes.map(n => n.id));
    const links = allLinks.filter(l => keep.has(l.source) && keep.has(l.target));
    if (selectedId && !keep.has(selectedId)) onSelectNode(null);
    lastKey = key;
    lastNodes = nodes;
    lastLinks = links;
    dataVersion += 1;
    syncData(currentView());
    const selected = currentView().selected;
    showCard(selected, null, null, !!selected);
    renderLegend(nodes);
  }
  subEl.textContent = cutoff < 0 ? '0 条记忆 · 起点' : cutoff
    ? `${nodes.length} 条记忆 · 截至 ${fmtDate(cutoff)}`
    : `${nodes.length} 条记忆 · ${allLinks.length} 条联想`;
  emptyEl.hidden = allNodes.length > 0;
}

function paintSwitch() {
  for (const btn of switchEl.querySelectorAll('button')) {
    btn.classList.toggle('on', btn.dataset.source === source);
  }
}

async function load() {
  let data;
  try {
    const url = source === null ? './data' : `./data?source=${encodeURIComponent(source)}`;
    const res = await fetch(url, { headers: { accept: 'application/json' } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    data = await res.json();
  } catch (err) {
    subEl.textContent = `读取失败:${err instanceof Error ? err.message : String(err)}`;
    emptyEl.hidden = false;
    return;
  }
  // 服务端可能回落到默认源(非法参数),以响应里的 meta.source 为准
  if (data.meta?.source) source = data.meta.source;
  paintSwitch();
  // 配置里的默认值只在用户没手动动过时生效:切过视图 / 转过相机 / URL 指定过,都以用户为准。
  const m = data.meta ?? {};
  const qsp = new URLSearchParams(location.search);
  if (!storedMode() && !qsp.get('view') && VIEWS.includes(m.view)) {
    setMode(m.view, { persist: false });
  }
  if (typeof m.fissure === 'boolean') {
    view3d.setFissure(m.fissure);
    viewBrain.setFissure(m.fissure);
  }
  if (!brainOptsTouched) {
    if (Number.isFinite(m.depth)) brainOpts.depth = clampDepth(m.depth);
    if (typeof m.autoRotate === 'boolean') brainOpts.autoRotate = m.autoRotate;
    if (m.perspective === 'soft' || m.perspective === 'strong') brainOpts.perspective = m.perspective;
    applyBrainOpts(!brainCam);
    paintOpts();
  }
  if (!optsTouched) {
    if (Number.isFinite(m.depth)) opts.depth = clampDepth(m.depth);
    if (typeof m.autoRotate === 'boolean') opts.autoRotate = m.autoRotate;
    if (m.perspective === 'soft' || m.perspective === 'strong') opts.perspective = m.perspective;
    applyOpts({ persist: false, zoom: !camTouched });
  } else {
    paintOpts();
    // 用户动过 3D 参数不代表动过星云的自转:这条永远按当前值落到渲染器上。
    applyNebulaOpts();
  }
  const [title, body] = EMPTY_TEXT[source] ?? EMPTY_TEXT.consolidated;
  emptyTitleEl.textContent = title;
  emptyBodyEl.innerHTML = body;
  stopPlay();
  timeEl.value = '1000';
  timeLabelEl.textContent = '全部';
  allNodes = (data.nodes ?? []).slice().sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0));
  allLinks = data.links ?? [];
  lastKey = null;
  selectedId = null;
  for (const view of Object.values(views)) view.select(null);
  const times = allNodes.map((n) => n.createdAt ?? 0).filter((t) => t > 0);
  minT = times.length ? Math.min(...times) : 0;
  maxT = times.length ? Math.max(...times) : 0;
  timeEl.disabled = !times.length || maxT === minT;
  applyTime(0);
  currentView().start();
}

switchEl.addEventListener('click', (ev) => {
  const btn = ev.target.closest('button');
  if (!btn || btn.dataset.source === source) return;
  source = btn.dataset.source;
  paintSwitch();
  subEl.textContent = '正在读取…';
  for (const view of Object.values(views)) view.setQuery('');
  qEl.value = '';
  load();
});

qEl.addEventListener('input', () => {
  for (const view of Object.values(views)) view.setQuery(qEl.value);
});

timeEl.addEventListener('input', () => {
  stopPlay();
  const ratio = Number(timeEl.value) / 1000;
  seek(ratio);
});

function seek(ratio) {
  const cutoff = ratio === 0 ? -1 : ratio >= 1 ? 0 : minT + (maxT - minT) * ratio;
  timeLabelEl.textContent = cutoff < 0 ? '起点' : cutoff ? fmtDate(cutoff) : '全部';
  applyTime(cutoff);
}

function stopPlay() {
  if (playing) cancelAnimationFrame(playing);
  playing = 0;
  playEl.textContent = '▶ 回放';
}

playEl.addEventListener('click', () => {
  if (playing) {
    stopPlay();
    return;
  }
  if (maxT === minT) return;
  playEl.textContent = '⏸ 暂停';
  const start = performance.now();
  const duration = 9000;
  timeEl.value = '0';
  seek(0);
  const step = () => {
    // 给空白起点和最初几条记忆留出观察时间。只调整播放速度，仍按原始时间筛选。
    const elapsed = performance.now() - start;
    const t = Math.min(1, Math.max(0, (elapsed - 300) / (duration - 300))) ** 2;
    const progress = Math.floor(t * 1000);
    timeEl.value = String(progress);
    seek(progress / 1000);
    if (t < 1) playing = requestAnimationFrame(step);
    else stopPlay();
  };
  playing = requestAnimationFrame(step);
});

window.addEventListener('resize', () => {
  currentView().resize();
});

/* ───────────────────────── 启动 ───────────────────────── */

const qs = new URLSearchParams(location.search);
const qView = qs.get('view');
const qDepth = Number(qs.get('depth'));
const qDist = Number(qs.get('dist'));
const qYaw = Number(qs.get('yaw'));
const qPitch = Number(qs.get('pitch'));

const brainCam = readJSON(BRAIN_CAM_KEY);
const savedBrainOpts = storedOpts(BRAIN_OPT_KEY);
if (savedBrainOpts) {
  Object.assign(brainOpts, savedBrainOpts);
  brainOptsTouched = true;
}
applyBrainOpts(!brainCam && brainOptsTouched);
if (brainCam && Number.isFinite(brainCam.yaw) && Number.isFinite(brainCam.pitch)) {
  viewBrain.setCamera(brainCam.yaw, brainCam.pitch);
}
if (Number.isFinite(brainCam?.dist)) viewBrain.setZoom(brainCam.dist);

const cam = readJSON(CAM_KEY);
// 用户自己调过相机(存过角度,或 URL 指定过参数)→ 配置里的相机默认值不再覆盖
const camTouched = !!cam || ['yaw', 'pitch', 'dist'].some((k) => qs.has(k));
if (cam && Number.isFinite(cam.yaw) && Number.isFinite(cam.pitch)) view3d.setCamera(cam.yaw, cam.pitch);
if (cam && Number.isFinite(cam.dist)) view3d.setZoom(cam.dist);
// URL 里的角度用「度」写(yaw=-28&pitch=14),和人说话一致;内部是弧度。
const DEG = Math.PI / 180;
if (qs.has('yaw') && Number.isFinite(qYaw)) {
  view3d.setCamera(qYaw * DEG, (qs.has('pitch') && Number.isFinite(qPitch) ? qPitch : view3d.pitch / DEG) * DEG);
}
if (Number.isFinite(qDist) && qs.has('dist')) view3d.setZoom(qDist);
// 造型参数:存的 < URL 显式指定的;两者都没有时,交给 load() 里的配置默认值。
const savedOpts = storedOpts();
if (savedOpts) {
  Object.assign(opts, savedOpts);
  optsTouched = true;
}
if (Number.isFinite(qDepth) && qs.has('depth')) {
  opts.depth = clampDepth(qDepth);
  optsTouched = true;
}
const qRotate = qs.get('rotate');
if (qRotate === 'on' || qRotate === 'off') {
  opts.autoRotate = qRotate === 'on';
  optsTouched = true;
}
// 星云的闲置自转:默认由 OPT_DEFAULT 决定(开着),存的 / URL 显式指定的一律优先。
if (qs.get('opts') === 'open') optsOpen = true;
const savedNebOpts = storedNebOpts();
if (savedNebOpts) Object.assign(opts, savedNebOpts);
const qNebSpeed = Number(qs.get('nebSpeed'));
if (NEBULA_SPEEDS.includes(qNebSpeed)) opts.nebSpeed = qNebSpeed;
const qNebRotate = qs.get('nebRotate');
if (qNebRotate === 'on' || qNebRotate === 'off') opts.nebRotate = qNebRotate === 'on';
// 方向也能从 URL 定:?nebSpin=ccw / cw —— 出对照截图时最省事。
const qNebSpin = qs.get('nebSpin');
if (qNebSpin === 'ccw' || qNebSpin === 'cw') opts.nebSpin = qNebSpin === 'ccw' ? -1 : 1;
const qPersp = qs.get('persp');
if (qPersp === 'soft' || qPersp === 'strong') {
  opts.perspective = qPersp;
  optsTouched = true;
}
applyOpts({ persist: false, zoom: optsTouched && !camTouched });

// 星云相机:存的 < URL 显式指定的(角度同样用「度」写,yaw=32&tilt=72)
const nebCam = readJSON(NEB_CAM_KEY);
if (nebCam && Number.isFinite(nebCam.yaw) && Number.isFinite(nebCam.tilt)) {
  viewNebula.setCamera(nebCam.yaw, nebCam.tilt);
}
if (nebCam && Number.isFinite(nebCam.dist)) viewNebula.setZoom(nebCam.dist);
const qNyaw = Number(qs.get('nebYaw'));
const qNtilt = Number(qs.get('nebTilt'));
if (qs.has('nebYaw') && Number.isFinite(qNyaw)) {
  viewNebula.setCamera(qNyaw * DEG, (qs.has('nebTilt') && Number.isFinite(qNtilt) ? qNtilt : viewNebula.tilt / DEG) * DEG);
}
const qNdist = Number(qs.get('nebDist'));
if (qs.has('nebDist') && Number.isFinite(qNdist)) viewNebula.setZoom(qNdist);

mode = VIEWS.includes(qView) ? qView : storedMode() ?? '2d';
if (mode !== '2d') {
  const initial = currentView();
  initial.canvas.hidden = false;
  initial.canvas.style.opacity = '1';
  if (is3d(mode)) initial.setMorph(1);
  initial.start();
  view2d.stop();
}
paintMode();
load();
