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

let state = null;
let toastTimer = null;
const visibleToggle = document.getElementById('visibleToggle');
const visibleLabel = document.getElementById('visibleLabel');
const activeName = document.getElementById('activeName');
const activeFormat = document.getElementById('activeFormat');
const collectionCount = document.getElementById('collectionCount');
const colorChip = document.getElementById('colorChip');
const colorHint = document.getElementById('colorHint');
const previewEmpty = document.getElementById('previewEmpty');
const versionLabel = document.getElementById('versionLabel');
const renderPreview = createImageRenderer(document.getElementById('previewImage'));

function showToast(message, isError) {
  toastEl.textContent = message;
  toastEl.classList.toggle('error', !!isError);
  toastEl.classList.remove('hidden');
  toastEl.showPopover();
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toastEl.hidePopover();
    toastEl.classList.add('hidden');
  }, 3200);
}

let pendingDelete = null;

function openDialog(dialog, initialFocus) {
  dialog.classList.remove('hidden');
  dialog.showModal();
  initialFocus.focus();
}

function closeDialog(dialog) {
  dialog.close();
  dialog.classList.add('hidden');
}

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
  openDialog(confirmModal, confirmCancelBtn);
}

function closeConfirm() {
  pendingDelete = null;
  closeDialog(confirmModal);
}

confirmOkBtn.addEventListener('click', () => {
  if (confirmSkip.checked) window.crosshairAPI.setSkipDeleteConfirm(true);
  const cross = pendingDelete;
  closeConfirm();
  if (cross) doDelete(cross);
});

confirmCancelBtn.addEventListener('click', closeConfirm);

function startRename(cross, card) {
  if (card.classList.contains('renaming')) return;
  const input = document.createElement('input');
  input.className = 'rename-input';
  input.setAttribute('aria-label', '准星名称');
  input.value = cross.name;
  input.maxLength = 40;
  card.classList.add('renaming');
  card.appendChild(input);
  input.focus();
  input.select();
  let settled = false;
  const finish = (commit, returnFocus) => {
    if (settled) return;
    settled = true;
    const value = input.value.trim();
    input.remove();
    card.classList.remove('renaming');
    if (returnFocus) card.querySelector('.rename').focus();
    if (commit && value && value !== cross.name) {
      window.crosshairAPI.rename(cross.id, value).then((result) => {
        if (!result || !result.ok) showToast(result && result.error ? result.error : '重命名失败', true);
      });
    }
  };
  input.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      finish(true, true);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      finish(false, true);
    }
  });
  input.addEventListener('blur', () => finish(true, false));
}

let gridSignature = null;
let selectedCardId;

function cardColor(cross, data) {
  if (cross.id === data.active?.id) return data.color || {};
  return cross.settings?.color || {};
}

// 只有列表结构或影响缩略图的字段变化时才重建卡片，避免拖拽/滑块的频繁广播整表重绘
function crosshairListSignature(data) {
  return JSON.stringify(data.crosshairs.map((cross) => [
    cross.id, cross.name, cross.source, cross.file, cross.sha1, cardColor(cross, data),
  ]));
}

// 仅切换选中样式：列表结构未变时不销毁重建节点
function applyGridSelection() {
  if (!state) return;
  const activeId = state.active ? state.active.id : null;
  if (selectedCardId === activeId) return;
  selectedCardId = activeId;
  for (const card of grid.children) {
    if (!card.dataset.crosshairId) continue;
    const active = card.dataset.crosshairId === activeId;
    card.classList.toggle('active', active);
    card.querySelector('.card-select').setAttribute('aria-pressed', String(active));
  }
}

function cardAction(action, label, icon, handler) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = action;
  button.title = label;
  button.setAttribute('aria-label', label);
  button.innerHTML = `<svg class="icon" aria-hidden="true" viewBox="0 0 24 24"><use href="#i-${icon}"></use></svg>`;
  button.addEventListener('click', handler);
  return button;
}

