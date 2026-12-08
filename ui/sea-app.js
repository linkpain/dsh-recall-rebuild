/**
 * 记忆识海 · 页面装配(零依赖)。
 *
 * 只做五件事:取数据 → 交给渲染器 → 悬停卡片 / 搜索 / 时间轴回放 → 三态切换。
 * 渲染与几何全在 sea-view.js / sea-view3d.js / sea-view-nebula.js / sea-core.js,
 * 这里不碰像素。
 *
 * 三态的关系:2D 与 3D 共享同一份 (u,v),所以能 morph 成一个连续动画;
 * 星云是**独立的一套盘面投影**(密度波轨道 + 倾角 + 视距),拿不到 (u,v),
 * 只能和另外两态交叉淡入淡出 —— 这也正是它存在的意义:换一种完全不同的看记忆的方式。
 */
import { SeaView, TYPE_LABEL, TYPE_COLOR } from './sea-view.js';
import { SeaView3D, MORPH_MS } from './sea-view3d.js';
import { SeaViewNebula, NEBULA_FADE_MS, NEBULA_BUILD } from './sea-view-nebula.js';

const canvas2d = document.getElementById('sea');
const canvas3d = document.getElementById('sea3d');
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

const MODE_KEY = 'sea.mode';
const CAM_KEY = 'sea.cam3d';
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
const OPT_DEFAULT = { depth: 0.6, autoRotate: false, perspective: 'soft', nebRotate: true, nebSpin: -1 };

// 首屏不指定 source,由服务端默认值决定(配置里改默认,面板自动跟随);
// 用户点了切换按钮之后才显式带上 ?source=。
let source = null;

/* ───────────────────────── 渲染器 ───────────────────────── */

let mode = '2d';
let selectedId = null;
let opts = { ...OPT_DEFAULT };
/** 用户手动改过参数(存过 / URL 指定过)→ 配置里的默认值不再覆盖。 */
let optsTouched = false;
let optsOpen = false;
let morphRaf = 0;
let fadeTimer = 0;

const view2d = new SeaView(canvas2d, {
  onHover: (node, cx, cy) => showCard(node, cx, cy),
  onSelect: onSelectNode,
});

const view3d = new SeaView3D(canvas3d, {
  onHover: (node, cx, cy) => showCard(node, cx, cy),
  onSelect: onSelectNode,
  onCamera: saveCamera,
});

// 星云是第三态:它有自己的盘面投影(密度波轨道 + 倾角),和 2D/3D 共享的 (u,v)
// 不是一套坐标,所以**不参与 morph** —— 切换只能是交叉淡入淡出。
const viewNebula = new SeaViewNebula(canvasNebula, {
  onHover: (node, cx, cy) => showCard(node, cx, cy),
  onSelect: onSelectNode,
  onCamera: saveNebulaCamera,
});

// 拖动结束后不会走 onCamera(只有自转/滚轮会),这里补一次落盘
canvas3d.addEventListener('pointerup', () => saveCamera(view3d.cameraState()));
canvas3d.addEventListener('pointercancel', () => saveCamera(view3d.cameraState()));

function currentView() {
  return mode === '3d' ? view3d : mode === 'nebula' ? viewNebula : view2d;
}

/** 选中态要同步给另外两个渲染器,切过去时不会丢。 */
function otherViews() {
  return [view2d, view3d, viewNebula].filter((v) => v !== currentView());
}

function saveNebulaCamera(cam) {
  if (!cam || !Number.isFinite(cam.dist)) return;
  writeJSON(NEB_CAM_KEY, { yaw: cam.yaw, tilt: cam.tilt, dist: cam.dist });
}

function onSelectNode(node) {
  selectedId = node ? node.id : null;
  showCard(node, null, null, !!node);
  // 其余渲染器同步选中态,切过去时不会丢
  for (const v of otherViews()) v.select(selectedId);
}

/* ───────────────────────── 2D / 3D 切换 ───────────────────────── */

