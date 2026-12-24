/** 数量只控制可见的细节，不在画布上预铺点或轮廓。 */
export function growth(count, start, end) {
  const t = Math.max(0, Math.min(1, (count - start) / (end - start)));
  return t * t * (3 - 2 * t);
}

// 仅索引两端都在当前时间片内的联想。保留全部边供聚焦，概览按权重抽取。
export function connect(view, nodes, links, prev = new Map(view.nodes.map(n => [n.id, n]))) {
  const byId = new Map(nodes.map(n => [n.id, n]));
  const edges = [];
  const now = performance.now();
  const growing = prev.size && nodes.length > prev.size && nodes.length - prev.size <= 32
    && nodes.some(n => prev.has(n.id));
  for (const n of nodes) {
    n.degree = 0;
    n.muted = n.status === 'dormant' || n.status === 'superseded';
    n.birth = prev.get(n.id)?.birth ?? (growing ? now : -1);
  }
  for (const e of links) {
    const a = byId.get(e.source), b = byId.get(e.target);
    if (!a || !b || a === b) continue;
    const w = Math.max(0.15, Math.min(1, e.weight ?? 0.5));
    edges.push({ a, b, w });
    a.degree += w;
    b.degree += w;
  }
  for (const n of nodes) {
    const confidence = Math.min(1, Math.max(0, n.confidence ?? 0.55));
    n.salience = confidence * 0.6 + Math.min(1, Math.log1p(n.degree) / 2.6) * 0.4;
  }
  view.nodes = nodes;
  view.links = edges.sort((a, b) => b.w - a.w);
  view.selected = byId.get(view.selected?.id) ?? null;
  view.hovered = null;
}

export function drawBirths(view, g, now) {
  g.save();
  g.globalCompositeOperation = 'lighter';
  for (const n of view.nodes) {
    if (n.muted || n.birth < 0 || now - n.birth >= 1150) continue;
    const t = (now - n.birth) / 1150;
    const r = (12 + 13 * t) * n.scale;
    g.globalAlpha = (1 - t) ** 2 * 0.68;
    g.drawImage(view.glow, n.x - r, n.y - r, 2 * r, 2 * r);
  }
  g.restore();
}

// 2D 与 3D 共享同一套节点样式。每个节点仅投影一次，连线、聚焦、点击复用坐标。
export function drawNetwork(view, g, project) {
  const { nodes, links, lodLevel = 0 } = view;
  const dense = growth(nodes.length, 20, 520);
  const span = Math.max(1, Math.min(view.w, view.h));
  for (const n of nodes) {
    const p = project(n);
    n.x = p.x;
    n.y = p.y;
    n.scale = p.s;
    n.alpha = (0.28 + 0.72 * p.alpha) * (n.muted ? 0.38 : 1);
  }

  g.save();
  g.globalCompositeOperation = 'lighter';
  const budget = [1600, 600, 240][lodLevel];
  g.strokeStyle = '#89c8ff';
  for (let i = 0; i < Math.min(budget, links.length); i++) {
    const { a, b, w } = links[i];
    const d = Math.hypot(a.x - b.x, a.y - b.y) / span;
    const fade = 1 / (1 + d * d * (3 + 18 * dense));
    g.globalAlpha = (0.1 + 0.29 * w) * (a.alpha + b.alpha) * 0.5 * fade;
    g.lineWidth = 0.52 + w * 0.55;
    g.beginPath();
    g.moveTo(a.x, a.y);
    g.lineTo(b.x, b.y);
    g.stroke();
  }
  const pixelScale = 0.7 + 0.3 * growth(span, 300, 720);
  for (const n of nodes) {
    n.radius = Math.max(0.82, (1.87 - 0.85 * dense + n.salience * 1.16) * n.scale * pixelScale);
    const halo = n.radius * (5.4 + 2.4 * n.salience);
    g.globalAlpha = n.alpha * (0.29 + 0.18 * n.salience);
    g.drawImage(view.glow, n.x - halo, n.y - halo, 2 * halo, 2 * halo);
  }
  // 核心最后以正常混合绘制，避免密集区的叠加光把所有类型冲成白色。
  g.globalCompositeOperation = 'source-over';
  for (const n of nodes) {
    g.globalAlpha = Math.min(1, n.alpha * (1.04 + n.salience * 0.44));
    g.fillStyle = n.color;
    g.beginPath();
    g.arc(n.x, n.y, n.radius, 0, 2 * Math.PI);
    g.fill();
  }
  g.restore();
}
