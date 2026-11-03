'use strict';

// Each renderer keeps its own cache. Include the content hash because an imported
// filename can be reused after deleting its previous copy.
const svgSourceCache = new Map();

function fileUrl(filePath) {
  const normalized = filePath.replace(/\\/g, '/');
  const escaped = encodeURI(normalized).replace(/#/g, '%23').replace(/\?/g, '%3F');
  if (escaped.startsWith('//')) return 'file:' + escaped;
  return (escaped.startsWith('/') ? 'file://' : 'file:///') + escaped;
}

async function thumbUrl(cross, color = {}) {
  if (!/\.svg$/i.test(cross.file)) return fileUrl(cross.file);
  let entry = svgSourceCache.get(cross.file);
  if (!entry || entry.hash !== cross.sha1) {
    entry = { hash: cross.sha1, text: window.crosshairAPI.getSvgText(cross.file) };
    svgSourceCache.set(cross.file, entry);
  }
  const source = await entry.text;
  if (!source) return '';
  const primary = color.primary || '#ffffff';
  const outline = color.outlineEnabled === false ? 'none' : (color.outline || '#000000');
  const svg = source.replace(/\b(stroke|fill)=(["'])(#ffffff|#000000)\2/gi,
    (_, attribute, quote, original) => attribute + '=' + quote + (original.toLowerCase() === '#ffffff' ? primary : outline) + quote);
  return 'data:image/svg+xml;utf8,' + encodeURIComponent(svg);
}

// Ignore old reads if the active preset changes before an SVG finishes loading.
function createImageRenderer(image) {
  let lastSourceKey;
  return function renderImage(state) {
    image.style.width = state.size + 'px';
    image.style.height = state.size + 'px';
    image.style.opacity = state.opacity / 100;
    image.style.filter = state.blur < 100 ? 'blur(' + ((100 - state.blur) * 0.03) + 'px)' : 'none';
    const active = state.active;
    const key = active ? JSON.stringify([active.file, active.sha1, state.color]) : '';
    if (lastSourceKey === key) return;
    lastSourceKey = key;
    image.hidden = true;
    image.removeAttribute('src');
    if (active) {
      thumbUrl(active, state.color).then((url) => {
        if (lastSourceKey === key && url) {
          image.src = url;
          image.hidden = false;
        }
      });
    }
  };
}
