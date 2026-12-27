'use strict';

const {
  app, BrowserWindow, Tray, Menu, globalShortcut, ipcMain, dialog, screen, nativeImage, net, shell,
} = require('electron');
const { spawn } = require('child_process');
const { once } = require('events');
const { Updater } = require('./src/updater');
const { RELEASES } = require('./src/releases');
const path = require('path');
const crypto = require('crypto');
const fs = require('fs');
const fsp = require('fs/promises');

/* ---------------- 内存基线探针入口（开发/验收用） ----------------
 * 只有显式传入 --memory-probe-run 时才会在文件末尾把启动流程交给探针脚本
 * （scripts/memory-probe.js）。正常启动时不注册任何探针逻辑，路径完全不变。
 * 探针以 Electron 入口启动，本文件是它的入口模块，因此这样注入可避免循环 require。
 */
const isProbeChild = process.argv.includes('--memory-probe-run');

const APP_NAME = 'crosshair';
app.setName(APP_NAME);

const isSmokeTest = process.argv.includes('--smoke-test');

if (isSmokeTest) {
  // smoke 测试使用隔离的临时数据目录，避免污染真实配置
  app.setPath('userData', path.join(app.getPath('temp'), 'crosshair-smoke-' + Date.now()));
}

const BUILTIN_META = [
  { id: 'cross', name: '经典十字' },
  { id: 'plus', name: '加号' },
  { id: 'dot', name: '圆点' },
  { id: 'circle', name: '圆环' },
  { id: 'circlecross', name: '圆环十字' },
  { id: 'crosshair', name: '瞄准刻度' },
  { id: 'caret', name: '上尖角 ^' },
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
let updater = null;
let tray = null;
let managerWindow = null;
let overlayWindows = [];
let isVisible = true;
let rebuildTimer = null;
let topmostTimer = null;

const userDir = () => path.join(app.getPath('userData'), 'user-crosshairs');
const importedLibraryDir = () => path.join(app.getPath('userData'), 'library', '导入');

const profileDefaults = {
  crosshairSize: 100,
  crosshairOpacity: 100,
  crosshairBlur: 100,
  crosshairOffsetX: 0,
  crosshairOffsetY: 0,
  crosshairColor: '#ffffff',
  crosshairOutline: '#000000',
  crosshairOutlineEnabled: true,
};

const clamp = (v, min, max) => Math.min(max, Math.max(min, v));
const fileSha1 = (buf) => crypto.createHash('sha1').update(buf).digest('hex');
const shaCache = new Map();
async function hashFile(file) {
  try {
    const st = await fsp.stat(file);
    const key = file + '|' + st.size + '|' + st.mtimeMs;
    if (shaCache.has(key)) return shaCache.get(key);
    const sha = fileSha1(await fsp.readFile(file));
    shaCache.set(key, sha);
    return sha;
  } catch {
    return null;
  }
}

/* ---------------- 数据层 ---------------- */

async function initStore() {
  const { default: Store } = await import('electron-store');
  store = new Store({
    name: 'config',
    defaults: {
      activeCrosshair: 'cross',
      ...profileDefaults,
      visible: true,
      launchAtStartup: false,
      baseOffsetX: 0,
      baseOffsetY: 0,
      customCrosshairs: [],
      enabledCrosshairs: [],
      skipDeleteConfirm: false,
    },
  });
  updater = new Updater({
    current: { version: app.getVersion(), versionCode: require('./package.json').versionCode },
    cache: new Store({ name: 'updates', clearInvalidConfig: true }),
    directory: path.join(app.getPath('userData'), 'updates'),
    request: (url, options) => net.fetch(url, { ...options, credentials: 'omit' }),
    notify: (state) => {
      managerWindow?.webContents.send('updates:state', state);
      if (state.phase === 'idle') updateTrayMenu();
    },
    install: async (file) => {
      const installer = spawn(file, [], { detached: true, stdio: 'ignore' });
      await once(installer, 'spawn');
      installer.unref();
      app.quit();
    },
  });
  await fsp.mkdir(userDir(), { recursive: true });
}

function enabledDir() {
  return path.join(app.getPath('userData'), 'enabled');
}

function enabledList() {
  return (store.get('enabledCrosshairs') || []).map((c) => ({
    id: c.id,
    name: c.name,
    source: c.source || 'builtin',
    file: path.join(enabledDir(), c.fileName),
    sha1: c.sha1 || null,
    settings: c.settings || null,
  }));
}

function allCrosshairs() {
  return enabledList();
}

function getActive() {
  const list = enabledList();
  const id = store.get('activeCrosshair');
  return list.find((c) => c.id === id) || list[0] || null;
}

async function walkLibrary(dir, group, items) {
  let entries;
  try {
    entries = await fsp.readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      await walkLibrary(full, entry.name, items);
    } else if (/\.(png|svg)$/i.test(entry.name)) {
      const id = 'lib_' + crypto.createHash('sha1').update(full.toLowerCase()).digest('hex').slice(0, 12);
      const sha1 = await hashFile(full);
      items.push({ id, name: entry.name.replace(/\.(png|svg)$/i, ''), file: full, group, sha1 });
    }
  }
}

