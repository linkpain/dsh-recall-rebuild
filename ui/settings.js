/**
 * 设置页渲染器(零依赖 ES 模块)。
 *
 * 字段清单不从这份代码里写死 —— 服务端 /settings/data 把「有哪些字段、允许范围、
 * 当前值、是否被覆盖」一起返回,前端只负责画出来。字段加一个,这里不用改。
 *
 * 保存语义:页面收集**发生变化的**字段(POST /settings/save),服务端把它们并进
 * 覆盖层文件;点「撤销到宿主配置」则把这些字段从覆盖层删掉。
 */

const GROUP_TITLE = {
  'group-preview': key => key === 'observability.previewText',
  'group-rebuild': (key) => key.startsWith('rebuild.') || key.startsWith('inject.'),
  'group-consolidate': (key) => key.startsWith('consolidate.'),
  'group-sea': (key) => key.startsWith('sea.'),
};

const STAT_LABEL = {
  rounds: '总轮次',
  hits: '有命中',
  rebuilt: '重建成功',
  injected: '注入成功',
  replaced: '替换注入',
  truncated: '被截断',
  partial: '半截保留',
  errors: '出错',
};

/** 当前页面上每个字段的初始值,用来判断「用户改没改」。 */
let baseline = new Map();
/** 字段元数据,key → field。 */
let fields = new Map();
let dirty = false;

const $ = (id) => document.getElementById(id);

function el(tag, props) {
  const node = document.createElement(tag);
  if (props) for (const [k, v] of Object.entries(props)) {
    if (k === 'text') node.textContent = v;
    else if (k === 'class') node.className = v;
    else node.setAttribute(k, v);
  }
  return node;
}

function setMsg(text, kind) {
  const msg = $('msg');
  msg.textContent = text || '';
  msg.className = 'msg' + (kind ? ' ' + kind : '');
}

function markDirty() {
  dirty = true;
  $('save').disabled = false;
  setMsg('有未保存的改动');
}

/* ───────────────────────── 控件 ───────────────────────── */

function makeToggle(field) {
  const btn = el('button', { class: 'sw', type: 'button', role: 'switch' });
  const value = Boolean(field.value);
  btn.setAttribute('aria-checked', String(value));
  btn.addEventListener('click', () => {
    const next = btn.getAttribute('aria-checked') !== 'true';
    btn.setAttribute('aria-checked', String(next));
    field.value = next;
    markDirty();
  });
  return btn;
}

function makeNumber(field) {
  const wrap = el('div');
  const input = el('input', { type: 'number' });
  input.value = String(field.value ?? field.base ?? '');
  if (field.min !== null && field.min !== undefined) input.min = String(field.min);
  if (field.max !== null && field.max !== undefined) input.max = String(field.max);
  if (field.step) input.step = String(field.step);
  input.addEventListener('input', () => {
    const n = Number(input.value);
    // 越界不拦输入(拦了打不出中间态),只标红:保存时服务端还会再校验一次。
    const bad = input.value === '' || !Number.isFinite(n) ||
      (field.min !== null && n < field.min) || (field.max !== null && n > field.max);
    input.style.borderColor = bad ? 'rgba(255,120,120,0.7)' : '';
    if (!bad) {
      field.value = n;
      markDirty();
    }
  });
  wrap.appendChild(input);
  if (field.unit) {
    const unit = el('span', { class: 'unit', text: field.unit });
    wrap.appendChild(unit);
  }
  return wrap;
}

function makeSelect(field) {
  const sel = el('select');
  for (const choice of field.choices || []) {
    const opt = el('option', { value: choice.value, text: choice.label });
    if (choice.value === field.value) opt.selected = true;
    sel.appendChild(opt);
  }
  sel.addEventListener('change', () => {
    field.value = sel.value;
    markDirty();
  });
  return sel;
}

