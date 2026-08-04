'use strict';

const {
  app, BrowserWindow, Tray, Menu, globalShortcut, ipcMain, dialog, screen, nativeImage,
} = require('electron');
const path = require('path');
const fs = require('fs');
const fsp = require('fs/promises');

const APP_NAME = 'crosshair';
app.setName(APP_NAME);

const isSmokeTest = process.argv.includes('--smoke-test');

const BUILTIN_META = [
  { id: 'cross', name: '经典十字' },
  { id: 'plus', name: '加号' },
  { id: 'dot', name: '圆点' },
  { id: 'circle', name: '圆环' },
  { id: 'circlecross', name: '圆环十字' },
  { id: 'crosshair', name: '瞄准刻度' },
  { id: 'chevron', name: '四角箭标' },
  { id: 'tshape', name: 'T 形' },
  { id: 'triangle', name: '三角' },
  { id: 'gapdot', name: '间隔加点' },
];

const CROSSHAIRS_DIR = path.join(__dirname, 'crosshairs');
const TRAY_ICON = path.join(__dirname, 'assets', 'custom-tray.png');
const PRELOAD = path.join(__dirname, 'preload.js');

const MIME_EXT = { 'image/png': '.png', 'image/svg+xml': '.svg' };

let store = null;
let tray = null;
let managerWindow = null;
let overlayWindows = [];
let isVisible = true;
let rebuildTimer = null;
let topmostTimer = null;

const userDir = () => path.join(app.getPath('userData'), 'user-crosshairs');

const clamp = (v, min, max) => Math.min(max, Math.max(min, v));

/* ---------------- 数据层 ---------------- */

async function initStore() {
  const { default: Store } = await import('electron-store');
  store = new Store({
    name: 'config',
    defaults: {
      activeCrosshair: 'cross',
      crosshairSize: 100,
      crosshairOpacity: 100,
      visible: true,
      launchAtStartup: false,
      crosshairOffsetX: 0,
      crosshairOffsetY: 0,
      baseOffsetX: 0,
      baseOffsetY: 0,
      crosshairBlur: 100,
      crosshairColor: '#ffffff',
      crosshairOutline: '#000000',
      crosshairOutlineEnabled: true,
      customCrosshairs: [],
    },
  });
  await fsp.mkdir(userDir(), { recursive: true });
}

function builtinList() {
  return BUILTIN_META.map((m) => ({
    id: m.id,
    name: m.name,
    source: 'builtin',
    file: path.join(CROSSHAIRS_DIR, `${m.id}.svg`),
  }));
}

function customList() {
  return (store.get('customCrosshairs') || []).map((c) => ({
    id: c.id,
    name: c.name,
    source: 'custom',
    file: path.join(userDir(), c.fileName),
  }));
}

function allCrosshairs() {
  return [...builtinList(), ...customList()];
}

function getActive() {
  const id = store.get('activeCrosshair');
  return allCrosshairs().find((c) => c.id === id) || builtinList()[0];
}

function buildState() {
  return {
    visible: isVisible,
    size: store.get('crosshairSize'),
    opacity: store.get('crosshairOpacity'),
    launchAtStartup: store.get('launchAtStartup'),
    offset: {
      x: store.get('crosshairOffsetX'),
      y: store.get('crosshairOffsetY'),
    },
    baseOffset: {
      x: store.get('baseOffsetX'),
      y: store.get('baseOffsetY'),
    },
    blur: store.get('crosshairBlur'),
    color: {
      primary: store.get('crosshairColor'),
      outline: store.get('crosshairOutline'),
      outlineEnabled: store.get('crosshairOutlineEnabled'),
    },
    active: getActive(),
    crosshairs: allCrosshairs(),
  };
}

function broadcast() {
  const state = buildState();
  const targets = [...overlayWindows];
  if (managerWindow && !managerWindow.isDestroyed()) targets.push(managerWindow);
  for (const win of targets) {
    if (!win.isDestroyed()) win.webContents.send('crosshair:state-changed', state);
  }
}

/* ---------------- 窗口 ---------------- */

