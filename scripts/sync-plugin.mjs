#!/usr/bin/env node
/**
 * 把本仓库的产物同步到本机 DSH 插件副本,用于在真实 GUI 里验证改动。
 *
 * 为什么需要它:DSH 从 <profile>/node_modules/dsh-recall-rebuild 加载插件,
 * 不重新 npm install 的话它读的是旧副本;直接改仓库源码在面板里看不到效果。
 *
 * 用法:node scripts/sync-plugin.mjs [目标目录]
 *   目标目录缺省取环境变量 DSH_PLUGIN_DIR,再缺省取 Windows 桌面 profile 的默认路径。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const target =
  process.argv[2] ??
  process.env.DSH_PLUGIN_DIR ??
  path.join(process.env.USERPROFILE ?? process.env.HOME ?? '', '.dsh/profiles/desktop/node_modules/dsh-recall-rebuild');

if (!fs.existsSync(target)) {
  console.error('[sync-plugin] 目标不存在:', target);
  process.exit(1);
}

let n = 0;
// 目录整体镜像:产物(dist)与前端资源(ui)
for (const sub of ['ui', 'dist']) {
  const src = path.join(root, sub);
  if (!fs.existsSync(src)) continue;
  const walk = (d, base = '') =>
    fs.readdirSync(d, { withFileTypes: true }).flatMap((e) =>
      e.isDirectory() ? walk(path.join(d, e.name), base + e.name + '/') : [base + e.name],
    );
  for (const rel of walk(src)) {
    const dst = path.join(target, sub, rel);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(path.join(src, rel), dst);
    n++;
  }
}
// 清单类单文件:漏了它们副本会一直显示旧版本号
for (const f of ['package.json', 'dsh.plugin.json', 'cordis.patch.yml', 'README.md', 'LICENSE']) {
  const src = path.join(root, f);
  if (!fs.existsSync(src)) continue;
  fs.copyFileSync(src, path.join(target, f));
  n++;
}

const version = JSON.parse(fs.readFileSync(path.join(target, 'package.json'), 'utf8')).version;
console.log(`[sync-plugin] copied ${n} files -> ${target} (version ${version})`);
