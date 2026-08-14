'use strict';

const grid = document.getElementById('grid');
const sizeSlider = document.getElementById('sizeSlider');
const sizeValue = document.getElementById('sizeValue');
const opacitySlider = document.getElementById('opacitySlider');
const opacityValue = document.getElementById('opacityValue');
const launchToggle = document.getElementById('launchToggle');
const importBtn = document.getElementById('importBtn');
const fileInput = document.getElementById('fileInput');
const dropHint = document.getElementById('dropHint');
const toastEl = document.getElementById('toast');
const xSlider = document.getElementById('xSlider');
const xInput = document.getElementById('xInput');
const ySlider = document.getElementById('ySlider');
const yInput = document.getElementById('yInput');
const resetOffsetBtn = document.getElementById('resetOffsetBtn');
const setCenterBtn = document.getElementById('setCenterBtn');
const dragBtn = document.getElementById('dragBtn');
const blurSlider = document.getElementById('blurSlider');
const blurValue = document.getElementById('blurValue');
const colorBtn = document.getElementById('colorBtn');
const colorModal = document.getElementById('colorModal');
const primaryColor = document.getElementById('primaryColor');
const primaryHex = document.getElementById('primaryHex');
const primarySwatches = document.getElementById('primarySwatches');
const outlineColor = document.getElementById('outlineColor');
const outlineHex = document.getElementById('outlineHex');
const outlineSwatches = document.getElementById('outlineSwatches');
const outlineToggle = document.getElementById('outlineToggle');
const colorResetBtn = document.getElementById('colorResetBtn');
const colorCloseBtn = document.getElementById('colorCloseBtn');
const libraryBtn = document.getElementById('libraryBtn');
const libraryModal = document.getElementById('libraryModal');
const libraryContent = document.getElementById('libraryContent');
const librarySearch = document.getElementById('librarySearch');
const libraryCloseBtn = document.getElementById('libraryCloseBtn');
const confirmModal = document.getElementById('confirmModal');
const confirmTitle = document.getElementById('confirmTitle');
const confirmText = document.getElementById('confirmText');
const confirmSkip = document.getElementById('confirmSkip');
const confirmCancelBtn = document.getElementById('confirmCancelBtn');
const confirmOkBtn = document.getElementById('confirmOkBtn');

const SWATCHES_PRIMARY = ['#ffffff', '#ff4d4d', '#ff9f1c', '#ffd93d', '#6bcb77', '#4d96ff', '#845ef7', '#ff6bcb'];
const SWATCHES_OUTLINE = ['#000000', '#ffffff', '#ff4d4d', '#4d96ff', '#845ef7'];

const svgTextCache = new Map();
let state = null;
let toastTimer = null;

function fileUrl(filePath) {
  return 'file://' + encodeURI(filePath.replace(/\\/g, '/'));
}

function recolorSvg(text, color) {
  const primary = color.primary || '#ffffff';
  const outline = color.outlineEnabled === false ? 'none' : (color.outline || '#000000');
  return text
    .replace(/stroke="#ffffff"/gi, 'stroke="' + primary + '"')
    .replace(/fill="#ffffff"/gi, 'fill="' + primary + '"')
    .replace(/stroke="#000000"/gi, 'stroke="' + outline + '"')
    .replace(/fill="#000000"/gi, 'fill="' + outline + '"');
}

async function thumbUrl(cross, color) {
  const isSvg = cross.file.toLowerCase().endsWith('.svg');
  if (!isSvg) return fileUrl(cross.file);
  let text = svgTextCache.get(cross.file);
  if (text === undefined) {
    text = await window.crosshairAPI.getSvgText(cross.file);
    svgTextCache.set(cross.file, text || '');
  }
  if (!text) return '';
  return 'data:image/svg+xml;utf8,' + encodeURIComponent(recolorSvg(text, color));
}

function showToast(message, isError) {
  toastEl.textContent = message;
  toastEl.classList.toggle('error', !!isError);
  toastEl.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.add('hidden'), 3200);
}

let pendingDelete = null;

function doDelete(cross) {
  window.crosshairAPI.remove(cross.id).then((result) => {
    if (result && result.ok) showToast(`已删除「${cross.name}」`);
    else showToast(result && result.error ? result.error : '删除失败', true);
  });
}

