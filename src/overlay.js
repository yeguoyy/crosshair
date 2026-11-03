'use strict';

const image = document.getElementById('crosshair');
const renderImage = createImageRenderer(image);

function render(state) {
  if (!state) return;
  renderImage(state);
  const base = state.baseOffset || { x: 0, y: 0 };
  const offset = state.offset || { x: 0, y: 0 };
  const x = base.x + offset.x;
  const y = -(base.y + offset.y);
  image.style.transform = 'translate(' + x + 'px, ' + y + 'px)';
}

window.crosshairAPI.getState().then(render);
window.crosshairAPI.onStateChanged(render);