function createOverlays() {
  for (const win of overlayWindows) {
    if (!win.isDestroyed()) win.destroy();
  }
  overlayWindows = [];
  for (const display of screen.getAllDisplays()) {
    const bounds = display.bounds;
    const win = new BrowserWindow({
      x: bounds.x,
      y: bounds.y,
      width: bounds.width,
      height: bounds.height,
      transparent: true,
      frame: false,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      hasShadow: false,
      focusable: false,
      skipTaskbar: true,
      show: isVisible,
      backgroundColor: '#00000000',
      webPreferences: {
        preload: PRELOAD,
        contextIsolation: true,
        nodeIntegration: false,
        backgroundThrottling: false,
      },
    });
    win.setMenu(null);
    win.setAlwaysOnTop(true, 'screen-saver');
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    win.setIgnoreMouseEvents(true, { forward: true });
    win.loadFile(path.join(__dirname, 'src', 'overlay.html'));
    overlayWindows.push(win);
  }
}

function scheduleRebuild() {
  clearTimeout(rebuildTimer);
  rebuildTimer = setTimeout(createOverlays, 500);
}

function openManager() {
  if (managerWindow && !managerWindow.isDestroyed()) {
    managerWindow.show();
    managerWindow.focus();
    return;
  }
  managerWindow = new BrowserWindow({
    width: 980,
    height: 700,
    minWidth: 760,
    minHeight: 540,
    title: 'Crosshair 准星管理',
    autoHideMenuBar: true,
    backgroundColor: '#17181c',
    webPreferences: {
      preload: PRELOAD,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  managerWindow.setMenu(null);
  managerWindow.loadFile(path.join(__dirname, 'src', 'manager.html'));
  managerWindow.on('closed', () => {
    managerWindow = null;
  });
}

/* ---------------- 托盘与快捷键 ---------------- */

function updateTrayMenu() {
  if (!tray) return;
  const menu = Menu.buildFromTemplate([
    { label: isVisible ? '隐藏准星' : '显示准星', click: () => setVisible(!isVisible) },
    { label: '下一个准星', click: () => nextCrosshair() },
    { type: 'separator' },
    { label: '管理准星...', click: () => openManager() },
    {
      label: '开机启动',
      type: 'checkbox',
      checked: !!store.get('launchAtStartup'),
      click: (item) => setLaunchAtStartup(item.checked),
    },
    { type: 'separator' },
    {
      label: '退出',
      click: () => {
        app.quit();
      },
    },
  ]);
  tray.setContextMenu(menu);
}

function createTray() {
  const icon = nativeImage.createFromPath(TRAY_ICON);
  tray = new Tray(icon);
  tray.setToolTip('Crosshair 准星覆盖');
  tray.on('click', () => openManager());
  updateTrayMenu();
}

// 置顶守卫：定期强制覆盖窗口回到最顶层（对抗游戏/系统把 z-order 压低的情况）
function enforceTopmost() {
  for (const win of overlayWindows) {
    if (win.isDestroyed() || !win.isVisible()) continue;
    win.setAlwaysOnTop(true, 'screen-saver');
    win.moveTop();
  }
}

function startTopmostGuard() {
  stopTopmostGuard();
  enforceTopmost();
  topmostTimer = setInterval(enforceTopmost, 2000);
}

function stopTopmostGuard() {
  if (topmostTimer) {
    clearInterval(topmostTimer);
    topmostTimer = null;
  }
}

function registerShortcuts() {
  globalShortcut.register('CommandOrControl+Shift+X', () => setVisible(!isVisible));
  globalShortcut.register('CommandOrControl+Shift+Z', () => nextCrosshair());
}

/* ---------------- 业务操作 ---------------- */

function setVisible(v) {
  isVisible = !!v;
  store.set('visible', isVisible);
  for (const win of overlayWindows) {
    if (win.isDestroyed()) continue;
    if (isVisible) win.showInactive();
    else win.hide();
  }
  if (isVisible) {
    enforceTopmost();
  }
  updateTrayMenu();
  broadcast();
}

function nextCrosshair() {
  const list = allCrosshairs();
  if (!list.length) return;
  const idx = list.findIndex((c) => c.id === store.get('activeCrosshair'));
  const next = list[(idx + 1) % list.length];
  store.set('activeCrosshair', next.id);
  broadcast();
}

function setActive(id) {
  if (allCrosshairs().some((c) => c.id === id)) {
    store.set('activeCrosshair', id);
    broadcast();
  }
}

function setSize(value) {
  store.set('crosshairSize', clamp(Math.round(Number(value) || 100), 0, 100));
  broadcast();
}

function setOpacity(value) {
  store.set('crosshairOpacity', clamp(Math.round(Number(value) || 100), 10, 100));
  broadcast();
}

function setOffset(offset) {
  const safe = offset || {};
  store.set('crosshairOffsetX', clamp(Math.round(Number(safe.x) || 0), -800, 800));
  store.set('crosshairOffsetY', clamp(Math.round(Number(safe.y) || 0), -800, 800));
  broadcast();
}

function setColor(color) {
  const safe = color || {};
  const hex = /^#[0-9a-fA-F]{6}$/;
  if (hex.test(String(safe.primary || ''))) store.set('crosshairColor', String(safe.primary).toLowerCase());
  if (hex.test(String(safe.outline || ''))) store.set('crosshairOutline', String(safe.outline).toLowerCase());
  store.set('crosshairOutlineEnabled', safe.outlineEnabled !== false);
  broadcast();
}

function setBlur(value) {
  store.set('crosshairBlur', clamp(Math.round(Number(value) || 100), 0, 100));
  broadcast();
}

// 以当前位置为新的中心：把基准偏移 + 当前微调固化为基础偏移，微调归零，准星位置不变
function setCenter() {
  const bx = clamp(store.get('baseOffsetX') + store.get('crosshairOffsetX'), -1600, 1600);
  const by = clamp(store.get('baseOffsetY') + store.get('crosshairOffsetY'), -1600, 1600);
  store.set('baseOffsetX', bx);
  store.set('baseOffsetY', by);
  store.set('crosshairOffsetX', 0);
  store.set('crosshairOffsetY', 0);
  broadcast();
}

function setLaunchAtStartup(value) {
  const enabled = !!value;
  app.setLoginItemSettings({ openAtLogin: enabled });
  store.set('launchAtStartup', enabled);
  updateTrayMenu();
  broadcast();
}

/* ---------------- 导入 / 删除 ---------------- */

function sanitizeFileName(rawName) {
  const base = path.basename(String(rawName || '').trim());
  const cleaned = base.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').replace(/\.+$/, '').trim();
  return cleaned || 'crosshair';
}

async function importFromData({ name, dataUrl }) {
  const match = /^data:([^;,]+);base64,(.+)$/s.exec(dataUrl || '');
  if (!match) throw new Error('无效的图片数据');
  const mime = match[1].toLowerCase();
  const ext = MIME_EXT[mime];
  if (!ext) throw new Error('仅支持 PNG / SVG 格式');
  const buf = Buffer.from(match[2], 'base64');
  if (!buf.length) throw new Error('图片内容为空');

  const base = sanitizeFileName(name).replace(/\.(png|svg)$/i, '');
  let fileName = `${base}${ext}`;
  let counter = 1;
  const dir = userDir();
  while (fs.existsSync(path.join(dir, fileName))) {
    fileName = `${base}_${counter}${ext}`;
    counter += 1;
  }
  await fsp.writeFile(path.join(dir, fileName), buf);

  const id = `custom_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
  const customs = store.get('customCrosshairs') || [];
  customs.push({ id, name: base + ext, fileName });
  store.set('customCrosshairs', customs);
  store.set('activeCrosshair', id);
  broadcast();
  return { ok: true, id };
}

async function importDialog() {
  const owner = managerWindow && !managerWindow.isDestroyed() ? managerWindow : undefined;
  const result = await dialog.showOpenDialog(owner, {
    title: '导入准星',
    buttonLabel: '导入',
    filters: [{ name: '准星图片', extensions: ['png', 'svg'] }],
    properties: ['openFile', 'multiSelections'],
  });
  if (result.canceled || !result.filePaths.length) return { canceled: true };
  const results = [];
  for (const file of result.filePaths) {
    try {
      const data = await fsp.readFile(file);
      const ext = path.extname(file).toLowerCase();
      const mime = ext === '.svg' ? 'image/svg+xml' : 'image/png';
      results.push(await importFromData({ name: path.basename(file), dataUrl: `data:${mime};base64,${data.toString('base64')}` }));
    } catch (error) {
      results.push({ ok: false, error: error.message });
    }
  }
  return { ok: true, results };
}

async function removeCrosshair(id) {
  const customs = store.get('customCrosshairs') || [];
  const item = customs.find((c) => c.id === id);
  if (!item) return { ok: false, error: '内置准星不可删除' };
  try {
    await fsp.unlink(path.join(userDir(), item.fileName));
  } catch {
    /* 文件可能已不存在，忽略 */
  }
  store.set('customCrosshairs', customs.filter((c) => c.id !== id));
  if (store.get('activeCrosshair') === id) store.set('activeCrosshair', 'cross');
  broadcast();
  return { ok: true };
}

/* ---------------- IPC ---------------- */

function registerIpc() {
  ipcMain.handle('crosshair:get-state', () => buildState());
  ipcMain.handle('crosshair:set-active', (_event, id) => setActive(id));
  ipcMain.handle('crosshair:set-size', (_event, value) => setSize(value));
  ipcMain.handle('crosshair:set-opacity', (_event, value) => setOpacity(value));
  ipcMain.handle('crosshair:set-offset', (_event, offset) => setOffset(offset));
  ipcMain.handle('crosshair:set-blur', (_event, value) => setBlur(value));
  ipcMain.handle('crosshair:set-center', () => setCenter());
  ipcMain.handle('crosshair:set-color', (_event, color) => setColor(color));
  ipcMain.handle('crosshair:get-svg-text', async (_event, file) => {
    const p = path.resolve(String(file || ''));
    const allowedDirs = [path.resolve(CROSSHAIRS_DIR), path.resolve(userDir())];
    const allowed = allowedDirs.some((d) => p.toLowerCase().startsWith(d.toLowerCase() + path.sep));
    if (!allowed || !p.toLowerCase().endsWith('.svg')) return '';
    try {
      return await fsp.readFile(p, 'utf8');
    } catch {
      return '';
    }
  });
  ipcMain.handle('crosshair:set-visible', (_event, value) => setVisible(!!value));
  ipcMain.handle('crosshair:import-dialog', () => importDialog());
  ipcMain.handle('crosshair:import-data', (_event, payload) => importFromData(payload));
  ipcMain.handle('crosshair:delete', (_event, id) => removeCrosshair(id));
  ipcMain.handle('crosshair:set-launch-at-startup', (_event, value) => setLaunchAtStartup(!!value));
  ipcMain.handle('crosshair:open-manager', () => openManager());
}

/* ---------------- 应用生命周期 ---------------- */

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => openManager());

  app.whenReady().then(async () => {
    await initStore();

    // 与系统实际的开机启动状态保持同步
    const loginSettings = app.getLoginItemSettings();
    if (loginSettings.openAtLogin) store.set('launchAtStartup', true);

    createTray();
    registerShortcuts();
    registerIpc();
    createOverlays();
    startTopmostGuard();

    screen.on('display-added', scheduleRebuild);
    screen.on('display-removed', scheduleRebuild);
    screen.on('display-metrics-changed', scheduleRebuild);

    if (isSmokeTest) {
      setTimeout(() => {
        console.log('SMOKE_OK');
        app.quit();
      }, 4000);
    }
  });

  // 托盘应用：关闭所有窗口时不退出
  app.on('window-all-closed', () => {
    /* 保持后台运行 */
  });

  app.on('will-quit', () => {
    stopTopmostGuard();
    globalShortcut.unregisterAll();
  });
}