function askDelete(cross) {
  if (state && state.skipDeleteConfirm) {
    doDelete(cross);
    return;
  }
  confirmTitle.textContent = `删除「${cross.name}」？`;
  confirmText.textContent = '准星库中的原件会保留，可随时从库中重新加入。';
  confirmSkip.checked = false;
  pendingDelete = cross;
  confirmModal.classList.remove('hidden');
}

confirmOkBtn.addEventListener('click', () => {
  if (confirmSkip.checked) window.crosshairAPI.setSkipDeleteConfirm(true);
  const cross = pendingDelete;
  pendingDelete = null;
  confirmModal.classList.add('hidden');
  if (cross) doDelete(cross);
});

confirmCancelBtn.addEventListener('click', () => {
  pendingDelete = null;
  confirmModal.classList.add('hidden');
});

confirmModal.addEventListener('click', (event) => {
  if (event.target === confirmModal) {
    pendingDelete = null;
    confirmModal.classList.add('hidden');
  }
});

let renaming = null;

function startRename(cross, nameRow) {
  if (renaming) return;
  const nameEl = nameRow.querySelector('.name');
  const input = document.createElement('input');
  input.className = 'rename-input';
  input.value = cross.name;
  input.maxLength = 40;
  nameRow.replaceChild(input, nameEl);
  renaming = cross.id;
  input.focus();
  input.select();
  let settled = false;
  const finish = (commit) => {
    if (settled) return;
    settled = true;
    renaming = null;
    if (commit) {
      const val = input.value.trim();
      if (val && val !== cross.name) {
        window.crosshairAPI.rename(cross.id, val).then((result) => {
          if (!result || !result.ok) showToast(result && result.error ? result.error : '重命名失败', true);
        });
        return;
      }
    }
    renderGrid();
  };
  input.addEventListener('click', (e) => e.stopPropagation());
  input.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter') {
      e.preventDefault();
      finish(true);
    } else if (e.key === 'Escape') {
      finish(false);
    }
  });
  input.addEventListener('blur', () => finish(true));
}

function renderGrid() {
  if (!state) return;
  const activeId = state.active ? state.active.id : null;
  grid.innerHTML = '';

  if (!state.crosshairs.length) {
    const empty = document.createElement('div');
    empty.className = 'empty';
    empty.textContent = '暂无准星，点击右上角「导入准星」添加';
    grid.appendChild(empty);
    return;
  }

  for (const cross of state.crosshairs) {
    const card = document.createElement('div');
    card.className = 'card' + (cross.id === activeId ? ' active' : '');
    card.title = cross.name;

    const img = document.createElement('img');
    img.alt = cross.name;
    img.draggable = false;
    thumbUrl(cross, state.color || {}).then((url) => {
      if (img.isConnected && url) img.src = url;
    });

    const nameRow = document.createElement('div');
    nameRow.className = 'name-row';
    const name = document.createElement('div');
    name.className = 'name';
    name.textContent = cross.name;
    const renameBtn = document.createElement('button');
    renameBtn.className = 'rename';
    renameBtn.textContent = '✎';
    renameBtn.title = '重命名';
    renameBtn.addEventListener('click', (event) => {
      event.stopPropagation();
      startRename(cross, nameRow);
    });
    nameRow.appendChild(name);

    const tag = document.createElement('span');
    const sourceText = { builtin: '内置', library: '准星库', import: '导入' }[cross.source] || '内置';
    tag.className = 'tag' + (cross.source === 'library' || cross.source === 'import' ? ' custom' : '');
    tag.textContent = sourceText;

    card.appendChild(img);
    card.appendChild(nameRow);
    card.appendChild(tag);
    card.appendChild(renameBtn);

    card.addEventListener('click', () => {
      if (cross.id !== activeId) window.crosshairAPI.setActive(cross.id);
    });

    const del = document.createElement('button');
    del.className = 'delete';
    del.textContent = '✕';
    del.title = '删除该准星（准星库中的原件会保留，可随时重新加入）';
    del.addEventListener('click', (event) => {
      event.stopPropagation();
      askDelete(cross);
    });
    card.appendChild(del);

    grid.appendChild(card);
  }
}

