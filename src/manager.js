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

    const name = document.createElement('div');
    name.className = 'name';
    name.textContent = cross.name;

    const tag = document.createElement('span');
    tag.className = 'tag' + (cross.source === 'custom' ? ' custom' : '');
    tag.textContent = cross.source === 'custom' ? '自定义' : '内置';

    card.appendChild(img);
    card.appendChild(name);
    card.appendChild(tag);

    card.addEventListener('click', () => {
      if (cross.id !== activeId) window.crosshairAPI.setActive(cross.id);
    });

    if (cross.source === 'custom') {
      const del = document.createElement('button');
      del.className = 'delete';
      del.textContent = '✕';
      del.title = '删除该准星';
      del.addEventListener('click', (event) => {
        event.stopPropagation();
        if (window.confirm(`确定删除准星「${cross.name}」吗？`)) {
          window.crosshairAPI.remove(cross.id).then((result) => {
            if (result && result.ok) showToast(`已删除「${cross.name}」`);
            else showToast(result && result.error ? result.error : '删除失败', true);
          });
        }
      });
      card.appendChild(del);
    }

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
  const value = Math.round(Number(xInput.value) || 0);
  xSlider.value = value;
  xInput.value = value;
  sendOffset();
});

ySlider.addEventListener('input', () => {
  yInput.value = ySlider.value;
  sendOffset();
});

yInput.addEventListener('change', () => {
  const value = Math.round(Number(yInput.value) || 0);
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
  window.crosshairAPI.setOffset({ x: 0, y: 0 });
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

/* ---------- 初始化 ---------- */

window.crosshairAPI.getState().then(render);
window.crosshairAPI.onStateChanged(render);