function makeRow(field) {
  const row = el('div', { class: 'row' + (field.overridden ? ' overridden' : '') });
  const txt = el('div', { class: 'txt' });
  txt.appendChild(el('b', { text: field.label }));
  // 「默认」只在被覆盖过时才有意义:否则当前值就是默认值,重复显示是噪音。
  const hint = field.overridden && field.base !== field.value
    ? field.hint + '(宿主配置:' + formatValue(field, field.base) + ')'
    : field.hint;
  txt.appendChild(el('span', { text: hint }));
  const ctl = el('div', { class: 'ctl' });
  ctl.appendChild(
    field.kind === 'boolean' ? makeToggle(field)
      : field.kind === 'enum' ? makeSelect(field)
        : makeNumber(field),
  );
  row.appendChild(txt);
  row.appendChild(ctl);
  return row;
}

function formatValue(field, value) {
  if (value === null || value === undefined) return '—';
  if (field.kind === 'boolean') return value ? '开' : '关';
  if (field.kind === 'enum') {
    const hit = (field.choices || []).find((c) => c.value === value);
    return hit ? hit.label : String(value);
  }
  return String(value) + (field.unit || '');
}

/* ───────────────────────── 渲染 ───────────────────────── */

/**
 * 合并「本次进程」与「落盘累计」两份统计。
 *
 * 为什么要合:live 是内存计数,DSH 重启即归零;persisted 是 stats.json 里的跨进程累计,
 * 但每 30s 才写一次。单看任何一个都会骗人 —— 只看 live 会显示「从来没工作过」,
 * 只看 persisted 会显示「这一轮没发生」。
 *
 * 规则:数字取两者较大值(两份都是真值,只是时间窗不同),时间戳取较新的那个。
 * 这是下界而不是猜测:多算的部分只可能是这个进程刚跑、文件还没来得及写的那几轮。
 */
function mergeStats(live, persisted) {
  if (!persisted || typeof persisted !== 'object') return { merged: live || {}, fromFile: false };
  const merged = { ...(live || {}) };
  for (const key of Object.keys(STAT_LABEL)) {
    const a = Number((live || {})[key]) || 0;
    const b = Number(persisted[key]) || 0;
    merged[key] = Math.max(a, b);
  }
  const lt = [live && live.lastRoundAt, persisted.lastRoundAt]
    .filter((s) => typeof s === 'string' && s)
    .sort()
    .pop();
  merged.lastRoundAt = lt || '';
  return { merged, fromFile: true };
}

function renderStats(live, persisted) {
  const host = $('stats');
  host.textContent = '';
  const { merged: stats, fromFile } = mergeStats(live, persisted);
  const src = $('statsSrc');
  if (src) {
    src.textContent = fromFile
      ? '累计 · 重启不归零(落盘每 30s 一次)'
      : '本次运行 · 读不到历史统计文件';
  }
  const entries = Object.keys(STAT_LABEL)
    .filter((k) => typeof stats[k] === 'number' || k === 'lastRoundAt')
    .map((k) => [STAT_LABEL[k], k === 'lastRoundAt' ? (stats[k] || '—') : String(stats[k])]);
  if (entries.length === 0) {
    host.appendChild(el('div', { class: 'empty', text: '还没有跑过一轮。' }));
    return;
  }
  for (const [label, value] of entries) {
    const cell = el('div', { class: 'stat' });
    cell.appendChild(el('b', { text: value }));
    cell.appendChild(el('span', { text: label }));
    host.appendChild(cell);
  }
  // 注入率/命中率比绝对数更能说明「有没有在工作」。
  const rounds = Number(stats.rounds) || 0;
  if (rounds > 0) {
    const rates = [
      ['注入率', Math.round((Number(stats.injected) || 0) / rounds * 100) + '%'],
      ['命中率', Math.round((Number(stats.hits) || 0) / rounds * 100) + '%'],
    ];
    for (const [label, value] of rates) {
      const cell = el('div', { class: 'stat' });
      cell.appendChild(el('b', { text: value }));
      cell.appendChild(el('span', { text: label }));
      host.appendChild(cell);
    }
  }
}