function applyControls() {
  if (!state) return;
  sizeSlider.value = state.size;
  sizeValue.textContent = state.size + '%';
  opacitySlider.value = state.opacity;
  opacityValue.textContent = state.opacity + '%';
  launchToggle.checked = !!state.launchAtStartup;
  blurSlider.value = state.blur;
  blurValue.textContent = state.blur + '%';
  const offset = state.offset || { x: 0, y: 0 };
  const ox = Number(offset.x) || 0;
  const oy = Number(offset.y) || 0;
  xSlider.value = ox;
  xInput.value = ox;
  ySlider.value = oy;
  yInput.value = oy;
  const activeFile = (state.active && state.active.file) || '';
  const canRecolor = /\.svg$/i.test(activeFile);
  colorBtn.disabled = !canRecolor;
  const dragging = !!state.dragging;
  dragBtn.textContent = dragging ? '✔ 确定' : '✋ 拖拽定位';
  dragBtn.classList.toggle('danger', dragging);
  dragBtn.title = dragging ? '确认当前位置并退出拖拽模式' : '进入拖拽模式，拖动后点「确定」保存';
  colorBtn.title = canRecolor ? '自定义准星颜色' : '当前准星为图片格式，不支持改色';
}

function render(stateData) {
  state = stateData;
  applyControls();
  renderGrid();
}

/* ---------- 交互：滑块 ---------- */

sizeSlider.addEventListener('input', () => {
  sizeValue.textContent = sizeSlider.value + '%';
  window.crosshairAPI.setSize(Number(sizeSlider.value));
});

opacitySlider.addEventListener('input', () => {
  opacityValue.textContent = opacitySlider.value + '%';
  window.crosshairAPI.setOpacity(Number(opacitySlider.value));
});

launchToggle.addEventListener('change', () => {
  window.crosshairAPI.setLaunchAtStartup(launchToggle.checked);
});

function sendOffset() {
  window.crosshairAPI.setOffset({ x: Number(xSlider.value), y: Number(ySlider.value) });
}

xSlider.addEventListener('input', () => {
  xInput.value = xSlider.value;
  sendOffset();
});

xInput.addEventListener('change', () => {
  const value = Math.round((Number(xInput.value) || 0) * 10) / 10;
  xSlider.value = value;
  xInput.value = value;
  sendOffset();
});

ySlider.addEventListener('input', () => {
  yInput.value = ySlider.value;
  sendOffset();
});

yInput.addEventListener('change', () => {
  const value = Math.round((Number(yInput.value) || 0) * 10) / 10;
  ySlider.value = value;
  yInput.value = value;
  sendOffset();
});

blurSlider.addEventListener('input', () => {
  blurValue.textContent = blurSlider.value + '%';
  window.crosshairAPI.setBlur(Number(blurSlider.value));
});

setCenterBtn.addEventListener('click', () => {
  window.crosshairAPI.setCenter();
  showToast('已将该位置设为新的准星中心');
});

resetOffsetBtn.addEventListener('click', () => {
  window.crosshairAPI.resetCenter();
  showToast('已重置到屏幕正中心');
});

dragBtn.addEventListener('click', () => {
  if (state && state.dragging) {
    window.crosshairAPI.dragConfirm();
    showToast('已确认拖拽位置');
    return;
  }
  window.crosshairAPI.startDrag();
  showToast('已进入拖拽模式，拖动到目标位置后点「确定」保存');
});

window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && state && state.dragging) {
    window.crosshairAPI.dragCancel();
    showToast('已取消拖拽');
  }
});

/* ---------- 方向微调 ---------- */

const DIR_DELTA = {
  up: { x: 0, y: 1 },
  down: { x: 0, y: -1 },
  left: { x: -1, y: 0 },
  right: { x: 1, y: 0 },
};

function nudge(dx, dy) {
  const offset = (state && state.offset) || { x: 0, y: 0 };
  const x = Math.min(800, Math.max(-800, Math.round(((Number(offset.x) || 0) + dx) * 10) / 10));
  const y = Math.min(800, Math.max(-800, Math.round(((Number(offset.y) || 0) + dy) * 10) / 10));
  window.crosshairAPI.setOffset({ x, y });
}

const stepperBtns = document.querySelectorAll('.stepper-btn');
const holdTimers = new Map();

function stopHold(dir) {
  const t = holdTimers.get(dir);
  if (t) {
    clearInterval(t);
    holdTimers.delete(dir);
  }
}

