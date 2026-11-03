// 给基线版本（HEAD）的 main.js 注入探针入口，仅用于内存测量。
// 只添加一个在 --memory-probe-run 时才执行的入口分支，不改变应用正常行为。
// 用法: node scripts/patch-baseline-hook.js
'use strict';

const fs = require('fs');
const path = require('path');

const target = path.join(__dirname, '..', 'main.js');
const anchor = '/* ---------------- 应用生命周期 ---------------- */';
const gotLockAnchor = 'const gotLock = isSmokeTest ? true : app.requestSingleInstanceLock();';
const gotLockPatched = 'const gotLock = isSmokeTest || isProbeChild ? true : app.requestSingleInstanceLock();';

const hook = `/* ---------------- 内存基线探针入口（仅测量用，见 scripts/memory-probe.js） ---------------- */

// 探针子进程自己驱动启动流程，因此跳过应用生命周期（否则 IPC 会被注册两次）
const isProbeChild = process.argv.includes('--memory-probe-run');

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

`;

let text = fs.readFileSync(target, 'utf8');
if (text.includes('startScenario')) {
  console.log('已存在探针入口，跳过');
  process.exit(0);
}
const nl = text.includes('\r\n') ? '\r\n' : '\n';
const idx = text.indexOf(anchor);
if (idx < 0) {
  console.error('找不到锚点，无法注入: ' + anchor);
  process.exit(1);
}
if (!text.includes(gotLockAnchor)) {
  console.error('找不到单实例锁锚点，无法注入: ' + gotLockAnchor);
  process.exit(1);
}
text = text.split(gotLockAnchor).join(gotLockPatched);
// 探针子进程不注册应用生命周期（与优化版 main.js 的 isProbeChild 分支一致）
const tailAnchor = 'if (!gotLock) {' + nl + '  app.quit();' + nl + '} else {';
if (!text.includes(tailAnchor)) {
  console.error('找不到 gotLock 分支结构，无法注入探针分支');
  process.exit(1);
}
text = text.replace(
  tailAnchor,
  'if (!gotLock) {' + nl + '  app.quit();' + nl + '} else if (isProbeChild) {' + nl +
    '  /* 探针模式：不注册应用生命周期，交给 scripts/memory-probe.js */' + nl + '} else {',
);
const block = hook.split('\n').join(nl);
text = text.slice(0, text.indexOf(anchor)) + block + text.slice(text.indexOf(anchor));
fs.writeFileSync(target, text);
console.log('已注入探针入口并让探针模式跳过应用生命周期');
