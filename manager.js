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
const xValue = document.getElementById('xValue');
const ySlider = document.getElementById('ySlider');
const yValue = document.getElementById('yValue');
const resetOffsetBtn = document.getElementById('resetOffsetBtn');

let state = null;
let toastTimer = null;

function fileUrl(filePath) {
  return 'file://' + encodeURI(filePath.replace(/\\/g, '/'));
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
    img.src = fileUrl(cross.file);
    img.alt = cross.name;
    img.draggable = false;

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
  const offset = state.offset || { x: 0, y: 0 };
  xSlider.value = Number(offset.x) || 0;
  xValue.textContent = (Number(offset.x) || 0) + 'px';
  ySlider.value = Number(offset.y) || 0;
  yValue.textContent = (Number(offset.y) || 0) + 'px';
}

function render(stateData) {
  state = stateData;
  applyControls();
  renderGrid();
}

/* ---------- 交互 ---------- */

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

xSlider.addEventListener('input', () => {
  xValue.textContent = xSlider.value + 'px';
  window.crosshairAPI.setOffset({ x: Number(xSlider.value), y: Number(ySlider.value) });
});

ySlider.addEventListener('input', () => {
  yValue.textContent = ySlider.value + 'px';
  window.crosshairAPI.setOffset({ x: Number(xSlider.value), y: Number(ySlider.value) });
});

resetOffsetBtn.addEventListener('click', () => {
  window.crosshairAPI.setOffset({ x: 0, y: 0 });
});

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

/* ---------- 拖放导入 ---------- */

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