function startHold(dir) {
  const delta = DIR_DELTA[dir];
  if (!delta) return;
  stopHold(dir);
  nudge(delta.x, delta.y);
  holdTimers.set(dir, setInterval(() => nudge(delta.x, delta.y), 80));
}

stepperBtns.forEach((btn) => {
  const dir = btn.dataset.dir;
  btn.addEventListener('pointerdown', () => startHold(dir));
  btn.addEventListener('pointerup', () => stopHold(dir));
  btn.addEventListener('pointerleave', () => stopHold(dir));
  btn.addEventListener('pointercancel', () => stopHold(dir));
});

document.addEventListener('keydown', (e) => {
  const tag = (e.target && e.target.tagName) || '';
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
  if (!colorModal.classList.contains('hidden') || !libraryModal.classList.contains('hidden') || !confirmModal.classList.contains('hidden')) return;
  const dirMap = { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down' };
  const dir = dirMap[e.key];
  if (!dir) return;
  e.preventDefault();
  const delta = DIR_DELTA[dir];
  nudge(delta.x, delta.y);
});

/* ---------- 交互：颜色 ---------- */

function buildSwatches(container, list, input, hexEl) {
  container.innerHTML = '';
  for (const color of list) {
    const swatch = document.createElement('button');
    swatch.type = 'button';
    swatch.className = 'swatch';
    swatch.style.background = color;
    swatch.title = color;
    swatch.addEventListener('click', () => {
      input.value = color;
      hexEl.textContent = color;
      input.dispatchEvent(new Event('change'));
    });
    container.appendChild(swatch);
  }
}

function updateSwatchSelection(container, value) {
  const v = String(value).toLowerCase();
  for (const swatch of container.children) {
    swatch.classList.toggle('selected', swatch.style.background.toLowerCase() === v);
  }
}

function applyColor() {
  window.crosshairAPI.setColor({
    primary: primaryColor.value,
    outline: outlineColor.value,
    outlineEnabled: outlineToggle.checked,
  });
}

colorBtn.addEventListener('click', () => {
  if (colorBtn.disabled) return;
  const color = state.color || {};
  primaryColor.value = color.primary || '#ffffff';
  outlineColor.value = color.outline || '#000000';
  outlineToggle.checked = color.outlineEnabled !== false;
  primaryHex.textContent = primaryColor.value;
  outlineHex.textContent = outlineColor.value;
  updateSwatchSelection(primarySwatches, primaryColor.value);
  updateSwatchSelection(outlineSwatches, outlineColor.value);
  colorModal.classList.remove('hidden');
});

colorCloseBtn.addEventListener('click', () => colorModal.classList.add('hidden'));

colorModal.addEventListener('click', (event) => {
  if (event.target === colorModal) colorModal.classList.add('hidden');
});

primaryColor.addEventListener('change', () => {
  primaryHex.textContent = primaryColor.value;
  updateSwatchSelection(primarySwatches, primaryColor.value);
  applyColor();
});

outlineColor.addEventListener('change', () => {
  outlineHex.textContent = outlineColor.value;
  updateSwatchSelection(outlineSwatches, outlineColor.value);
  applyColor();
});

outlineToggle.addEventListener('change', applyColor);

colorResetBtn.addEventListener('click', () => {
  primaryColor.value = '#ffffff';
  outlineColor.value = '#000000';
  outlineToggle.checked = true;
  primaryHex.textContent = '#ffffff';
  outlineHex.textContent = '#000000';
  updateSwatchSelection(primarySwatches, '#ffffff');
  updateSwatchSelection(outlineSwatches, '#000000');
  applyColor();
});

buildSwatches(primarySwatches, SWATCHES_PRIMARY, primaryColor, primaryHex);
buildSwatches(outlineSwatches, SWATCHES_OUTLINE, outlineColor, outlineHex);

/* ---------- 交互：导入 ---------- */

importBtn.addEventListener('click', () => fileInput.click());

fileInput.addEventListener('change', () => {
  importFiles(Array.from(fileInput.files || []));
  fileInput.value = '';
});

async function importFiles(files) {
  let okCount = 0;
  let failCount = 0;
  for (const file of files) {
    try {
      const dataUrl = await readAsDataUrl(file);
      const result = await window.crosshairAPI.importData({ name: file.name, dataUrl });
      if (result && result.ok) okCount += 1;
      else failCount += 1;
    } catch {
      failCount += 1;
    }
  }
  if (failCount === 0) {
    showToast(`成功导入 ${okCount} 个准星`);
  } else if (okCount === 0) {
    showToast('导入失败：仅支持 PNG / SVG 格式', true);
  } else {
    showToast(`导入完成：成功 ${okCount} 个，失败 ${failCount} 个`, true);
  }
}

function readAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

/* ---------- 交互：拖放导入 ---------- */

let dragDepth = 0;

window.addEventListener('dragenter', (event) => {
  event.preventDefault();
  if (hasFiles(event)) {
    dragDepth += 1;
    dropHint.classList.remove('hidden');
  }
});

window.addEventListener('dragover', (event) => {
  event.preventDefault();
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
});

window.addEventListener('dragleave', (event) => {
  event.preventDefault();
  if (hasFiles(event)) {
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) dropHint.classList.add('hidden');
  }
});

