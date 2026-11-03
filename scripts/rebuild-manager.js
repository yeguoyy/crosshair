// 以原始文件（git HEAD）为基准，重新应用本次任务的改动。
//
// 用途：经过多轮试验后，manager.js 里留有被证明无效的“图库懒加载”实现；
// 本脚本从 HEAD 版本出发，只打两处改动：
//   1) 管理器列表不再整表重绘（有测量证据：广播 650+ 次后卡片节点全部存活，基线为 0）
//   2) 关闭图库时释放节点，关闭/重新打开重新拉取图库清单
// 以及原本就属于用户、必须保留的未提交改动（已加入条目可重复添加的 tooltip）。
//
// 用法: node scripts/rebuild-manager.js [--check]
'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const MANAGER = path.join(ROOT, 'src', 'manager.js');
const CSS = path.join(ROOT, 'src', 'manager.css');
const checkOnly = process.argv.includes('--check');

function head(rel) {
  return execFileSync('git', ['show', `HEAD:${rel}`], { cwd: ROOT, maxBuffer: 1e8 }).toString('utf8');
}

/* ---------------- manager.js ---------------- */

let js = head('src/manager.js');
const nl = js.includes('\r\n') ? '\r\n' : '\n';
const L = (s) => s.split('\n').join(nl);

function mustReplace(text, from, to, label) {
  if (!text.includes(from)) {
    throw new Error(`找不到锚点（${label}）: ${JSON.stringify(from.slice(0, 60))}`);
  }
  const count = text.split(from).length - 1;
  if (count !== 1) {
    throw new Error(`锚点出现 ${count} 次（${label}），预期 1 次`);
  }
  return text.replace(from, to);
}

// 用户未提交改动：已加入条目的 tooltip 提示可再次添加
js = mustReplace(
  js,
  L("      el.title = item.name;\n"),
  L("      el.title = added ? `「${item.name}」已加入，点击可再次添加一份` : item.name;\n"),
  '用户 tooltip 改动',
);

// 改动 1：列表签名 + 仅更新选中样式（避免状态广播整表重建）
const signatureBlock = L(`let gridSignature = null;

// 只有列表结构或影响缩略图的字段变化时才重建卡片，避免拖拽/滑块的频繁广播整表重绘
function crosshairListSignature(data) {
  const color = (data && data.color) || {};
  const parts = [
    (data && data.active && data.active.id) || '',
    color.primary || '',
    color.outline || '',
    color.outlineEnabled === false ? '0' : '1',
  ];
  for (const cross of (data && data.crosshairs) || []) {
    parts.push([cross.id, cross.name, cross.source, cross.file, cross.sha1 || ''].join('\\u0001'));
  }
  return parts.join('\\u0002');
}

// 仅切换选中样式：列表结构未变时不销毁重建节点
function applyGridSelection() {
  if (!state) return;
  const activeId = state.active ? state.active.id : null;
  for (const card of grid.children) {
    if (!card.classList) continue;
    card.classList.toggle('active', card.dataset.crosshairId === activeId);
  }
}

`);
js = mustReplace(js, L('function renderGrid() {\n'), signatureBlock + L('function renderGrid() {\n'), 'renderGrid 前插入签名');

js = mustReplace(
  js,
  L('function renderGrid() {\n  if (!state) return;\n'),
  L('function renderGrid() {\n  if (!state) return;\n  gridSignature = crosshairListSignature(state);\n'),
  'renderGrid 记录签名',
);

js = mustReplace(
  js,
  L("    card.className = 'card' + (cross.id === activeId ? ' active' : '');\n    card.title = cross.name;\n"),
  L(
    "    card.className = 'card' + (cross.id === activeId ? ' active' : '');\n    card.dataset.crosshairId = cross.id;\n    card.title = cross.name;\n",
  ),
  '卡片记录 id',
);