function storedMode() {
  try {
    const v = localStorage.getItem(MODE_KEY);
    return v === '2d' || v === '3d' || v === 'nebula' ? v : null;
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

function saveCamera(cam) {
  if (!cam) return;
  writeJSON(CAM_KEY, { yaw: cam.yaw, pitch: cam.pitch, dist: cam.dist });
  // 渲染器会因为「用户一拖动」自行关掉自转;以它为准,否则刷新后开关和画面不一致。
  if (view3d.autoRotate !== opts.autoRotate) {
    opts.autoRotate = view3d.autoRotate;
    writeJSON(OPT_KEY, opts);
    paintOpts();
  }
}

function paintMode() {
  document.body.classList.toggle('mode-3d', mode === '3d');
  document.body.classList.toggle('mode-nebula', mode === 'nebula');
  for (const btn of modeEl.querySelectorAll('button[data-view]')) {
    btn.classList.toggle('on', btn.dataset.view === mode);
  }
  paintOpts();
}

/* ───────────────────────── 3D 造型参数 ───────────────────────── */

function clampDepth(d) {
  return Math.max(0.3, Math.min(0.9, d));
}

function storedOpts() {
  const v = readJSON(OPT_KEY);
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
  return Object.keys(out).length ? out : null;
}

function paintOpts() {
  // 星云没有厚度和透视,只有自转 —— 但 2D 连自转都没有,所以齿轮只在 3D / 星云出现。
  const visible = optsOpen && (mode === '3d' || mode === 'nebula');
  optsEl.classList.toggle('on', visible);
  optToggleEl.classList.toggle('on', visible);
  // 不适用的行直接藏起来:留着只会让人以为「点了没反应」。
  const rows = mode === 'nebula' ? ['spin', 'autoRotate'] : ['depth', 'autoRotate', 'persp'];
  for (const row of optsEl.querySelectorAll('.row[data-row]')) {
    row.hidden = !rows.includes(row.dataset.row);
  }
  for (const btn of optsEl.querySelectorAll('button[data-val]')) {
    const group = btn.closest('.seg')?.dataset.opt;
    let on = false;
    if (group === 'depth') on = Math.abs(Number(btn.dataset.val) - opts.depth) < 0.001;
    else if (group === 'rotate') on = (btn.dataset.val === 'on') === (mode === 'nebula' ? opts.nebRotate : opts.autoRotate);
    // 按钮标签就是用户的语言:ccw 亮 ⇔ 屏幕上转的是逆时针那一边(spin = -1)。
    else if (group === 'spin') on = btn.dataset.val === (opts.nebSpin < 0 ? 'ccw' : 'cw');
    else if (group === 'persp') on = btn.dataset.val === opts.perspective;
    btn.classList.toggle('on', on);
  }
  // 建置戳只在星云态露出来:它唯一的作用是回答「这个标签页跑的是哪一版渲染代码」。
  // 老标签页会一直跑内存里的旧模块,看不到这行字就等于「你还没加载到新代码」。
  if (buildStampEl) {
    buildStampEl.hidden = mode !== 'nebula';
    const v = buildStampEl.querySelector('span');
    if (v && v.textContent !== NEBULA_BUILD) v.textContent = NEBULA_BUILD;
  }
}

/**
 * 把参数落到渲染器上。
 * zoom 默认不动视距:用户可能自己滚轮调过,改厚度不该把视角拉回默认。
 */
function applyOpts({ persist = true, zoom = false } = {}) {
  view3d.setDepth(opts.depth);
  view3d.setAutoRotate(opts.autoRotate);
  viewNebula.setAutoRotate(opts.nebRotate);
  viewNebula.setSpin(opts.nebSpin);
  if (zoom) view3d.setZoom(PERSP_DIST[opts.perspective] ?? PERSP_DIST.soft);
  paintOpts();
  if (persist) {
    writeJSON(OPT_KEY, opts);
    writeJSON(NEB_OPT_KEY, { autoRotate: opts.nebRotate, spin: opts.nebSpin < 0 ? 'ccw' : 'cw' });
    optsTouched = true;
  }
}

/** morph 补间:0 = 完全 2D 投影,1 = 完全 3D。 */
function tweenMorph(from, to, ms, done) {
  if (morphRaf) cancelAnimationFrame(morphRaf);
  const start = performance.now();
  const step = () => {
    const t = Math.min(1, (performance.now() - start) / ms);
    const e = t < 0.5 ? 2 * t * t : 1 - ((-2 * t + 2) ** 2) / 2; // easeInOutQuad
    view3d.setMorph(from + (to - from) * e);
    if (t < 1) morphRaf = requestAnimationFrame(step);
    else {
      morphRaf = 0;
      done?.();
    }
  };
  morphRaf = requestAnimationFrame(step);
}

/** 淡入淡出:三态共用一张画布,所以过渡只管自己那张。 */
function fadeCanvas(canvas, opacity, ms, done) {
  if (fadeTimer) clearTimeout(fadeTimer);
  canvas.style.transition = `opacity ${ms}ms ease`;
  canvas.style.opacity = String(opacity);
  fadeTimer = window.setTimeout(() => {
    fadeTimer = 0;
    done?.();
  }, ms + 30);
}

/** 把某一态的画布亮起来,并把它的数据/查询/选中补齐。 */
function showNebula() {
  canvasNebula.hidden = false;
  canvasNebula.style.transition = 'none';
  canvasNebula.style.opacity = '0';
  viewNebula.resize();
  syncData(viewNebula);
  viewNebula.setQuery(qEl.value);
  viewNebula.select(selectedId);
  viewNebula.start();
  void canvasNebula.offsetWidth; // 让 opacity:0 先落地,否则过渡不生效
  fadeCanvas(canvasNebula, 1, NEBULA_FADE_MS);
}

function hideNebula() {
  if (canvasNebula.hidden) return;
  fadeCanvas(canvasNebula, 0, Math.min(NEBULA_FADE_MS, 260), () => {
    canvasNebula.hidden = true;
    viewNebula.stop();
  });
}

/** 把当前模式对应的渲染器拉起来、其余收掉。 */
function activateView() {
  if (mode === 'nebula') {
    // 星云不参与 morph:它的盘面投影和 (u,v) 无关,硬插值只会得到一团乱连线。
    hide3d();
    view2d.stop();
    showNebula();
    return;
  }
  hideNebula();
  if (mode === '3d') {
    canvas3d.hidden = false;
    canvas3d.style.transition = 'none';
    canvas3d.style.opacity = '0';
    view3d.resize();
    syncData(view3d);
    view3d.setQuery(qEl.value);
    view3d.select(selectedId);
    view3d.setMorph(0);
    view3d.start();
    void canvas3d.offsetWidth; // 让 opacity:0 先落地,否则过渡不生效
    fadeCanvas(canvas3d, 1, FADE_MS);
    tweenMorph(0, 1, MORPH_MS, () => view2d.stop());
    return;
  }
  view2d.resize();
  syncData(view2d);
  view2d.setQuery(qEl.value);
  view2d.select(selectedId);
  view2d.start();
  hide3d();
}

function hide3d() {
  if (canvas3d.hidden) return;
  tweenMorph(view3d.morph, 0, Math.min(MORPH_MS, 220));
  fadeCanvas(canvas3d, 0, FADE_MS, () => {
    canvas3d.hidden = true;
    view3d.stop();
  });
}

function setMode(next, { persist = true } = {}) {
  if (next !== '2d' && next !== '3d' && next !== 'nebula') return;
  if (next === mode) {
    paintMode();
    return;
  }
  mode = next;
  if (persist) {
    try {
      localStorage.setItem(MODE_KEY, mode);
    } catch {
      /* 忽略 */
    }
  }
  paintMode();
  activateView();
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
  view3d.resetCamera();
  saveCamera(view3d.cameraState());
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
  if (group === 'depth') opts.depth = clampDepth(Number(val));
  // 「闲置自转」这一行在 3D 和星云里是同一个按钮、两份状态:各记各的,别互相改。
  // 星云的方向:点下去立刻按新方向走,不用等重新加载。
  else if (group === 'spin') opts.nebSpin = val === 'ccw' ? -1 : 1;
  else if (group === 'rotate') {
    if (mode === 'nebula') opts.nebRotate = val === 'on';
    else opts.autoRotate = val === 'on';
  }
  else if (group === 'persp') {
    opts.perspective = val === 'strong' ? 'strong' : 'soft';
    view3d.setZoom(PERSP_DIST[opts.perspective]);
  } else return;
  applyOpts();
});

/* ───────────────────────── 数据 ───────────────────────── */

let allNodes = [];
let allLinks = [];
let lastNodes = [];
let lastLinks = [];
let dataVersion = 0;
const seenVersion = { '2d': -1, '3d': -1, nebula: -1 };
let lastKey = null;
let minT = 0;
let maxT = 0;
let playing = 0;

/** 只在数据真的变了才把几何算进某个渲染器(3D 建点很贵,回放时别每帧重算)。 */
function syncData(view) {
  const key = view === view3d ? '3d' : view === viewNebula ? 'nebula' : '2d';
  if (seenVersion[key] === dataVersion) return;
  view.setData(lastNodes, lastLinks);
  seenVersion[key] = dataVersion;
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
  const degree = allLinks.filter((l) => l.source === node.id || l.target === node.id).length;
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
  const nodes = allNodes.filter((n) => !cutoff || (n.createdAt ?? 0) <= cutoff);
  const keep = new Set(nodes.map((n) => n.id));
  const links = allLinks.filter((l) => keep.has(l.source) && keep.has(l.target));
  // 回放时每帧都会进来,但节点集合只在跨过某条记忆的 createdAt 时才变;
  // 用「条数 + 末位 id」判断是否真的变了(节点已按时间排序)。
  const key = `${nodes.length}|${nodes.length ? nodes[nodes.length - 1].id : ''}`;
  if (key !== lastKey) {
    lastKey = key;
    lastNodes = nodes;
    lastLinks = links;
    dataVersion += 1;
    syncData(currentView());
  }
  renderLegend(nodes);
  subEl.textContent = cutoff
    ? `${nodes.length} 条记忆 · 截至 ${fmtDate(cutoff)}`
    : `${nodes.length} 条记忆 · ${allLinks.length} 条联想`;
  emptyEl.hidden = nodes.length > 0;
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
  if (typeof m.fissure === 'boolean') view3d.setFissure(m.fissure);
  if (!optsTouched) {
    if (Number.isFinite(m.depth)) opts.depth = clampDepth(m.depth);
    if (typeof m.autoRotate === 'boolean') opts.autoRotate = m.autoRotate;
    if (m.perspective === 'soft' || m.perspective === 'strong') opts.perspective = m.perspective;
    applyOpts({ persist: false, zoom: !camTouched });
  } else {
    paintOpts();
    // 用户动过 3D 参数不代表动过星云的自转:这条永远按当前值落到渲染器上。
    viewNebula.setAutoRotate(opts.nebRotate);
    viewNebula.setSpin(opts.nebSpin);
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
  view2d.select(null);
  view3d.select(null);
  viewNebula.select(null);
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
  view2d.setQuery('');
  view3d.setQuery('');
  viewNebula.setQuery('');
  qEl.value = '';
  load();
});

qEl.addEventListener('input', () => {
  view2d.setQuery(qEl.value);
  view3d.setQuery(qEl.value);
  viewNebula.setQuery(qEl.value);
});

timeEl.addEventListener('input', () => {
  stopPlay();
  const ratio = Number(timeEl.value) / 1000;
  if (ratio >= 0.999) {
    timeLabelEl.textContent = '全部';
    applyTime(0);
    return;
  }
  const cutoff = minT + (maxT - minT) * ratio;
  timeLabelEl.textContent = fmtDate(cutoff);
  applyTime(cutoff);
});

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
  const step = () => {
    const t = Math.min(1, (performance.now() - start) / duration);
    timeEl.value = String(Math.round(t * 1000));
    const cutoff = minT + (maxT - minT) * t;
    timeLabelEl.textContent = t >= 1 ? '全部' : fmtDate(cutoff);
    applyTime(t >= 1 ? 0 : cutoff);
    if (t < 1) playing = requestAnimationFrame(step);
    else stopPlay();
  };
  playing = requestAnimationFrame(step);
});