function renderGrid() {
  if (!state) return;
  gridSignature = crosshairListSignature(state);
  selectedCardId = undefined;
  const focused = document.activeElement;
  const focusedCard = focused.closest('.card');
  const previousIndex = Array.from(grid.children).indexOf(focusedCard);
  grid.replaceChildren();

  if (!state.crosshairs.length) {
    const empty = document.createElement('div');
    empty.className = 'empty';
    empty.textContent = '从准星库选择一个准星，或导入 PNG、SVG 图片。';
    grid.appendChild(empty);
    if (focusedCard) libraryBtn.focus();
    return;
  }

  for (const cross of state.crosshairs) {
    const card = document.createElement('div');
    card.className = 'card';
    card.dataset.crosshairId = cross.id;

    const select = document.createElement('button');
    select.type = 'button';
    select.className = 'card-select';
    select.title = cross.name;
    select.setAttribute('aria-label', '使用' + cross.name);
    select.addEventListener('click', () => {
      if (cross.id !== state.active?.id) window.crosshairAPI.setActive(cross.id);
    });

    const img = document.createElement('img');
    img.alt = '';
    img.draggable = false;
    thumbUrl(cross, cardColor(cross, state)).then((url) => {
      if (img.isConnected && url) img.src = url;
    });

    const nameRow = document.createElement('span');
    nameRow.className = 'name-row';
    const name = document.createElement('span');
    name.className = 'name';
    name.textContent = cross.name;
    nameRow.appendChild(name);

    const tag = document.createElement('span');
    const sourceText = { builtin: '内置', library: '准星库', import: '导入' }[cross.source] || '内置';
    tag.className = 'tag' + (cross.source === 'library' || cross.source === 'import' ? ' custom' : '');
    tag.textContent = sourceText;

    select.append(img, nameRow, tag);
    const rename = cardAction('rename', `重命名「${cross.name}」`, 'edit', () => startRename(cross, card));
    const remove = cardAction('delete', `删除「${cross.name}」`, 'trash', () => askDelete(cross));
    card.append(select, rename, remove);

    grid.appendChild(card);
  }
  if (focusedCard) {
    const replacement = Array.from(grid.children).find((card) => card.dataset.crosshairId === focusedCard.dataset.crosshairId);
    const next = replacement || grid.children[Math.min(previousIndex, grid.children.length - 1)];
    const action = replacement && focused.matches('.rename, .delete') ? focused.className : 'card-select';
    next.querySelector('.' + action).focus({ preventScroll: true });
  }
}

function applyControls() {
  if (!state) return;
  sizeSlider.value = state.size;
  sizeValue.textContent = state.size + '%';
  opacitySlider.value = state.opacity;
  opacityValue.textContent = state.opacity + '%';
  launchToggle.checked = !!state.launchAtStartup;
  visibleToggle.checked = !!state.visible;
  visibleLabel.textContent = state.visible ? '准星已显示' : '准星已隐藏';
  visibleToggle.setAttribute('aria-label', '显示屏幕准星');
  visibleToggle.parentElement.title = state.visible ? '点击隐藏屏幕准星' : '点击显示屏幕准星';
  blurSlider.value = state.blur;
  blurValue.textContent = state.blur + '%';
  const offset = state.offset || { x: 0, y: 0 };
  const ox = Number(offset.x) || 0;
  const oy = Number(offset.y) || 0;
  xSlider.value = ox;
  xInput.value = ox;
  ySlider.value = oy;
  yInput.value = oy;
  for (const slider of [sizeSlider, opacitySlider, blurSlider, xSlider, ySlider]) {
    const percent = (slider.value - slider.min) / (slider.max - slider.min) * 100;
    slider.style.setProperty('--progress', percent + '%');
  }
  const activeFile = (state.active && state.active.file) || '';
  const canRecolor = /\.svg$/i.test(activeFile);
  for (const control of document.querySelectorAll('.control input, .stepper-btn, .position-actions button')) {
    control.disabled = !state.active;
  }
  colorBtn.disabled = !canRecolor;
  const dragging = !!state.dragging;
  dragBtn.textContent = dragging ? '确认位置' : '拖拽定位';
  dragBtn.classList.toggle('danger', dragging);
  dragBtn.title = dragging ? '确认当前位置并退出拖拽模式' : '进入拖拽模式，拖动后点「确认位置」保存';
  colorBtn.title = canRecolor ? '自定义准星颜色' : (activeFile ? 'PNG 图片保留原色' : '请先选择准星');
  colorChip.hidden = !canRecolor;
  colorChip.style.backgroundColor = state.color?.primary || '#ffffff';
  colorHint.textContent = !canRecolor && activeFile ? '图片原色' : '';
  if (colorModal.open) {
    if (canRecolor) syncColorDialog();
    else closeDialog(colorModal);
  }
  activeName.textContent = state.active?.name || '暂无准星';
  activeName.title = activeName.textContent;
  activeFormat.hidden = !activeFile;
  activeFormat.textContent = canRecolor ? 'SVG' : 'PNG';
  collectionCount.textContent = state.crosshairs.length;
  versionLabel.textContent = state.version ? 'v' + state.version : '';
  previewEmpty.hidden = !!state.active;
  renderPreview(state);
}