window.addEventListener('drop', (event) => {
  event.preventDefault();
  dragDepth = 0;
  dropHint.classList.add('hidden');
  const files = Array.from(event.dataTransfer ? event.dataTransfer.files : []);
  if (files.length) importFiles(files);
});

function hasFiles(event) {
  return !!(event.dataTransfer && Array.from(event.dataTransfer.types || []).includes('Files'));
}

/* ---------- 准星库弹窗 ---------- */

let libraryItems = [];

async function openLibrary() {
  libraryModal.classList.remove('hidden');
  librarySearch.value = '';
  libraryItems = (await window.crosshairAPI.listLibrary()) || [];
  renderLibrary();
}

function renderLibrary() {
  const query = librarySearch.value.trim().toLowerCase();
  const enabledSha1s = new Set((state && state.crosshairs || []).map((c) => c.sha1).filter(Boolean));
  libraryContent.innerHTML = '';

  const groups = new Map();
  for (const item of libraryItems) {
    if (query && !item.name.toLowerCase().includes(query)) continue;
    if (!groups.has(item.group)) groups.set(item.group, []);
    groups.get(item.group).push(item);
  }

  if (!groups.size) {
    const empty = document.createElement('div');
    empty.className = 'library-empty';
    empty.textContent = '没有找到匹配的准星';
    libraryContent.appendChild(empty);
    return;
  }

  for (const [group, items] of groups) {
    const section = document.createElement('div');
    section.className = 'library-group';
    const title = document.createElement('h3');
    title.textContent = group;
    section.appendChild(title);

    const grid = document.createElement('div');
    grid.className = 'library-grid';
    for (const item of items) {
      const el = document.createElement('div');
      const added = Boolean(item.sha1) && enabledSha1s.has(item.sha1);
      el.className = 'lib-item' + (added ? ' added' : '');
      el.title = item.name;

      const img = document.createElement('img');
      img.src = fileUrl(item.file);
      img.alt = item.name;
      img.draggable = false;

      const name = document.createElement('div');
      name.className = 'lib-name';
      name.textContent = item.name;

      el.appendChild(img);
      el.appendChild(name);

      if (added) {
        const tag = document.createElement('span');
        tag.className = 'added-tag';
        tag.textContent = '已加入';
        el.appendChild(tag);
      }
      el.addEventListener('click', () => {
        window.crosshairAPI.addFromLibrary(item).then((result) => {
          if (result && result.ok) {
            showToast(`已加入「${item.name}」`);
            renderLibrary();
          } else {
            showToast(result && result.error ? result.error : '加入失败', true);
          }
        });
      });
      grid.appendChild(el);
    }
    section.appendChild(grid);
    libraryContent.appendChild(section);
  }
}

libraryBtn.addEventListener('click', openLibrary);
librarySearch.addEventListener('input', renderLibrary);
libraryCloseBtn.addEventListener('click', () => libraryModal.classList.add('hidden'));
libraryModal.addEventListener('click', (event) => {
  if (event.target === libraryModal) libraryModal.classList.add('hidden');
});

/* ---------- 初始化 ---------- */

window.crosshairAPI.getState().then(render);
window.crosshairAPI.onStateChanged(render);