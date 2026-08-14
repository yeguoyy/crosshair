'use strict';

const img = document.getElementById('crosshair');
const svgTextCache = new Map();
let currentUrl = '';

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

async function renderSource(cross, color) {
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

async function render(state) {
  if (!state) return;
  const size = Number(state.size) || 0;
  const opacity = Number(state.opacity);
  img.style.width = size + 'px';
  img.style.height = size + 'px';
  img.style.opacity = Number.isFinite(opacity) ? opacity / 100 : 1;

  const base = state.baseOffset || { x: 0, y: 0 };
  const offset = state.offset || { x: 0, y: 0 };
  const tx = (Number(base.x) || 0) + (Number(offset.x) || 0);
  const ty = -((Number(base.y) || 0) + (Number(offset.y) || 0));
  img.style.transform = 'translate(' + tx + 'px, ' + ty + 'px)';

  const blurValue = Number(state.blur);
  if (Number.isFinite(blurValue)) {
    const blurPx = blurValue >= 100 ? 0 : ((100 - blurValue) / 100) * 3;
    img.style.filter = blurPx > 0 ? 'blur(' + blurPx.toFixed(2) + 'px)' : 'none';
  }

  if (state.active && state.active.file) {
    const url = await renderSource(state.active, state.color || {});
    if (currentUrl !== url) {
      currentUrl = url;
      img.src = url;
    }
  }
}

window.crosshairAPI.getState().then(render);
window.crosshairAPI.onStateChanged(render);