function render(stateData) {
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

/* ---------- 交互：滑块 ---------- */

visibleToggle.addEventListener('change', () => window.crosshairAPI.setVisible(visibleToggle.checked));

const previewStage = document.getElementById('previewStage');
const darkBackground = document.getElementById('darkBackground');
const lightBackground = document.getElementById('lightBackground');
for (const button of [darkBackground, lightBackground]) {
  button.addEventListener('click', () => {
    const light = button === lightBackground;
    previewStage.classList.toggle('light', light);
    darkBackground.setAttribute('aria-pressed', String(!light));
    lightBackground.setAttribute('aria-pressed', String(light));
  });
}

const tabs = Array.from(document.querySelectorAll('[role="tab"]'));
function selectTab(selected) {
  for (const tab of tabs) {
    const active = tab === selected;
    tab.setAttribute('aria-selected', String(active));
    tab.tabIndex = active ? 0 : -1;
    document.getElementById(tab.getAttribute('aria-controls')).hidden = !active;
  }
}
for (const tab of tabs) {
  tab.addEventListener('click', () => selectTab(tab));
  tab.addEventListener('keydown', (event) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    event.stopPropagation();
    let next = tabs.find((item) => item !== tab);
    if (event.key === 'Home') next = tabs[0];
    if (event.key === 'End') next = tabs[tabs.length - 1];
    next.focus();
    selectTab(next);
  });
}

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
  showToast('拖动屏幕准星后点「确认位置」保存，按 Esc 取消');
});