function renderFields(list) {
  fields = new Map(list.map((f) => [f.key, f]));
  baseline = new Map(list.map((f) => [f.key, f.value]));
  for (const groupId of Object.keys(GROUP_TITLE)) {
    const host = $(groupId);
    host.textContent = '';
    const mine = list.filter((f) => GROUP_TITLE[groupId](f.key));
    if (mine.length === 0) {
      host.appendChild(el('div', { class: 'empty', text: '这一组没有可改的项。' }));
      continue;
    }
    for (const field of mine) host.appendChild(makeRow(field));
  }
}

/* ───────────────────────── 保存 ───────────────────────── */

function collectValues() {
  const values = {};
  for (const [key, initial] of baseline) {
    const field = fields.get(key);
    if (!field) continue;
    if (field.value !== initial) values[key] = field.value;
  }
  return values;
}

async function post(payload) {
  const res = await fetch('./save', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
  let body = null;
  try { body = await res.json(); } catch { /* 非 JSON 就当失败 */ }
  if (!res.ok) throw new Error((body && body.error) || ('HTTP ' + res.status));
  return body;
}

async function save() {
  const values = collectValues();
  if (Object.keys(values).length === 0) {
    setMsg('没有改动');
    return;
  }
  $('save').disabled = true;
  try {
    await post({ values });
    dirty = false;
    $('restartNote').hidden = false;
    setMsg('已保存 ' + Object.keys(values).length + ' 项,重启 DSH 后生效', 'ok');
    await load();
    $('restartNote').hidden = false;
  } catch (err) {
    setMsg('保存失败:' + err.message, 'err');
    $('save').disabled = false;
  }
}

async function revert() {
  const keys = [...fields.values()].filter((f) => f.overridden).map((f) => f.key);
  if (keys.length === 0) {
    setMsg('本来就没有覆盖项');
    return;
  }
  try {
    await post({ reset: keys });
    setMsg('已撤销 ' + keys.length + ' 项,重启 DSH 后回到宿主配置', 'ok');
    await load();
    $('restartNote').hidden = false;
  } catch (err) {
    setMsg('撤销失败:' + err.message, 'err');
  }
}

/* ───────────────────────── 启动 ───────────────────────── */

async function fetchData() {
  const res = await fetch('./data', { cache: 'no-store' });
  if (!res.ok) throw new Error('HTTP ' + res.status);
  return res.json();
}

const RECALL_MODE = {
  prefetch: '复用重建结果', inline: '当轮重建', 'raw-prefetch': '原文注入 · 后台重建',
  raw: '原文注入 · 重建已关', fallback: '重建失败 · 回退原文', none: '未注入',
};
const CACHE_STATE = { hit: '缓存命中', miss: '缓存未命中', off: '缓存已关', unused: '未查缓存' };

function renderRecall(data) {
  const box = $('recall');
  box.replaceChildren();
  if (!data) {
    box.append(el('div', {class:'empty', text:'本次启动后还没有回忆记录。发一条消息后再来查看。'}));
    return;
  }
  const generated = data.mode === 'prefetch' || data.mode === 'inline';
  const used = data.candidates.filter(row => row.supplied).length;
  const top = el('div', { class: 'recall-summary' });
  top.append(el('b', {text: RECALL_MODE[data.mode]}),
    el('span', {class: 'cache ' + data.cache, text: CACHE_STATE[data.cache]}),
    el('span', {text: '第 ' + data.round + ' 轮 · ' + new Date(data.ts).toLocaleTimeString() + ' · ' + data.latencyMs + ' ms'}));
  box.append(top);
  const section = (title, text) => {
    const part = el('div', {class:'recall-part'});
    part.append(el('b', {text:title}));
    if (text) part.append(el('div', {class:'recall-body', text}));
    box.append(part);
    return part;
  };
  if (data.query) section('检索问题', data.query);
  if (data.candidates.length) {
    const role = generated ? '提供给重建模型' : '写入原文';
    const group = section('检索来源 · ' + data.candidates.length + ' 条候选，' + used + ' 条' + role);
    const list = el('details');
    const sources = new Map();
    for (const item of data.candidates) sources.set(item.source, (sources.get(item.source) || 0) + 1);
    list.append(el('summary', {text:[...sources].map(([name,n]) => name + ' × ' + n).join('　')}));
    for (const item of data.candidates) {
      const line = el('div', {class:'recall-line'});
      line.append(el('span', {class:item.supplied ? 'used' : '', text:item.supplied ? role : '仅候选'}),
        el('span', {text:item.source + (item.text ? ' · ' + item.text : '')}));
      list.append(line);
    }
    group.append(list);
  }
  const flags = [data.truncated && '已截断', data.partial && '超时保留片段'].filter(Boolean);
  if (data.result) section((generated ? '重建结果' : '本轮注入的原文') +
    (flags.length ? ' · ' + flags.join(' · ') : ''), data.result);
  if (data.reason) section(data.reason);
  if (data.preview !== 'visible') {
    box.append(el('div', {class:'recall-note', text:data.preview === 'private'
      ? 'IM 对话已隐藏问题和记忆正文。'
      : '正文默认隐藏。开启下方「预览回忆正文」并重启后，可查看最近一轮桌面回忆。'}));
  }
}

let readingRecall = false;
async function refreshRecall() {
  if (readingRecall || document.hidden) return;
  readingRecall = true;
  $('refreshRecall').disabled = true;
  try {
    const res = await fetch('./recall', {cache:'no-store', headers:{'X-Recall-Preview':'1'}});
    if (!res.ok) throw Error(String(res.status));
    const data = await res.json();
    if (!document.hidden) renderRecall(data);
  } catch (err) {
    $('recall').replaceChildren(el('div', {class:'empty',text:err.message === '403'
      ? '回忆详情仅在本机 DSH 设置页提供。' : '暂时无法读取回忆详情，请刷新重试。'}));
  } finally {
    $('refreshRecall').disabled = false;
    readingRecall = false;
  }
}
$('refreshRecall').addEventListener('click', () => void refreshRecall());
document.addEventListener('visibilitychange', () => {
  if (document.hidden) $('recall').replaceChildren();
  else void refreshRecall();
});

async function load() {
  void refreshRecall();
  const data = await fetchData();
  renderStats(data.stats || {}, data.persistedStats || null);
  renderFields(data.fields || []);
  if (data.restartRequired) $('restartNote').hidden = false;
}

/**
 * 只刷新统计,不碰表单。
 *
 * 页面是一次性取数的:打开设置页那一刻的计数被冻住,之后哪怕又跑了十轮也还是那串数字 ——
 * 用户看到「全是 0」有一半是这么来的。这里每 15 秒重取一次,但**只重画统计区**:
 * 重画表单会把用户正在改的开关和输入框冲掉。
 */
let statsTimer = null;
async function refreshStats() {
  if (document.hidden) return;
  try {
    const data = await fetchData();
    if (!dirty) renderStats(data.stats || {}, data.persistedStats || null);
    if (!$('recall').querySelector('details[open]')) void refreshRecall();
  } catch {
    /* 统计刷新失败什么都不做:表单还在,不该弹错 */
  }
}
function startStatsTimer() {
  if (statsTimer !== null) return;
  statsTimer = window.setInterval(() => void refreshStats(), 15000);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) void refreshStats();
  });
  window.addEventListener('pagehide', () => {
    if (statsTimer !== null) {
      window.clearInterval(statsTimer);
      statsTimer = null;
    }
  });
}

$('save').addEventListener('click', () => void save());
$('revert').addEventListener('click', () => void revert());
window.addEventListener('beforeunload', (e) => {
  if (!dirty) return;
  e.preventDefault();
  e.returnValue = '';
});

load().then(startStatsTimer).catch((err) => {
  setMsg('读取设置失败:' + err.message, 'err');
  for (const id of Object.keys(GROUP_TITLE)) {
    const host = $(id);
    if (host) {
      host.textContent = '';
      host.appendChild(el('div', { class: 'empty', text: '读取失败。' }));
    }
  }
});
