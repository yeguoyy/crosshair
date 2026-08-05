// 渲染验证脚本：截图 overlay 与 manager 页面（仅开发用）
'use strict';
const { app, BrowserWindow, ipcMain } = require('electron');
const path = require('path');
const fs = require('fs');

const root = path.join(__dirname, '..');
const PRELOAD = path.join(root, 'preload.js');

function fileUrl(p) {
  return 'file://' + encodeURI(p.replace(/\\/g, '/'));
}

const crosshairs = ['cross', 'plus', 'dot', 'circle', 'circlecross', 'crosshair', 'chevron', 'tshape', 'triangle', 'gapdot'].map((id) => ({
  id,
  name: id,
  source: 'builtin',
  file: path.join(root, 'crosshairs', id + '.svg'),
}));
crosshairs.push({ id: 'custom_test', name: 'my_custom.png', source: 'custom', file: path.join(root, 'assets', 'icon.png') });

const state = {
  visible: true,
  size: 140,
  opacity: 90,
  launchAtStartup: false,
  offset: { x: 60, y: 40 },
  baseOffset: { x: 0, y: 0 },
  blur: 100,
  color: { primary: '#4d96ff', outline: '#000000', outlineEnabled: true },
  active: crosshairs[0],
  crosshairs,
};

ipcMain.handle('crosshair:get-state', () => state);
for (const name of ['crosshair:set-active', 'crosshair:set-size', 'crosshair:set-opacity', 'crosshair:set-visible', 'crosshair:set-launch-at-startup']) {
  ipcMain.handle(name, () => {});
}
ipcMain.handle('crosshair:import-dialog', () => ({ canceled: true }));
ipcMain.handle('crosshair:set-color', () => {});
ipcMain.handle('crosshair:set-blur', () => {});
ipcMain.handle('crosshair:set-center', () => {});
ipcMain.handle('crosshair:get-svg-text', async (_event, file) => {
  try {
    return await require('fs').promises.readFile(file, 'utf8');
  } catch {
    return '';
  }
});
ipcMain.handle('crosshair:import-data', () => ({ ok: true }));
ipcMain.handle('crosshair:delete', () => ({ ok: true }));
ipcMain.handle('crosshair:list-library', () => [
  { id: 'lib_1', name: '三角形', file: path.join(root, 'assets', '准星图片', '简单形状', '三角形.png'), group: '简单形状' },
  { id: 'lib_2', name: '圆点', file: path.join(root, 'assets', '准星图片', '简单形状', '圆点.png'), group: '简单形状' },
  { id: 'lib_3', name: 'chevron', file: path.join(root, 'crosshairs', 'chevron.svg'), group: '内置' },
]);
ipcMain.handle('crosshair:add-from-library', () => ({ ok: true }));

app.whenReady().then(async () => {
  const overlay = new BrowserWindow({
    width: 480, height: 360, transparent: true, frame: false, show: true,
    webPreferences: { preload: PRELOAD, contextIsolation: true },
  });
  await overlay.loadFile(path.join(root, 'src', 'overlay.html'));
  await new Promise((r) => setTimeout(r, 900));
  fs.writeFileSync(path.join(root, 'render-overlay.png'), (await overlay.webContents.capturePage()).toPNG());

  const manager = new BrowserWindow({
    width: 980, height: 700, show: true,
    webPreferences: { preload: PRELOAD, contextIsolation: true },
  });
  await manager.loadFile(path.join(root, 'src', 'manager.html'));
  await new Promise((r) => setTimeout(r, 1200));
  fs.writeFileSync(path.join(root, 'render-manager.png'), (await manager.webContents.capturePage()).toPNG());

  console.log('CAPTURED');
  app.quit();
});