js = mustReplace(
  js,
  L('function render(stateData) {\n  state = stateData;\n  applyControls();\n  renderGrid();\n}\n'),
  L(
    `function render(stateData) {
  state = stateData;
  applyControls();
  // 结构（增删/改名/当前项/颜色）未变时只更新选中样式，不重建整份列表
  if (crosshairListSignature(stateData) === gridSignature) {
    applyGridSelection();
    return;
  }
  renderGrid();
  applyGridSelection();
}
`,
  ),
  'render 分发',
);

// 改动 2：打开图库重新拉取清单；关闭图库释放节点
js = mustReplace(
  js,
  L('async function openLibrary() {\n  libraryModal.classList.remove(\'hidden\');\n'),
  L(
    `async function openLibrary() {
  // 每次打开都重建图库；关闭时已清空节点，不保留上一次的缩略图 DOM
  libraryContent.innerHTML = '';
  libraryItems = [];
  libraryModal.classList.remove('hidden');
`,
  ),
  'openLibrary 释放旧节点',
);

js = mustReplace(
  js,
  L(`libraryCloseBtn.addEventListener('click', () => libraryModal.classList.add('hidden'));
libraryModal.addEventListener('click', (event) => {
  if (event.target === libraryModal) libraryModal.classList.add('hidden');
});
`),
  L(`// 关闭图库时释放节点，重新打开会重建（节点不再随弹窗一直保留）
function closeLibrary() {
  libraryContent.innerHTML = '';
  libraryItems = [];
  librarySearch.value = '';
  libraryModal.classList.add('hidden');
}

libraryCloseBtn.addEventListener('click', closeLibrary);
libraryModal.addEventListener('click', (event) => {
  if (event.target === libraryModal) closeLibrary();
});
`),
  '关闭图库释放节点',
);

/* ---------------- manager.css ---------------- */

let css = head('src/manager.css');
const nlc = css.includes('\r\n') ? '\r\n' : '\n';
const LC = (s) => s.split('\n').join(nlc);

// 用户未提交改动：已加入条目仍可点击 + 悬停提示
css = mustReplace(
  css,
  LC(`.lib-item.added {
  opacity: 0.55;
  border-color: var(--border);
  cursor: default;
}

.lib-item.added:hover {
  border-color: var(--border);
  background: var(--card);
}
`),
  LC(`.lib-item.added {
  opacity: 0.65;
  border-color: var(--border);
  cursor: pointer;
}

.lib-item.added:hover {
  border-color: var(--accent);
  background: var(--card-hover);
  opacity: 1;
}

.lib-item.added::after {
  content: "＋ 点击再次添加";
  position: absolute;
  left: 50%;
  top: 50%;
  transform: translate(-50%, -50%);
  background: rgba(0, 0, 0, 0.78);
  color: #fff;
  font-size: 10px;
  padding: 3px 8px;
  border-radius: 6px;
  white-space: nowrap;
  opacity: 0;
  pointer-events: none;
  transition: opacity 0.15s ease;
}

.lib-item.added:hover::after {
  opacity: 1;
}
`),
  '用户 CSS 悬停改动',
);

if (checkOnly) {
  const curJs = fs.readFileSync(MANAGER, 'utf8');
  const curCss = fs.readFileSync(CSS, 'utf8');
  console.log('manager.js 与目标一致:', curJs === js);
  console.log('manager.css 与目标一致:', curCss === css);
  process.exit(0);
}

fs.writeFileSync(MANAGER, js);
fs.writeFileSync(CSS, css);
console.log('已重建 src/manager.js 与 src/manager.css（仅保留有证据的改动 + 用户原有改动）');
console.log('manager.js 行数:', js.split('\n').length);
console.log('包含图库懒加载:', js.includes('IntersectionObserver') || js.includes('libraryObserver'));
console.log('包含列表签名:', js.includes('crosshairListSignature'));
console.log('包含用户 tooltip:', js.includes('点击可再次添加一份'));
console.log('CSS 包含用户悬停:', css.includes('点击再次添加'));