async function scanLibrary() {
  const items = [];
  await walkLibrary(CROSSHAIRS_DIR, '内置', items);
  await walkLibrary(path.join(__dirname, 'assets', '准星图片'), '准星图片', items);
  await walkLibrary(importedLibraryDir(), '导入', items);
  return items;
}

function buildState() {
  return {
    version: app.getVersion(),
    visible: isVisible,
    dragging: !!(dragWindow && !dragWindow.isDestroyed()),
    size: store.get('crosshairSize'),
    opacity: store.get('crosshairOpacity'),
    launchAtStartup: store.get('launchAtStartup'),
    skipDeleteConfirm: !!store.get('skipDeleteConfirm'),
    offset: {
      x: dragOffset ? dragOffset.x : store.get('crosshairOffsetX'),
      y: dragOffset ? dragOffset.y : store.get('crosshairOffsetY'),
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
    crosshairs: enabledList(),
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
    // Windows 会把普通窗口限制在工作区内（不含任务栏），导致准星偏离屏幕中心；setBounds 强制覆盖完整屏幕
    win.setBounds(display.bounds);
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
  const { width, height } = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workAreaSize;
  managerWindow = new BrowserWindow({
    width: Math.min(1100, width),
    height: Math.min(780, height),
    minWidth: Math.min(760, width),
    minHeight: Math.min(540, height),
    title: 'Crosshair 准星工作台',
    autoHideMenuBar: true,
    backgroundColor: '#121618',
    webPreferences: {
      preload: PRELOAD,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  managerWindow.setMenu(null);
  // 探针子进程里带上标记，便于 scripts/memory-probe.js 使用只在测试时可用的钩子
  managerWindow.loadFile(
    path.join(__dirname, 'src', 'manager.html'),
    isProbeChild ? { search: 'probe=1' } : undefined,
  );
  managerWindow.on('closed', () => {
    managerWindow = null;
  });
}

/* ---------------- 托盘与快捷键 ---------------- */

function showUpdates() {
  openManager();
  const contents = managerWindow.webContents;
  const show = () => contents.send('updates:open');
  if (contents.isLoadingMainFrame()) contents.once('did-finish-load', show);
  else show();
}

function updateTrayMenu() {
  if (!tray) return;
  const menu = Menu.buildFromTemplate([
    { label: isVisible ? '隐藏准星' : '显示准星', click: () => setVisible(!isVisible) },
    { label: '下一个准星', click: () => nextCrosshair() },
    ...(dragWindow && !dragWindow.isDestroyed()
      ? [
        { label: '确定拖拽位置', click: () => confirmDrag() },
        { label: '取消拖拽', click: () => cancelDrag() },
      ]
      : [{ label: '拖拽定位', click: () => startDrag() }]),
    { type: 'separator' },
    { label: '管理准星...', click: () => openManager() },
    { label: updater.state.unread ? '更新消息 · 有新版本' : '更新消息...', click: showUpdates },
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
  if (!isVisible) cancelDrag();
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
  setActive(next.id);
}

function setActive(id) {
  if (id === store.get('activeCrosshair')) return;
  const target = allCrosshairs().find((c) => c.id === id);
  if (!target) return;
  saveActiveSettings();
  store.set('activeCrosshair', id);
  applySettings(target);
  broadcast();
}

function currentSettings() {
  return {
    size: store.get('crosshairSize'),
    opacity: store.get('crosshairOpacity'),
    blur: store.get('crosshairBlur'),
    offsetX: store.get('crosshairOffsetX'),
    offsetY: store.get('crosshairOffsetY'),
    color: {
      primary: store.get('crosshairColor'),
      outline: store.get('crosshairOutline'),
      outlineEnabled: store.get('crosshairOutlineEnabled'),
    },
  };
}

function saveActiveSettings() {
  const enabled = store.get('enabledCrosshairs') || [];
  const entry = enabled.find((c) => c.id === store.get('activeCrosshair'));
  if (!entry) return;
  entry.settings = currentSettings();
  store.set('enabledCrosshairs', enabled);
}

function applySettings(entry) {
  const settings = entry?.settings || {};
  store.set({
    crosshairSize: settings.size ?? profileDefaults.crosshairSize,
    crosshairOpacity: settings.opacity ?? profileDefaults.crosshairOpacity,
    crosshairBlur: settings.blur ?? profileDefaults.crosshairBlur,
    crosshairOffsetX: settings.offsetX ?? profileDefaults.crosshairOffsetX,
    crosshairOffsetY: settings.offsetY ?? profileDefaults.crosshairOffsetY,
    crosshairColor: settings.color?.primary ?? profileDefaults.crosshairColor,
    crosshairOutline: settings.color?.outline ?? profileDefaults.crosshairOutline,
    crosshairOutlineEnabled: settings.color?.outlineEnabled ?? profileDefaults.crosshairOutlineEnabled,
  });
}

function clampPercent(value, max) {
  const number = Number(value ?? 100);
  return Number.isNaN(number) ? 100 : clamp(Math.round(number), 0, max);
}

function setSize(value) {
  store.set('crosshairSize', clampPercent(value, 150));
  saveActiveSettings();
  broadcast();
}

function setOpacity(value) {
  store.set('crosshairOpacity', clamp(Math.round(Number(value) || 100), 10, 100));
  saveActiveSettings();
  broadcast();
}

function setOffset(offset) {
  const safe = offset || {};
  store.set('crosshairOffsetX', clamp(Math.round((Number(safe.x) || 0) * 10) / 10, -800, 800));
  store.set('crosshairOffsetY', clamp(Math.round((Number(safe.y) || 0) * 10) / 10, -800, 800));
  saveActiveSettings();
  broadcast();
}

function setColor(color) {
  const safe = color || {};
  const hex = /^#[0-9a-fA-F]{6}$/;
  if (hex.test(String(safe.primary || ''))) store.set('crosshairColor', String(safe.primary).toLowerCase());
  if (hex.test(String(safe.outline || ''))) store.set('crosshairOutline', String(safe.outline).toLowerCase());
  store.set('crosshairOutlineEnabled', safe.outlineEnabled !== false);
  saveActiveSettings();
  broadcast();
}

function setBlur(value) {
  store.set('crosshairBlur', clampPercent(value, 100));
  saveActiveSettings();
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
  saveActiveSettings();
  broadcast();
}

function resetCenter() {
  store.set('baseOffsetX', 0);
  store.set('baseOffsetY', 0);
  store.set('crosshairOffsetX', 0);
  store.set('crosshairOffsetY', 0);
  saveActiveSettings();
  broadcast();
}

function setLaunchAtStartup(value) {
  const enabled = !!value;
  app.setLoginItemSettings({ openAtLogin: enabled });
  store.set('launchAtStartup', enabled);
  updateTrayMenu();
  broadcast();
}

/* ---------------- 拖拽定位 ---------------- */

let dragWindow = null;
let dragStartOffset = null;
let dragDisplay = null;
let dragOffset = null;
let dragGrabDelta = null;
const DRAG_RING_SIZE = 180;

function crosshairScreenPosition() {
  const bounds = dragDisplay || screen.getPrimaryDisplay().bounds;
  const ox = dragOffset ? dragOffset.x : store.get('crosshairOffsetX');
  const oy = dragOffset ? dragOffset.y : store.get('crosshairOffsetY');
  return {
    x: bounds.x + bounds.width / 2 + store.get('baseOffsetX') + ox,
    y: bounds.y + bounds.height / 2 - store.get('baseOffsetY') - oy,
  };
}

function startDrag() {
  if (dragWindow && !dragWindow.isDestroyed()) return;
  if (!isVisible) setVisible(true);
  dragDisplay = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).bounds;
  dragStartOffset = {
    x: store.get('crosshairOffsetX'),
    y: store.get('crosshairOffsetY'),
  };
  const pos = crosshairScreenPosition();
  const win = new BrowserWindow({
    x: Math.round(pos.x - DRAG_RING_SIZE / 2),
    y: Math.round(pos.y - DRAG_RING_SIZE / 2),
    width: DRAG_RING_SIZE,
    height: DRAG_RING_SIZE,
    transparent: true,
    frame: false,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    hasShadow: false,
    skipTaskbar: true,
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
  win.loadFile(path.join(__dirname, 'src', 'drag.html'));
  dragWindow = win;
  win.on('closed', () => {
    if (dragWindow === win) dragWindow = null;
  });
  updateTrayMenu();
  broadcast();
}

function handleDragStart(mouseX, mouseY) {
  if (!dragWindow || !dragStartOffset) return;
  dragDisplay = screen.getDisplayNearestPoint({ x: Number(mouseX) || 0, y: Number(mouseY) || 0 }).bounds;
  const pos = crosshairScreenPosition();
  dragGrabDelta = {
    x: Number(mouseX) - pos.x,
    y: Number(mouseY) - pos.y,
  };
}

function handleDragMove(mouseX, mouseY) {
  if (!dragWindow || !dragStartOffset) return;
  dragDisplay = screen.getDisplayNearestPoint({ x: Number(mouseX) || 0, y: Number(mouseY) || 0 }).bounds;
  const bounds = dragDisplay;
  const cx = bounds.x + bounds.width / 2;
  const cy = bounds.y + bounds.height / 2;
  const grabX = dragGrabDelta ? dragGrabDelta.x : 0;
  const grabY = dragGrabDelta ? dragGrabDelta.y : 0;
  const targetX = Number(mouseX) - grabX;
  const targetY = Number(mouseY) - grabY;
  const x = clamp(Math.round((targetX - cx - store.get('baseOffsetX')) * 10) / 10, -3000, 3000);
  const y = clamp(Math.round((cy - store.get('baseOffsetY') - targetY) * 10) / 10, -3000, 3000);
  dragOffset = { x, y };
  const pos = crosshairScreenPosition();
  dragWindow.setBounds({
    x: Math.round(pos.x - DRAG_RING_SIZE / 2),
    y: Math.round(pos.y - DRAG_RING_SIZE / 2),
    width: DRAG_RING_SIZE,
    height: DRAG_RING_SIZE,
  });
  broadcast();
}

function closeDragWindow() {
  if (dragWindow && !dragWindow.isDestroyed()) dragWindow.destroy();
  dragWindow = null;
  dragStartOffset = null;
  dragDisplay = null;
  dragGrabDelta = null;
}

function confirmDrag() {
  if (dragOffset) {
    store.set('crosshairOffsetX', dragOffset.x);
    store.set('crosshairOffsetY', dragOffset.y);
  }
  dragOffset = null;
  closeDragWindow();
  saveActiveSettings();
  updateTrayMenu();
  broadcast();
}

function cancelDrag() {
  dragOffset = null;
  closeDragWindow();
  updateTrayMenu();
  broadcast();
}

/* ---------------- 导入 / 删除 ---------------- */

const DEFAULT_IDS = ['cross', 'plus', 'dot', 'gapdot'];
const DEFAULT_NAMES = {
  cross: '经典十字',
  plus: '加号',
  dot: '圆点',
  gapdot: '圆环间隔加点',
};

async function initEnabled() {
  const dir = enabledDir();
  await fsp.mkdir(dir, { recursive: true });
  let enabled = store.get('enabledCrosshairs') || [];
  // null 表示用户主动清空列表，只有首次启动或待迁移的旧配置才填充默认准星。
  if (!enabled.length && store.get('activeCrosshair') !== null) {
    for (const id of DEFAULT_IDS) {
      try {
        await fsp.copyFile(path.join(CROSSHAIRS_DIR, id + '.svg'), path.join(dir, id + '.svg'));
        const sha1 = await hashFile(path.join(dir, id + '.svg'));
        enabled.push({ id, name: DEFAULT_NAMES[id], fileName: id + '.svg', source: 'builtin', sha1 });
      } catch {
        /* 忽略单个失败 */
      }
    }
    // 迁移旧版本导入的准星
    const oldCustoms = store.get('customCrosshairs') || [];
    for (const c of oldCustoms) {
      try {
        const src = path.join(userDir(), c.fileName);
        if (!fs.existsSync(src)) continue;
        const fileName = await uniqueFileName(dir, c.fileName);
        await fsp.copyFile(src, path.join(dir, fileName));
        const sha1 = await hashFile(path.join(dir, fileName));
        enabled.push({ id: c.id, name: c.name, fileName, source: 'library', sha1 });
      } catch {
        /* 忽略 */
      }
    }
    store.set('enabledCrosshairs', enabled);
  }
  // 为旧数据补齐内容哈希（一次性迁移）
  let migrated = false;
  for (const c of enabled) {
    if (!c.sha1) {
      try {
        c.sha1 = await hashFile(path.join(dir, c.fileName));
        migrated = true;
      } catch {
        /* 忽略 */
      }
    }
  }
  if (migrated) store.set('enabledCrosshairs', enabled);
  const active = store.get('activeCrosshair');
  const selected = enabled.find((c) => c.id === active) || enabled[0];
  const selectedId = selected?.id ?? null;
  if (active !== selectedId) {
    store.set('activeCrosshair', selectedId);
    applySettings(selected);
  }
}

async function uniqueFileName(dir, name) {
  const ext = path.extname(name);
  const base = name.slice(0, name.length - ext.length) || 'crosshair';
  let fileName = name;
  let counter = 1;
  while (fs.existsSync(path.join(dir, fileName))) {
    fileName = base + '_' + counter + ext;
    counter += 1;
  }
  return fileName;
}

async function addFromLibrary(libItem) {
  if (!libItem || !libItem.file) return { ok: false, error: '无效的库条目' };
  try {
    const dir = enabledDir();
    const fileName = await uniqueFileName(dir, path.basename(libItem.file));
    await fsp.copyFile(libItem.file, path.join(dir, fileName));
    const sha1 = await hashFile(libItem.file);
    const id = 'x_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
    const enabled = store.get('enabledCrosshairs') || [];
    enabled.push({ id, name: libItem.name, fileName, source: libItem.group === '内置' ? 'builtin' : 'library', sha1, settings: currentSettings() });
    store.set('enabledCrosshairs', enabled);
    if (enabled.length === 1) setActive(id);
    else broadcast();
    return { ok: true, id };
  } catch (error) {
    return { ok: false, error: error.message };
  }
}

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
  const rawName = base + ext;

  // 导入原件随用户配置保存，升级程序或移除启用项后仍能从图库找回。
  const libDir = importedLibraryDir();
  await fsp.mkdir(libDir, { recursive: true });
  const libFileName = await uniqueFileName(libDir, rawName);
  await fsp.writeFile(path.join(libDir, libFileName), buf);

  // 2) 复制一份到启用目录并加入列表
  const enabledFileName = await uniqueFileName(enabledDir(), rawName);
  await fsp.writeFile(path.join(enabledDir(), enabledFileName), buf);

  const id = 'imp_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  const enabled = store.get('enabledCrosshairs') || [];
  enabled.push({ id, name: rawName, fileName: enabledFileName, source: 'import', sha1: fileSha1(buf), settings: currentSettings() });
  store.set('enabledCrosshairs', enabled);
  setActive(id);
  return { ok: true, id, libraryFile: path.join(libDir, libFileName) };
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
  const item = enabledList().find((c) => c.id === id);
  if (!item) return { ok: false, error: '准星不存在' };
  try {
    await fsp.unlink(item.file);
  } catch {
    /* 文件可能已不存在，忽略 */
  }
  const enabled = store.get('enabledCrosshairs') || [];
  const index = enabled.findIndex((c) => c.id === id);
  if (index < 0) return { ok: true };
  enabled.splice(index, 1);
  if (store.get('activeCrosshair') === id) {
    const next = enabled[index] || enabled[0];
    store.set({ enabledCrosshairs: enabled, activeCrosshair: next?.id ?? null });
    applySettings(next);
  } else {
    store.set('enabledCrosshairs', enabled);
  }
  broadcast();
  return { ok: true };
}

async function readSvgText(file) {
  const p = path.resolve(String(file || ''));
  const allowedDirs = [
    path.resolve(CROSSHAIRS_DIR),
    path.resolve(userDir()),
    path.resolve(enabledDir()),
    path.resolve(importedLibraryDir()),
    path.resolve(__dirname, 'assets', '准星图片', '导入'),
  ];
  const allowed = allowedDirs.some((d) => p.toLowerCase().startsWith(d.toLowerCase() + path.sep));
  if (!allowed || !p.toLowerCase().endsWith('.svg')) return '';
  try {
    return await fsp.readFile(p, 'utf8');
  } catch {
    return '';
  }
}
function renameCrosshair(id, newName) {
  const enabled = store.get('enabledCrosshairs') || [];
  const entry = enabled.find((c) => c.id === id);
  const name = String(newName || '').trim();
  if (!entry || !name) return { ok: false, error: '名称不能为空' };
  entry.name = name;
  store.set('enabledCrosshairs', enabled);
  broadcast();
  return { ok: true };
}

/* ---------------- IPC ---------------- */

function registerIpc() {
  const updateActions = {
    state: () => updater.state,
    check: () => updater.check(),
    read: () => updater.markRead(),
    download: () => updater.download(),
    install: () => updater.installReady(),
    releases: () => shell.openExternal(RELEASES),
  };
  for (const [action, run] of Object.entries(updateActions)) {
    ipcMain.handle('updates:' + action, (event) => {
      if (event.sender === managerWindow?.webContents && event.senderFrame === event.sender.mainFrame) {
        return run();
      }
    });
  }
  ipcMain.handle('crosshair:get-state', () => buildState());
  ipcMain.handle('crosshair:list-library', () => scanLibrary());
  ipcMain.handle('crosshair:add-from-library', (_event, item) => addFromLibrary(item));
  ipcMain.handle('crosshair:set-active', (_event, id) => setActive(id));
  ipcMain.handle('crosshair:set-size', (_event, value) => setSize(value));
  ipcMain.handle('crosshair:set-opacity', (_event, value) => setOpacity(value));
  ipcMain.handle('crosshair:set-offset', (_event, offset) => setOffset(offset));
  ipcMain.handle('crosshair:set-blur', (_event, value) => setBlur(value));
  ipcMain.handle('crosshair:set-center', () => setCenter());
  ipcMain.handle('crosshair:reset-center', () => resetCenter());
  ipcMain.handle('crosshair:set-color', (_event, color) => setColor(color));
  ipcMain.handle('crosshair:get-svg-text', (_event, file) => readSvgText(file));
  ipcMain.handle('crosshair:set-visible', (_event, value) => setVisible(!!value));
  ipcMain.handle('crosshair:import-dialog', () => importDialog());
  ipcMain.handle('crosshair:import-data', (_event, payload) => importFromData(payload));
  ipcMain.handle('crosshair:delete', (_event, id) => removeCrosshair(id));
  ipcMain.handle('crosshair:set-launch-at-startup', (_event, value) => setLaunchAtStartup(!!value));
  ipcMain.handle('crosshair:rename', (_event, id, name) => renameCrosshair(id, name));
  ipcMain.handle('crosshair:set-skip-delete-confirm', (_event, value) => {
    store.set('skipDeleteConfirm', !!value);
  });
  ipcMain.handle('crosshair:start-drag', () => startDrag());
  ipcMain.handle('crosshair:drag-start', (_event, x, y) => handleDragStart(x, y));
  ipcMain.handle('crosshair:drag-move', (_event, dx, dy) => handleDragMove(dx, dy));
  ipcMain.handle('crosshair:drag-confirm', () => confirmDrag());
  ipcMain.handle('crosshair:drag-cancel', () => cancelDrag());
  ipcMain.handle('crosshair:open-manager', () => openManager());
}

// smoke 测试使用隔离数据目录，跳过单实例锁，避免与正在运行的应用冲突
// 探针子进程由 scripts/memory-probe-child.js 自己驱动启动流程，这里不注册生命周期
const gotLock = isSmokeTest || isProbeChild ? true : app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else if (isProbeChild) {
  /* 探针模式：不注册任何应用生命周期，全部交给 scripts/memory-probe-child.js */
} else {
  app.on('second-instance', () => openManager());

  app.whenReady().then(async () => {
    await initStore();
    await initEnabled();
    isVisible = store.get('visible');

    // 与系统实际的开机启动状态保持同步
    const loginSettings = app.getLoginItemSettings();
    if (loginSettings.openAtLogin) store.set('launchAtStartup', true);

    createTray();
    registerShortcuts();
    registerIpc();
    createOverlays();
    startTopmostGuard();
    if (!isSmokeTest) updater.check(true);

    screen.on('display-added', scheduleRebuild);
    screen.on('display-removed', scheduleRebuild);
    screen.on('display-metrics-changed', scheduleRebuild);

    if (isSmokeTest) {
      setTimeout(async () => {
        let failures = 0;
        for (const c of enabledList()) {
          if (!c.file.toLowerCase().endsWith('.svg')) continue;
          const text = await readSvgText(c.file);
          if (!text) {
            failures += 1;
            console.log('SVG_LOAD_FAIL: ' + c.file);
          }
        }
        try {
          nextCrosshair();
          const list = enabledList();
          if (list.length > 1) setActive(list[1].id);
        } catch (error) {
          failures += 1;
          console.log('SWITCH_FAIL: ' + error.message);
        }
        const lib = await scanLibrary();
        const builtinLib = lib.filter((i) => i.group === '内置');
        for (const c of enabledList()) {
          if (!c.sha1) {
            failures += 1;
            console.log('SHA_MISSING: ' + c.name);
          }
          if (c.source === 'builtin' && !builtinLib.some((i) => i.sha1 && i.sha1 === c.sha1)) {
            failures += 1;
            console.log('SHA_MISMATCH: ' + c.name);
          }
        }
        // 每准星独立设置：保存与切换应用
        try {
          const list = enabledList();
          if (list.length > 1) {
            const first = list[0];
            const second = list[1];
            // 确定初始状态，避免受上次运行残留影响
            store.set('activeCrosshair', first.id);
            store.set('crosshairSize', 100);
            store.set('crosshairOpacity', 100);
            store.set('crosshairBlur', 100);
            store.set('crosshairOffsetX', 0);
            store.set('crosshairOffsetY', 0);
            setSize(37);
            setOpacity(66);
            setOffset({ x: 12, y: -8 });
            setBlur(80);
            const saved = (store.get('enabledCrosshairs') || []).find((c) => c.id === first.id);
            if (!saved || !saved.settings || saved.settings.size !== 37 || saved.settings.opacity !== 66 || saved.settings.offsetX !== 12 || saved.settings.offsetY !== -8 || saved.settings.blur !== 80) {
              failures += 1;
              console.log('SETTINGS_SAVE_FAIL');
            }
            const arr = store.get('enabledCrosshairs') || [];
            const secondEntry = arr.find((c) => c.id === second.id);
            secondEntry.settings = { size: 23, opacity: 44, blur: 55, offsetX: 3, offsetY: -3 };
            store.set('enabledCrosshairs', arr);
            setActive(second.id);
            if (store.get('crosshairSize') !== 23 || store.get('crosshairOpacity') !== 44 || store.get('crosshairBlur') !== 55 || store.get('crosshairOffsetX') !== 3 || store.get('crosshairOffsetY') !== -3) {
              failures += 1;
              console.log('SETTINGS_APPLY_FAIL');
            }
            // 切回第一个，应恢复其自己的设置
            setActive(first.id);
            if (store.get('crosshairSize') !== 37 || store.get('crosshairOpacity') !== 66 || store.get('crosshairBlur') !== 80 || store.get('crosshairOffsetX') !== 12 || store.get('crosshairOffsetY') !== -8) {
              failures += 1;
              console.log('SETTINGS_RESTORE_FAIL');
            }
          }
        } catch (error) {
          failures += 1;
          console.log('SETTINGS_FAIL: ' + error.message);
        }
        setSize(150);
        if (store.get('crosshairSize') !== 150) {
          failures += 1;
          console.log('SIZE150_FAIL');
        }
        // 拖拽定位
        try {
          const beforeX = store.get('crosshairOffsetX');
          const beforeY = store.get('crosshairOffsetY');
          const bx = store.get('baseOffsetX');
          const by = store.get('baseOffsetY');
          startDrag();
          const disp = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).bounds;
          const cx = disp.x + disp.width / 2;
          const cy = disp.y + disp.height / 2;
          // 鼠标移到「当前准星位置 + (右 5.5, 上 3.5)」处，准星应绝对跟随到该位置
          handleDragStart(cx + bx + beforeX, cy - by - beforeY);
          handleDragMove(cx + bx + beforeX + 5.5, cy - by - beforeY - 3.5);
          confirmDrag();
          const expectX = Math.round((beforeX + 5.5) * 10) / 10;
          const expectY = Math.round((beforeY + 3.5) * 10) / 10;
          if (store.get('crosshairOffsetX') !== expectX || store.get('crosshairOffsetY') !== expectY) {
            failures += 1;
            console.log('DRAG_FAIL');
          }
        } catch (error) {
          failures += 1;
          console.log('DRAG_FAIL: ' + error.message);
        }
        // 取消拖拽：应恢复到拖拽前的位置
        try {
          const bx2 = store.get('baseOffsetX');
          const by2 = store.get('baseOffsetY');
          const beforeX2 = store.get('crosshairOffsetX');
          const beforeY2 = store.get('crosshairOffsetY');
          const disp2 = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).bounds;
          const cx2 = disp2.x + disp2.width / 2;
          const cy2 = disp2.y + disp2.height / 2;
          startDrag();
          handleDragStart(cx2 + bx2 + beforeX2, cy2 - by2 - beforeY2);
          handleDragMove(cx2 + bx2 + beforeX2 + 77, cy2 - by2 - beforeY2 - 66);
          cancelDrag();
          if (store.get('crosshairOffsetX') !== beforeX2 || store.get('crosshairOffsetY') !== beforeY2) {
            failures += 1;
            console.log('DRAG_CANCEL_FAIL');
          }
        } catch (error) {
          failures += 1;
          console.log('DRAG_CANCEL_FAIL: ' + error.message);
        }
        if (failures) {
          console.log('SMOKE_FAIL');
          app.exit(1);
        } else {
          console.log('SMOKE_OK');
          app.quit();
        }
      }, 4000);
    }
  });

  // 托盘应用：关闭所有窗口时不退出
  app.on('window-all-closed', () => {
    /* 保持后台运行 */
  });

  app.on('will-quit', () => {
    if (dragWindow && !dragWindow.isDestroyed()) dragWindow.destroy();
    dragWindow = null;
    stopTopmostGuard();
    globalShortcut.unregisterAll();
  });
}

/* ---------------- 内存探针引导（仅 --memory-probe-run 时注册） ---------------- */

// 探针以 Electron 入口启动时，本文件就是它的入口模块；此处把启动流程交给探针驱动。
// 正常启动时这段不会执行，应用生命周期与函数引用都保持不变。
if (isProbeChild) {
  require('./scripts/memory-probe.js').startScenario({
    initStore,
    initEnabled,
    enabledList,
    buildState,
    broadcast,
    createTray,
    registerShortcuts,
    registerIpc,
    createOverlays,
    startTopmostGuard,
    stopTopmostGuard,
    openManager,
    setVisible,
    setActive,
    setSize,
    setOpacity,
    setOffset,
    setBlur,
    setColor,
    setCenter,
    resetCenter,
    startDrag,
    confirmDrag,
    cancelDrag,
    nextCrosshair,
    scanLibrary,
    readSvgText,
  });
}