window.addEventListener('keydown', (e) => {
  if (!e.defaultPrevented && e.key === 'Escape' && state?.dragging && !document.querySelector('dialog[open]')) {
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
  btn.addEventListener('pointerdown', (event) => {
    if (event.button === 0) startHold(dir);
  });
  btn.addEventListener('click', (event) => {
    if (event.detail === 0) nudge(DIR_DELTA[dir].x, DIR_DELTA[dir].y);
  });
  btn.addEventListener('pointerup', () => stopHold(dir));
  btn.addEventListener('pointerleave', () => stopHold(dir));
  btn.addEventListener('pointercancel', () => stopHold(dir));
});

document.addEventListener('keydown', (e) => {
  if (!state?.active) return;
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
    swatch.dataset.value = color;
    swatch.title = color;
    swatch.setAttribute('aria-label', '选择颜色 ' + color);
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
    const selected = swatch.dataset.value === v;
    swatch.classList.toggle('selected', selected);
    swatch.setAttribute('aria-pressed', String(selected));
  }
}

function applyColor() {
  window.crosshairAPI.setColor({
    primary: primaryColor.value,
    outline: outlineColor.value,
    outlineEnabled: outlineToggle.checked,
  });
}

function syncColorDialog() {
  const color = state.color || {};
  primaryColor.value = color.primary || '#ffffff';
  outlineColor.value = color.outline || '#000000';
  outlineToggle.checked = color.outlineEnabled !== false;
  primaryHex.textContent = primaryColor.value;
  outlineHex.textContent = outlineColor.value;
  updateSwatchSelection(primarySwatches, primaryColor.value);
  updateSwatchSelection(outlineSwatches, outlineColor.value);
  outlineColor.disabled = !outlineToggle.checked;
  for (const swatch of outlineSwatches.children) swatch.disabled = !outlineToggle.checked;
}

colorBtn.addEventListener('click', () => {
  if (colorBtn.disabled) return;
  syncColorDialog();
  openDialog(colorModal, primaryColor);
});

colorCloseBtn.addEventListener('click', () => closeDialog(colorModal));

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

let libraryItems = null;
let libraryRequest = 0;

function libraryMessage(text) {
  const message = document.createElement('p');
  message.className = 'library-empty';
  message.setAttribute('role', 'status');
  message.textContent = text;
  libraryContent.replaceChildren(message);
}

async function openLibrary() {
  const request = ++libraryRequest;
  libraryItems = null;
  librarySearch.value = '';
  libraryMessage('正在读取准星库…');
  openDialog(libraryModal, librarySearch);
  try {
    const items = await window.crosshairAPI.listLibrary();
    if (request !== libraryRequest) return;
    libraryItems = items || [];
    renderLibrary();
  } catch {
    if (request === libraryRequest) libraryMessage('读取准星库失败，请关闭后重新打开。');
  }
}

function markLibraryItemAdded(button) {
  if (button.classList.contains('added')) return;
  button.classList.add('added');
  const name = button.querySelector('.lib-name').textContent;
  button.title = `「${name}」已加入，点击可再次添加一份`;
  button.setAttribute('aria-label', button.title);
  const tag = document.createElement('span');
  tag.className = 'added-tag';
  tag.textContent = '已加入';
  button.appendChild(tag);
}

function renderLibrary() {
  if (!libraryItems) return;
  const query = librarySearch.value.trim().toLowerCase();
  const enabledSha1s = new Set((state && state.crosshairs || []).map((c) => c.sha1).filter(Boolean));
  libraryContent.innerHTML = '';

  const groups = new Map();
  for (const item of libraryItems) {
    if (query && !item.name.toLowerCase().includes(query) && !item.group.toLowerCase().includes(query)) continue;
    if (!groups.has(item.group)) groups.set(item.group, []);
    groups.get(item.group).push(item);
  }

  if (!groups.size) {
    libraryMessage(query ? '没有找到匹配的准星，请更换名称或分类。' : '准星库为空。');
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
      const el = document.createElement('button');
      el.type = 'button';
      el.className = 'lib-item';
      el.dataset.sha1 = item.sha1 || '';
      el.title = `添加「${item.name}」`;
      el.setAttribute('aria-label', el.title);

      const img = document.createElement('img');
      img.src = fileUrl(item.file);
      img.alt = '';
      img.draggable = false;

      const name = document.createElement('span');
      name.className = 'lib-name';
      name.textContent = item.name;

      el.appendChild(img);
      el.appendChild(name);

      if (enabledSha1s.has(item.sha1)) markLibraryItemAdded(el);
      el.addEventListener('click', async () => {
        if (el.getAttribute('aria-busy') === 'true') return;
        el.setAttribute('aria-busy', 'true');
        try {
          const result = await window.crosshairAPI.addFromLibrary(item);
          if (!result?.ok) throw new Error(result?.error || '加入失败');
          showToast(`已加入「${item.name}」`);
          // 就地更新所有同内容的条目，保留搜索、滚动位置和键盘焦点。
          for (const button of libraryContent.querySelectorAll('.lib-item')) {
            if (button === el || (item.sha1 && button.dataset.sha1 === item.sha1)) markLibraryItemAdded(button);
          }
        } catch (error) {
          showToast(error.message || '加入失败', true);
        } finally {
          el.removeAttribute('aria-busy');
        }
      });
      grid.appendChild(el);
    }
    section.appendChild(grid);
    libraryContent.appendChild(section);
  }
}

libraryBtn.addEventListener('click', openLibrary);
librarySearch.addEventListener('input', renderLibrary);
// 关闭图库时释放节点，重新打开会重建（节点不再随弹窗一直保留）
function closeLibrary() {
  ++libraryRequest;
  libraryContent.replaceChildren();
  libraryItems = null;
  librarySearch.value = '';
  closeDialog(libraryModal);
}

libraryCloseBtn.addEventListener('click', closeLibrary);
for (const [dialog, dismiss] of [
  [colorModal, () => closeDialog(colorModal)],
  [confirmModal, closeConfirm],
  [libraryModal, closeLibrary],
]) {
  dialog.addEventListener('cancel', (event) => {
    event.preventDefault();
    dismiss();
  });
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog) dismiss();
  });
}

/* ---------- 初始化 ---------- */

window.crosshairAPI.getState().then(render);
window.crosshairAPI.onStateChanged(render);