window.addEventListener('resize', () => {
  view2d.resize();
  view3d.resize();
  viewNebula.resize();
});

/* ───────────────────────── 启动 ───────────────────────── */

const qs = new URLSearchParams(location.search);
const qView = qs.get('view');
const qDepth = Number(qs.get('depth'));
const qDist = Number(qs.get('dist'));
const qYaw = Number(qs.get('yaw'));
const qPitch = Number(qs.get('pitch'));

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
if (savedNebOpts) {
  if (typeof savedNebOpts.nebRotate === 'boolean') opts.nebRotate = savedNebOpts.nebRotate;
  if (Number.isFinite(savedNebOpts.nebSpin)) opts.nebSpin = savedNebOpts.nebSpin;
}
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

const VIEWS = ['2d', '3d', 'nebula'];
setMode(VIEWS.includes(qView) ? qView : storedMode() ?? '2d', { persist: false });
if (mode === '3d') {
  // 首屏直接进 3D:不走淡入,免得闪一下
  canvas3d.hidden = false;
  canvas3d.style.opacity = '1';
  view3d.setMorph(1);
  view3d.start();
  view2d.stop();
} else if (mode === 'nebula') {
  // 星云首屏同理:直接亮,不淡入
  canvasNebula.hidden = false;
  canvasNebula.style.opacity = '1';
  viewNebula.start();
  view2d.stop();
}
paintMode();
load();
