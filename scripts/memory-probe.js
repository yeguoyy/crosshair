// 内存基线探针（开发/验收用，不参与打包，不修改应用行为）
//
// 用法：
//   node scripts/memory-probe.js --reps 3 --wait 60 --out memory-reports
//   node scripts/memory-probe.js --fast        # 快速冒烟：1 次、20s 等待、跳过空闲观察
//
// 每个 rep 都重新冷启动一次应用（保证冷启动口径），按交接文档 B1-B8 场景采集
// app.getAppMetrics() 与 Windows 进程计数器，写出 JSON 报告。
//
// 同一个文件也有“子进程运行”模式：main.js 在检测到 --memory-probe-run 时会
// require 本文件并调用 startScenario(mainApi)，用 mainApi 里的启动流程把应用跑起来
// 再执行场景。这样只有一个探针文件，不存在循环 require。
//
// 注意：本机环境可能预设 ELECTRON_RUN_AS_NODE=1，会让 electron.exe 退化成纯 Node
// （app 不可用）。编排进程会主动为子进程清除该变量。
'use strict';

const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');

const ROOT = path.join(__dirname, '..');
const ELECTRON_BIN = require('electron');

/* ==================================================================
 * 第一部分：子进程场景运行器（由 main.js 调用 startScenario）
 * ================================================================== */

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function median(values) {
  const list = values.filter((v) => typeof v === 'number' && Number.isFinite(v));
  if (!list.length) return null;
  const sorted = [...list].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
}

function stat(values) {
  const list = values.filter((v) => typeof v === 'number' && Number.isFinite(v));
  if (!list.length) return { n: 0, median: null, min: null, max: null };
  return { n: list.length, median: median(list), min: Math.min(...list), max: Math.max(...list) };
}

const medianStat = (values) => stat(values).median;

function sumNullable(values) {
  const list = values.filter((v) => typeof v === 'number' && Number.isFinite(v));
  if (!list.length) return null;
  return list.reduce((a, b) => a + b, 0);
}

function parseRunOptions(argv) {
  const out = {
    wait: 60,
    idle: 600,
    dragSeconds: 60,
    cycles: 10,
    out: path.join(ROOT, 'memory-reports'),
    tag: 'run',
    skipIdle: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = () => argv[++i];
    if (arg === '--probe-wait') out.wait = parseInt(next(), 10) || 60;
    else if (arg === '--probe-idle') out.idle = parseInt(next(), 10) || 600;
    else if (arg === '--probe-drag-seconds') out.dragSeconds = parseInt(next(), 10) || 60;
    else if (arg === '--probe-cycles') out.cycles = parseInt(next(), 10) || 0;
    else if (arg === '--probe-out') out.out = path.resolve(next());
    else if (arg === '--probe-tag') out.tag = String(next());
    else if (arg === '--probe-log') out.logPath = path.resolve(next());
    else if (arg === '--probe-skip-idle') out.skipIdle = true;
  }
  if (!out.logPath) out.logPath = path.join(out.out, `live-${out.tag}.txt`);
  out.startedAt = new Date().toISOString();
  return out;
}

function makeEnvironment(app, screen) {
  const os = require('os');
  const primaryId = screen.getPrimaryDisplay().id;
  const displays = screen.getAllDisplays().map((d) => ({
    id: d.id,
    bounds: d.bounds,
    size: d.size,
    workAreaSize: d.workAreaSize,
    scaleFactor: d.scaleFactor,
    areaPx: d.size.width * d.size.height,
    primary: d.id === primaryId,
  }));
  return {
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    node: process.versions.node,
    v8: process.versions.v8,
    platform: process.platform,
    arch: process.arch,
    release: os.release(),
    cpus: os.cpus().length,
    totalMemBytes: os.totalmem(),
    appPath: ROOT,
    appVersion: app.getVersion(),
    displayCount: displays.length,
    totalPixelArea: displays.reduce((sum, d) => sum + d.areaPx, 0),
    displays,
  };
}

// WorkingSetPrivate 对应用户在任务管理器里看到的“内存”私有工作集；
// PrivateBytes 是进程私有提交量。两者与 app.getAppMetrics() 的 workingSetSize
// 分开报告，不混用、不相加成单一数字。
function readWindowsCounters(pids) {
  return new Promise((resolve) => {
    if (process.platform !== 'win32' || !pids.length) {
      resolve({ ok: false, reason: 'not-windows-or-no-pids', rows: {} });
      return;
    }
    const filter = pids.map((p) => `IDProcess=${p}`).join(' or ');
    const script =
      '$ProgressPreference="SilentlyContinue";' +
      `$rows = Get-CimInstance Win32_PerfRawData_PerfProc_Process -Filter "${filter}" -ErrorAction SilentlyContinue |` +
      ' Select-Object IDProcess,Name,WorkingSetPrivate,PrivateBytes,WorkingSet;' +
      'if ($rows) { ConvertTo-Json -InputObject @($rows) -Compress } else { "[]" }';
    const ps = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    let settled = false;
    const done = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };
    const timer = setTimeout(() => {
      try {
        ps.kill();
      } catch {
        /* 忽略 */
      }
      done({ ok: false, reason: 'wmi-timeout', rows: {} });
    }, 20000);
    ps.stdout.on('data', (d) => {
      stdout += d.toString('utf8');
    });
    ps.stderr.on('data', (d) => {
      stderr += d.toString('utf8');
    });
    ps.on('error', (error) => done({ ok: false, reason: error.message, rows: {} }));
    ps.on('close', () => {
      const text = stdout.trim();
      if (!text) {
        done({ ok: false, reason: stderr.trim() || 'empty-output', rows: {} });
        return;
      }
      try {
        const parsed = JSON.parse(text);
        const list = Array.isArray(parsed) ? parsed : [parsed];
        const rows = {};
        for (const row of list) {
          if (!row || row.IDProcess === undefined || row.IDProcess === null) continue;
          rows[Number(row.IDProcess)] = {
            name: row.Name || null,
            workingSetPrivate: typeof row.WorkingSetPrivate === 'number' ? row.WorkingSetPrivate : null,
            privateBytes: typeof row.PrivateBytes === 'number' ? row.PrivateBytes : null,
            workingSet: typeof row.WorkingSet === 'number' ? row.WorkingSet : null,
          };
        }
        done({ ok: true, reason: null, rows });
      } catch (error) {
        done({ ok: false, reason: 'parse: ' + error.message, rows: {} });
      }
    });
  });
}

function collectSample(phase, kind, label) {
  const electron = require('electron');
  const { app } = electron;
  const metrics = app.getAppMetrics();
  const pidUrls = new Map();
  try {
    for (const wc of electron.webContents.getAllWebContents()) {
      const pid = wc.getOSProcessId();
      if (!pidUrls.has(pid)) pidUrls.set(pid, []);
      pidUrls.get(pid).push(wc.getURL());
    }
  } catch {
    /* 窗口可能正在销毁，忽略 */
  }
  const processes = metrics.map((m) => {
    const memory = m.memory || {};
    return {
      pid: m.pid,
      type: m.type,
      name: m.name || null,
      serviceName: m.serviceName || null,
      workingSetSize: memory.workingSetSize === undefined ? null : memory.workingSetSize,
      peakWorkingSetSize: memory.peakWorkingSetSize === undefined ? null : memory.peakWorkingSetSize,
      privateBytes: memory.privateBytes === undefined ? null : memory.privateBytes,
      cpuPercent: m.cpu ? m.cpu.percentCPUUsage : null,
      urls: pidUrls.get(m.pid) || [],
    };
  });
  return {
    phase,
    kind,
    label: label || null,
    at: new Date().toISOString(),
    pidCount: processes.length,
    pids: processes.map((p) => p.pid),
    processes,
    totals: {
      workingSetSize: sumNullable(processes.map((p) => p.workingSetSize)),
      peakWorkingSetSizeSum: sumNullable(processes.map((p) => p.peakWorkingSetSize)),
      privateBytes: sumNullable(processes.map((p) => p.privateBytes)),
    },
  };
}

// 测试专用注入：驱动准星库弹窗，并给 DOM 节点打标以证明“节点是否被复用/重建”。
const LIB_HELPER = `(() => {
  if (!window.__probeStampSet) window.__probeStampSet = new Set();
  let seq = window.__probeSeq || 0;
  const api = {
    open() { document.getElementById('libraryBtn').click(); },
    close() { document.getElementById('libraryCloseBtn').click(); },
    closeByOverlay() {
      const modal = document.getElementById('libraryModal');
      modal.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    },
    search(text) {
      const el = document.getElementById('librarySearch');
      el.value = text;
      el.dispatchEvent(new Event('input', { bubbles: true }));
    },
    stamp() {
      const imgs = Array.from(document.querySelectorAll('#libraryContent .lib-item img'));
      let stamped = 0;
      for (const img of imgs) {
        if (!img.__probeStamp) {
          img.__probeStamp = 's' + (++seq) + '_' + Math.random().toString(36).slice(2, 7);
          window.__probeStampSet.add(img.__probeStamp);
          stamped += 1;
        }
      }
      window.__probeSeq = seq;
      return { total: imgs.length, stamped, liveStamps: window.__probeStampSet.size };
    },
    allStamps() { return window.__probeStampSet.size; },
    stats() {
      const content = document.getElementById('libraryContent');
      const items = content ? Array.from(content.querySelectorAll('.lib-item')) : [];
      const imgs = items.map((el) => el.querySelector('img')).filter(Boolean);
      return {
        hidden: document.getElementById('libraryModal').classList.contains('hidden'),
        items: items.length,
        imgs: imgs.length,
        deferred: imgs.filter((i) => i.dataset && i.dataset.src).length,
        loaded: imgs.filter((i) => i.complete && i.naturalWidth > 0).length,
        broken: items.filter((el) => el.classList.contains('load-error')).length,
        stamped: imgs.filter((i) => i.__probeStamp).length,
        addedTags: content ? content.querySelectorAll('.added-tag').length : 0,
        children: content ? content.childElementCount : 0,
        scrollTop: content ? content.scrollTop : null,
        scrollHeight: content ? content.scrollHeight : null,
      };
    },
    scrollToBottom() {
      const content = document.getElementById('libraryContent');
      content.scrollTop = content.scrollHeight;
    },
    scrollToTop() {
      document.getElementById('libraryContent').scrollTop = 0;
    },
    clickItemByName(name) {
      const items = Array.from(document.querySelectorAll('#libraryContent .lib-item'));
      const target = items.find((el) => {
        const n = el.querySelector('.lib-name');
        return n && n.textContent === name;
      });
      if (!target) return false;
      target.click();
      return true;
    },
    addedNames() {
      return Array.from(document.querySelectorAll('#libraryContent .lib-item.added .lib-name')).map((n) => n.textContent);
    },
    tooltip(name) {
      const items = Array.from(document.querySelectorAll('#libraryContent .lib-item'));
      const target = items.find((el) => {
        const n = el.querySelector('.lib-name');
        return n && n.textContent === name;
      });
      return target ? target.title : null;
    },
    measureLoads(ms) {
      const imgs = Array.from(document.querySelectorAll('#libraryContent .lib-item img'));
      let fired = 0;
      const onEvent = () => { fired += 1; };
      for (const img of imgs) {
        img.addEventListener('load', onEvent);
        img.addEventListener('error', onEvent);
      }
      return new Promise((resolve) => {
        setTimeout(() => {
          for (const img of imgs) {
            img.removeEventListener('load', onEvent);
            img.removeEventListener('error', onEvent);
          }
          resolve({ watched: imgs.length, events: fired, complete: imgs.filter((i) => i.complete).length });
        }, ms);
      });
    },
    stampGrid() {
      const cards = Array.from(document.querySelectorAll('#grid .card'));
      let stamped = 0;
      for (const card of cards) {
        if (!card.__probeStamp) {
          card.__probeStamp = 'g' + (++seq) + '_' + Math.random().toString(36).slice(2, 7);
          stamped += 1;
        }
      }
      window.__probeSeq = seq;
      return { total: cards.length, stamped };
    },
    gridStats() {
      const cards = Array.from(document.querySelectorAll('#grid .card'));
      return {
        cards: cards.length,
        stamped: cards.filter((c) => c.__probeStamp).length,
        imgs: document.querySelectorAll('#grid .card img').length,
        active: document.querySelectorAll('#grid .card.active').length,
        activeName: (() => {
          const el = document.querySelector('#grid .card.active .name');
          return el ? el.textContent : null;
        })(),
      };
    },
    scrollBox() {
      const content = document.getElementById('libraryContent');
      return content
        ? { clientHeight: content.clientHeight, scrollHeight: content.scrollHeight,
            scrollable: content.scrollHeight > content.clientHeight + 8 }
        : null;
    },
    // 不依赖滚动事件投递：先把内容滚到中部，再调用管理器里的可见性结算
    settleVisible() {
      const hooks = window.__crosshairProbeHooks;
      if (!hooks || typeof hooks.settleVisible !== 'function') return { available: false };
      const content = document.getElementById('libraryContent');
      content.scrollTop = Math.round(content.scrollHeight * 0.5);
      const loaded = hooks.settleVisible();
      return { available: true, scrolledTo: content.scrollTop, loaded };
    },
    frameProbe() { return window.__probeObs; },
    // 用 elementFromPoint 独立核对：视口内命中的图片是否真的已经拿到 src
    visibilityAudit() {
      const content = document.getElementById('libraryContent');
      const rect = content.getBoundingClientRect();
      let inViewport = 0;
      let inViewportLoaded = 0;
      let inViewportDeferred = 0;
      let belowViewportLoaded = 0;
      for (let i = 0; i < 5; i += 1) {
        const x = rect.left + rect.width / 2;
        const y = rect.top + 12 + (i * (rect.height - 24)) / 4;
        const el = document.elementFromPoint(x, y);
        const img = el && el.closest ? el.closest('.lib-item') && el.closest('.lib-item').querySelector('img') : null;
        if (!img) continue;
        inViewport += 1;
        if (img.dataset && img.dataset.src) inViewportDeferred += 1;
        else inViewportLoaded += 1;
      }
      for (const img of content.querySelectorAll('.lib-item img')) {
        const r = img.getBoundingClientRect();
        if (r.top > rect.bottom && !(img.dataset && img.dataset.src)) belowViewportLoaded += 1;
      }
      return { inViewport, inViewportLoaded, inViewportDeferred, belowViewportLoaded };
    },
    envProbe() {
      const content = document.getElementById('libraryContent');
      return {
        visibilityState: document.visibilityState,
        hidden: document.hidden,
        hasFocus: document.hasFocus(),
        scrollTop: content ? content.scrollTop : null,
        frames: window.__probeObs,
      };
    },
  };
  window.__libTest = api;
  // 诊断用：统计渲染进程是否真的产生过帧（决定 IntersectionObserver 是否可能回调）
  window.__probeObs = { io: 0, scroll: 0, raf: 0 };
  const origIO = window.IntersectionObserver;
  if (typeof origIO === 'function') {
    window.IntersectionObserver = class extends origIO {
      constructor(cb, opts) {
        super((entries, obs) => {
          window.__probeObs.io += entries.length;
          return cb(entries, obs);
        }, opts);
      }
    };
  }
  document.getElementById('libraryContent').addEventListener(
    'scroll',
    () => { window.__probeObs.scroll += 1; },
    { passive: true },
  );
  const tick = () => { window.__probeObs.raf += 1; requestAnimationFrame(tick); };
  requestAnimationFrame(tick);
  return true;
})()`;

async function runProbe(options, log, appMain) {
  const electron = require('electron');
  const { app, BrowserWindow } = electron;
  const screen = electron.screen;
  log(`runProbe: 已取得 main.js 启动流程（${Object.keys(appMain).length} 项）`);

  const waitMs = options.wait * 1000;
  const samples = [];
  const phases = [];
  const checks = [];
  const facts = {};
  let currentPhase = 'startup';

  const setPhase = (name) => {
    currentPhase = name;
    log(`PHASE ${name}`);
  };

  const takeSample = (kind, label) => {
    const sample = collectSample(currentPhase, kind || 'periodic', label);
    samples.push(sample);
    return sample;
  };

  const sampleNow = async (kind, label) => {
    const counters = await readWindowsCounters([process.pid]);
    const sample = takeSample(kind, label);
    if (counters.ok && counters.rows[process.pid]) sample.windowsMain = counters.rows[process.pid];
    else if (!counters.ok) sample.windowsCountersError = counters.reason;
    return sample;
  };

  let samplerTimer = null;
  let samplerBusy = false;
  const stopSampler = () => {
    if (samplerTimer) {
      clearInterval(samplerTimer);
      samplerTimer = null;
    }
  };
  const startSampler = (intervalMs) => {
    stopSampler();
    samplerTimer = setInterval(async () => {
      if (samplerBusy) return;
      samplerBusy = true;
      try {
        await sampleNow('periodic', null);
      } catch (error) {
        log(`SAMPLER_ERROR ${error.message}`);
      } finally {
        samplerBusy = false;
      }
    }, intervalMs);
  };

  const beginPhase = async (name) => {
    setPhase(name);
    await sampleNow('mark', 'phase-begin');
  };

  const managerWindow = () =>
    BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes('manager.html'));

  const evalInManager = (code) => {
    const win = managerWindow();
    if (!win) {
      const all = BrowserWindow.getAllWindows().map((w) => {
        try {
          return w.webContents.getURL();
        } catch {
          return '<destroyed>';
        }
      });
      throw new Error(`管理器窗口不存在；当前窗口: ${JSON.stringify(all)}`);
    }
    return win.webContents.executeJavaScript(code, true);
  };

  // 人工关掉管理器窗口时自动重开：窗口缺失是可恢复状态，不应让整个重复作废
  const evalInManagerOrOpen = async (code) => {
    let win = managerWindow();
    if (!win) {
      log('管理器窗口不存在，自动重新打开');
      appMain.openManager();
      await sleep(2500);
      win = managerWindow();
      if (win) ensureManagerWatched();
    }
    if (!win) throw new Error('管理器窗口无法重新打开');
    return win.webContents.executeJavaScript(code, true);
  };

  // 渲染进程崩溃/无响应时记录，便于区分“探针逻辑错误”和“渲染进程真的挂了”
  let managerGone = null;
  const watchManager = (win) => {
    if (!win) return;
    win.webContents.on('render-process-gone', (_event, details) => {
      managerGone = details;
      log(`RENDERER_GONE manager ${JSON.stringify(details)}`);
    });
    win.webContents.on('unresponsive', () => log('RENDERER_UNRESPONSIVE manager'));
    win.on('closed', () => log('MANAGER_WINDOW_CLOSED'));
  };

  // 渲染进程堆：证明“关闭后 DOM 释放”是真实回收，而不只是从 DOM 树上摘下
  const readHeap = async () => {
    const win = managerWindow();
    if (!win) return null;
    try {
      const used = await win.webContents.executeJavaScript(
        'performance.memory ? { used: performance.memory.usedJSHeapSize, total: performance.memory.totalJSHeapSize } : null',
        true,
      );
      return used;
    } catch (error) {
      return { error: error.message };
    }
  };

  const forceGc = () => {
    if (typeof global.gc === 'function') {
      global.gc();
      log('gc: 已强制回收主进程堆');
    } else {
      log('gc: 未启用 --expose-gc，跳过强制回收');
    }
  };

  // 管理器窗口每次重建都重新挂监听
  const managerHooksInstalled = new WeakSet();
  const ensureManagerWatched = () => {
    const win = managerWindow();
    if (win && !managerHooksInstalled.has(win)) {
      managerHooksInstalled.add(win);
      watchManager(win);
    }
    return win;
  };

  // Chromium 在页面不可见时会暂停帧投递（IntersectionObserver / rAF / scroll 都不触发）。
  // 探针的覆盖窗口可能把管理器判为被遮挡，这里尝试恢复可见性并如实回报结果。
  const ensureManagerVisible = async () => {
    const win = managerWindow();
    if (!win || win.isDestroyed()) return null;
    const before = { visible: win.isVisible(), focused: win.isFocused() };
    win.show();
    win.moveTop();
    win.focus();
    await sleep(1200);
    const state = await evalInManager('document.visibilityState');
    log(`管理器可见性: 主进程 ${JSON.stringify(before)} -> visibilityState=${state}`);
    return { before, visibilityState: state };
  };

  const readDomStats = async () => {
    const win = managerWindow();
    if (!win) return null;
    try {
      return await win.webContents.executeJavaScript(
        `(() => {
          const content = document.getElementById('libraryContent');
          const items = content ? Array.from(content.querySelectorAll('.lib-item')) : [];
          const imgs = items.map((el) => el.querySelector('img')).filter(Boolean);
          return {
            items: items.length,
            deferred: imgs.filter((i) => i.dataset && i.dataset.src).length,
            loaded: imgs.filter((i) => i.complete && i.naturalWidth > 0).length,
            gridCards: document.querySelectorAll('#grid .card').length,
          };
        })()`,
        true,
      );
    } catch (error) {
      return { error: error.message };
    }
  };

  const endPhase = async () => {
    await sampleNow('mark', 'phase-end');
    const dom = await readDomStats();
    const mine = samples.filter((s) => s.phase === currentPhase);
    const periodic = mine.filter((s) => s.kind === 'periodic');
    const usable = periodic.length ? periodic : mine;
    const summary = {
      phase: currentPhase,
      sampleCount: mine.length,
      periodicCount: periodic.length,
      workingSetSize: stat(usable.map((s) => s.totals.workingSetSize)),
      privateBytes: stat(usable.map((s) => s.totals.privateBytes)),
      peakWorkingSetSizeSum: stat(usable.map((s) => s.totals.peakWorkingSetSizeSum)),
      cpuPercentSum: stat(usable.map((s) => sumNullable(s.processes.map((p) => p.cpuPercent)))),
      processCount: stat(usable.map((s) => s.pidCount)),
      byType: {},
      dom,
    };
    const types = new Set();
    for (const s of usable) for (const p of s.processes) types.add(p.type);
    for (const type of types) {
      summary.byType[type] = {
        workingSetSize: stat(
          usable.map((s) => sumNullable(s.processes.filter((p) => p.type === type).map((p) => p.workingSetSize))),
        ),
        privateBytes: stat(
          usable.map((s) => sumNullable(s.processes.filter((p) => p.type === type).map((p) => p.privateBytes))),
        ),
      };
    }
    phases.push(summary);
    log(
      `PHASE_SUMMARY ${currentPhase} n=${summary.periodicCount} ws_median=${summary.workingSetSize.median} ` +
        `ws=[${summary.workingSetSize.min},${summary.workingSetSize.max}] private_median=${summary.privateBytes.median} ` +
        `private=[${summary.privateBytes.min},${summary.privateBytes.max}] cpu_median=${summary.cpuPercentSum.median}`,
    );
    if (dom) log(`DOM ${currentPhase} ${JSON.stringify(dom)}`);
    return summary;
  };

  const waitForLibraryItems = async (minCount, timeoutMs) => {
    const deadline = Date.now() + (timeoutMs || 20000);
    let last = null;
    while (Date.now() < deadline) {
      last = await evalInManager(LIB_HELPER + '; window.__libTest.stats()');
      if (last && last.items >= minCount) return last;
      await sleep(250);
    }
    return last;
  };

  const assert = (name, condition, detail) => {
    checks.push({ name, pass: !!condition, detail: detail === undefined ? null : detail });
    log(`CHECK ${condition ? 'PASS' : 'FAIL'} ${name}${detail === undefined ? '' : ' :: ' + JSON.stringify(detail)}`);
    return !!condition;
  };

  // 当前环境无法投递帧（窗口被遮挡）时，滚动事件不可能触发；此时如实标记为跳过，
  // 而不是把环境限制当成代码缺陷
  const assertOrSkip = (name, canRun, condition, detail) => {
    if (!canRun) {
      checks.push({ name, skipped: true, detail: detail === undefined ? null : detail });
      log(`CHECK SKIP ${name} :: ${JSON.stringify(detail)}`);
      return false;
    }
    return assert(name, condition, detail);
  };

  /* --- 初始化：复用应用的启动流程 --- */
  log('init: initStore 开始');
  await appMain.initStore();
  log('init: initStore 完成');
  await appMain.initEnabled();
  log('init: initEnabled 完成');
  appMain.createTray();
  appMain.registerShortcuts();
  appMain.registerIpc();
  log('init: 托盘/快捷键/IPC 完成');
  appMain.createOverlays();
  appMain.startTopmostGuard();
  log('init: 覆盖窗口与置顶守卫完成');

  const env = makeEnvironment(app, screen);
  env.enabledCrosshairs = appMain.enabledList().map((c) => ({ id: c.id, name: c.name, source: c.source }));
  env.enabledCount = env.enabledCrosshairs.length;
  log(
    `环境: Electron ${env.electron} / Chrome ${env.chrome} / Win ${env.release} / 显示器 ${env.displayCount} / ` +
      `启用准星 ${env.enabledCount}`,
  );

  /* --- B1 启动稳定 --- */
  await beginPhase('B1-startup-stable');
  startSampler(5000);
  await sleep(waitMs);
  await endPhase();
  stopSampler();

  const enabledBefore = appMain.enabledList().length;

  /* --- B2 管理面板 --- */
  await beginPhase('B2-manager-open');
  appMain.openManager();
  await sleep(2000);
  assert('B2 管理器窗口已创建', !!ensureManagerWatched());
  startSampler(5000);
  await sleep(waitMs);
  await endPhase();
  stopSampler();

  /* --- B3 图库打开（初次） --- */
  await beginPhase('B3-library-open-first');
  ensureManagerWatched();
  // 把管理器压小，确保 libraryContent 真的可滚动，否则按需加载路径不会被触发
  const shrinkManager = () => {
    const win = managerWindow();
    if (win && !win.isDestroyed()) win.setSize(760, 540);
  };
  shrinkManager();
  await sleep(800);
  await ensureManagerVisible();
  const heapBeforeLibrary = await readHeap();
  await evalInManager(LIB_HELPER);
  await evalInManager('window.__libTest.open()');
  const libFirst = await waitForLibraryItems(1, 30000);
  assert('B3 图库条目已渲染', libFirst && libFirst.items > 0, libFirst);
  const firstStamp = await evalInManager(LIB_HELPER + '; window.__libTest.stamp()');
  const firstLoads = await evalInManager('window.__libTest.measureLoads(2500)');
  const heapAfterLibrary = await readHeap();
  log(`B3 首屏图片节点=${firstStamp.total} 窗口内 load/error=${firstLoads.events} 已完成=${firstLoads.complete}`);
  log(`B3 渲染堆: 打开前 ${JSON.stringify(heapBeforeLibrary)} -> 打开后 ${JSON.stringify(heapAfterLibrary)}`);
  facts.b3FirstPaint = {
    totalImgs: firstStamp.total,
    eventsInWindow: firstLoads.events,
    completeInWindow: firstLoads.complete,
    deferred: libFirst ? libFirst.deferred : null,
    loaded: libFirst ? libFirst.loaded : null,
    eagerRatio: firstStamp.total ? Number((firstLoads.complete / firstStamp.total).toFixed(3)) : null,
    heapBeforeLibrary,
    heapAfterLibrary,
    heapGrowthBytes:
      heapBeforeLibrary && heapAfterLibrary && heapBeforeLibrary.used && heapAfterLibrary.used
        ? heapAfterLibrary.used - heapBeforeLibrary.used
        : null,
  };
  await sampleNow('mark', 'library-first-paint');
  startSampler(2000);
  await sleep(waitMs);
  await endPhase();
  stopSampler();

  /* --- B4 图库浏览：滚动到底 + 搜索 --- */
  await beginPhase('B4-library-browse');
  startSampler(2000);
  const beforeScroll = await evalInManager('window.__libTest.stats()');
  const scrollBox = await evalInManager('window.__libTest.scrollBox()');
  const envBefore = await evalInManager(LIB_HELPER + '; window.__libTest.envProbe()');
  log(`B4 滚动容器: ${JSON.stringify(scrollBox)}`);
  log(`B4 渲染环境(滚动前): ${JSON.stringify(envBefore)}`);
  assert('B4 图库内容可滚动（懒加载路径可被触发）', scrollBox && scrollBox.scrollable, scrollBox);
  await evalInManager('window.__libTest.stamp()');
  await evalInManager('window.__libTest.scrollToBottom()');
  const scrollLoads = await evalInManager('window.__libTest.measureLoads(2000)');
  for (let i = 0; i < 4; i += 1) {
    await sleep(500);
    await sampleNow('mark', 'after-scroll-' + i);
  }
  const afterScroll = await evalInManager('window.__libTest.stats()');
  const envAfter = await evalInManager('window.__libTest.envProbe()');
  log(`B4 渲染环境(滚动后): ${JSON.stringify(envAfter)}`);
  const frameProbe = envAfter.frames;
  await sleep(1500); // 等图片真正解码完成
  const afterScrollSettled = await evalInManager('window.__libTest.stats()');
  log(
    `B4 滚动: deferred ${beforeScroll.deferred} -> ${afterScroll.deferred}；` +
      `loaded ${beforeScroll.loaded} -> ${afterScrollSettled.loaded}；滚动后新增 load/error=${scrollLoads.events}`,
  );
  await evalInManager('window.__libTest.scrollToTop()');
  await sleep(300);
  await evalInManager('window.__libTest.search("圆")');
  await sleep(1200);
  const afterSearch = await evalInManager('window.__libTest.stats()');
  await evalInManager('window.__libTest.search("")');
  await sleep(1500);
  const afterClear = await evalInManager('window.__libTest.stats()');
  facts.b4Browse = {
    beforeScroll,
    afterScroll,
    afterScrollSettled,
    scrollLoads,
    scrollBox,
    frameProbe,
    envBefore,
    envAfter,
    searchItems: afterSearch.items,
    clearItems: afterClear.items,
  };
  log(`B4 搜索: 命中 ${afterSearch.items} / 清空后 ${afterClear.items}`);
  assert('B4 搜索过滤生效', afterSearch.items > 0 && afterSearch.items < afterClear.items, {
    searchItems: afterSearch.items,
    clearItems: afterClear.items,
  });
  // 懒加载的真正信号：滚动后进入可视区的条目才被赋予真实 src（deferred 减少）
  const scrollDelivered = frameProbe.scroll > 0;
  assertOrSkip(
    'B4 滚动到底后更多缩略图开始加载（deferred 减少）',
    scrollDelivered,
    afterScroll.deferred < beforeScroll.deferred,
    {
      deferredBefore: beforeScroll.deferred,
      deferredAfter: afterScroll.deferred,
      loadedBefore: beforeScroll.loaded,
      loadedAfter: afterScrollSettled.loaded,
      scrollEvents: frameProbe.scroll,
      ioEntries: frameProbe.io,
      frames: frameProbe.raf,
    },
  );
  assertOrSkip('B4 滚动后确有图片完成解码', scrollDelivered, afterScrollSettled.loaded > beforeScroll.loaded, {
    loadedBefore: beforeScroll.loaded,
    loadedAfter: afterScrollSettled.loaded,
  });
  // 不依赖滚动事件投递的直接验证：手动滚到中部 + 结算，确认按需加载逻辑本身正确
  const settleResult = await evalInManager('window.__libTest.settleVisible()');
  await sleep(1200);
  const afterSettle = await evalInManager('window.__libTest.stats()');
  log(`B4 可见性结算: ${JSON.stringify(settleResult)}；结算后 deferred=${afterSettle.deferred}`);
  assert('B4 可见性结算能为新进入视口的条目加载图片', settleResult.available && settleResult.loaded > 0, {
    settleResult,
    deferredAfter: afterSettle.deferred,
  });
  const audit = await evalInManager('window.__libTest.visibilityAudit()');
  log(`B4 可见性核对: ${JSON.stringify(audit)}`);
  assert('B4 视口内条目已加载真实图片', audit.inViewport > 0 && audit.inViewportDeferred === 0, audit);
  assert('B4 仍未全部加载（懒加载仍然生效）', afterSettle.deferred > 0, {
    deferred: afterSettle.deferred,
    total: afterSettle.items,
  });
  await sleep(waitMs);
  await endPhase();
  stopSampler();

  /* --- B5 图库关闭（管理器仍打开） --- */
  await beginPhase('B5-library-closed');
  ensureManagerWatched();
  const heapBeforeClose = await readHeap();
  const stampsBeforeClose = await evalInManager('window.__libTest.allStamps()');
  await evalInManager('window.__libTest.close()');
  await sleep(1500);
  const closedStats = await evalInManager('window.__libTest.stats()');
  const stampsAfterClose = await evalInManager('window.__libTest.allStamps()');
  forceGc();
  await sleep(500);
  const heapAfterClose = await readHeap();
  log(
    `B5 关闭: DOM 条目 ${closedStats.items}、剩余子节点 ${closedStats.children}、图片标记存活 ${stampsAfterClose}/${stampsBeforeClose}`,
  );
  log(`B5 渲染堆: 关闭前 ${JSON.stringify(heapBeforeClose)} -> 关闭后 ${JSON.stringify(heapAfterClose)}`);
  facts.b5Release = {
    itemsLeftInDom: closedStats.items,
    childrenLeft: closedStats.children,
    stampsBefore: stampsBeforeClose,
    stampsAfter: stampsAfterClose,
    liveness: stampsBeforeClose ? Number((stampsAfterClose / stampsBeforeClose).toFixed(3)) : null,
    heapBeforeClose,
    heapAfterClose,
    heapDropBytes:
      heapBeforeClose && heapAfterClose && heapBeforeClose.used && heapAfterClose.used
        ? heapBeforeClose.used - heapAfterClose.used
        : null,
  };
  assert('B5 关闭图库后条目与图片节点被释放', closedStats.items === 0, facts.b5Release);
  startSampler(5000);
  await sleep(waitMs);
  await endPhase();
  stopSampler();

  /* --- 再次打开图库 --- */
  await beginPhase('B3b-library-reopen');
  await evalInManager('window.__libTest.open()');
  const libSecond = await waitForLibraryItems(1, 30000);
  assert('B3b 重新打开后图库可重建', libSecond && libSecond.items > 0, libSecond);
  startSampler(2000);
  await sleep(waitMs);
  await endPhase();
  stopSampler();

  /* --- 图库开关循环 --- */
  const cycleRounds = options.cycles === undefined ? 10 : options.cycles;
  if (cycleRounds > 0) {
    await beginPhase('C1-library-cycles');
    startSampler(2000);
    const perRound = [];
    for (let i = 0; i < cycleRounds; i += 1) {
      await evalInManager('window.__libTest.open()');
      await waitForLibraryItems(1, 20000);
      await evalInManager('window.__libTest.scrollToBottom()');
      await sleep(400);
      await evalInManager('window.__libTest.search("圆")');
      await sleep(300);
      await evalInManager('window.__libTest.search("")');
      await sleep(300);
      await evalInManager('window.__libTest.close()');
      await sleep(800);
      const s = await sampleNow('mark', 'cycle-' + (i + 1));
      perRound.push({
        round: i + 1,
        workingSetSize: s.totals.workingSetSize,
        privateBytes: s.totals.privateBytes,
        pidCount: s.pidCount,
      });
      log(
        `CYCLE ${i + 1}/${cycleRounds} ws=${s.totals.workingSetSize} private=${s.totals.privateBytes} pids=${s.pidCount}`,
      );
    }
    await sleep(Math.min(waitMs, 30000));
    await endPhase();
    stopSampler();
    facts.cycles = perRound;
    const first = perRound[0];
    const last = perRound[perRound.length - 1];
    if (first && last && first.privateBytes && last.privateBytes) {
      assert('C1 图库开关循环无持续单调增长（末次 <= 首次 x1.15）', last.privateBytes <= first.privateBytes * 1.15, {
        firstPrivate: first.privateBytes,
        lastPrivate: last.privateBytes,
        growth: Number((last.privateBytes / first.privateBytes).toFixed(3)),
      });
    }
  }

  /* --- 重复添加（用户未提交改动要求的交互） --- */
  await beginPhase('C2-readd-from-library');
  await evalInManager('window.__libTest.open()');
  const openStats = await waitForLibraryItems(1, 20000);
  const targetName = await evalInManager(
    '(() => { const n = document.querySelector("#libraryContent .lib-name"); return n ? n.textContent : null; })()',
  );
  const addedBefore = appMain.enabledList().length;
  await evalInManager(`window.__libTest.clickItemByName(${JSON.stringify(targetName)})`);
  await sleep(1500);
  const addedAfterOne = appMain.enabledList().length;
  await evalInManager(`window.__libTest.clickItemByName(${JSON.stringify(targetName)})`);
  await sleep(1500);
  const addedAfterTwo = appMain.enabledList().length;
  const addedNames = await evalInManager('window.__libTest.addedNames()');
  const tooltip = await evalInManager(`window.__libTest.tooltip(${JSON.stringify(targetName)})`);
  const statsAfterReadd = await evalInManager('window.__libTest.stats()');
  facts.readd = {
    targetName,
    addedBefore,
    addedAfterOne,
    addedAfterTwo,
    addedNamesCount: Array.isArray(addedNames) ? addedNames.length : null,
    tooltip,
    openStats,
    statsAfterReadd,
  };
  log(`C2 重复添加: ${addedBefore} -> ${addedAfterOne} -> ${addedAfterTwo}（target=${targetName}）`);
  assert('C2 已加入条目可再次添加', addedAfterOne === addedBefore + 1, facts.readd);
  assert('C2 同一项可重复添加多次', addedAfterTwo === addedBefore + 2, facts.readd);
  assert('C2 已加入标识仍然正确', Array.isArray(addedNames) && addedNames.includes(targetName), addedNames);
  assert(
    'C2 已加入条目保留“可再次添加”tooltip（用户未提交改动）',
    typeof tooltip === 'string' && tooltip.indexOf('再次添加') >= 0,
    tooltip,
  );
  await evalInManager('window.__libTest.close()');
  await sleep(500);
  await endPhase();

  /* --- B6 管理器关闭 --- */
  await beginPhase('B6-manager-closed');
  const mgr = managerWindow();
  if (mgr && !mgr.isDestroyed()) mgr.destroy();
  await sleep(2000);
  forceGc();
  log(`B6 管理器已关闭；渲染进程异常记录=${JSON.stringify(managerGone)}`);
  startSampler(5000);
  await sleep(waitMs);
  await endPhase();
  stopSampler();

  /* --- B7 准星隐藏 --- */
  await beginPhase('B7-hidden');
  appMain.setVisible(false);
  await sleep(1500);
  startSampler(5000);
  await sleep(waitMs);
  await endPhase();
  stopSampler();
  appMain.setVisible(true);
  await sleep(1000);

  /* --- B8 空闲观察 --- */
  if (!options.skipIdle) {
    await beginPhase('B8-idle');
    startSampler(15000);
    await sampleNow('mark', 'idle-t0');
    await sleep(options.idle * 1000);
    await sampleNow('mark', 'idle-t1');
    await endPhase();
    stopSampler();
  }

  /* --- C3 高频广播压力（对应拖拽 60 秒） --- */
  await beginPhase('C3-broadcast-pressure');
  appMain.openManager();
  await sleep(2500);
  ensureManagerWatched();
  await evalInManager(LIB_HELPER);
  await evalInManager('window.__libTest.stampGrid()');
  const gridBefore = await evalInManager('window.__libTest.gridStats()');
  log(`C3 起始 grid=${JSON.stringify(gridBefore)}`);
  startSampler(3000);
  const dragStart = Date.now();
  let toggles = 0;
  while (Date.now() - dragStart < options.dragSeconds * 1000) {
    // 模拟拖拽期间 main 每帧 broadcast()
    appMain.setOpacity(50 + (toggles % 50));
    appMain.setSize(80 + (toggles % 20));
    toggles += 1;
    await sleep(60);
  }
  const gridAfter = await evalInManager('window.__libTest.gridStats()');
  const keptRatio = gridBefore.stamped ? gridAfter.stamped / gridBefore.stamped : 0;
  log(
    `C3 广播 ${toggles} 次：卡片 ${gridBefore.cards} -> ${gridAfter.cards}；` +
      `打标节点存活 ${gridAfter.stamped}/${gridBefore.stamped}（${keptRatio.toFixed(3)}）；` +
      `缩略图数 ${gridAfter.imgs}；选中 ${gridAfter.active}`,
  );
  facts.c3Identity = {
    toggles,
    cardsBefore: gridBefore.cards,
    cardsAfter: gridAfter.cards,
    stampedBefore: gridBefore.stamped,
    stampedKept: gridAfter.stamped,
    keptRatio: Number(keptRatio.toFixed(3)),
    imgCount: gridAfter.imgs,
    activeCount: gridAfter.active,
    activeName: gridAfter.activeName,
  };
  assert('C3 高频广播后卡片数量不变', gridAfter.cards === gridBefore.cards, facts.c3Identity);
  assert('C3 列表卡片未被整体重建（同一批节点存活）', keptRatio > 0.9, facts.c3Identity);
  assert('C3 广播后仍恰有一个选中项', gridAfter.active === 1, facts.c3Identity);
  await sampleNow('mark', 'pressure-end');
  await sleep(waitMs);
  await endPhase();
  stopSampler();

  /* --- C4 列表功能回归：切换/重命名/删除 --- */
  await beginPhase('C4-list-operations');
  const beforeOps = appMain.enabledList();
  const opCards = await evalInManager('window.__libTest.gridStats()');
  if (beforeOps.length > 1) {
    appMain.setActive(beforeOps[1].id);
    await sleep(1200);
  }
  const afterSwitch = await evalInManager('window.__libTest.gridStats()');
  if (beforeOps.length > 1) {
    assert('C4 切换当前准星后选中样式更新', afterSwitch.active === 1 && afterSwitch.activeName === beforeOps[1].name, {
      active: afterSwitch.active,
      activeName: afterSwitch.activeName,
      expected: beforeOps[1].name,
    });
  }
  const newName = 'probe_rename_' + Date.now().toString(36).slice(-4);
  await evalInManager(
    `(async () => { await window.crosshairAPI.rename(${JSON.stringify(beforeOps[0].id)}, ${JSON.stringify(newName)}); })()`,
  );
  await sleep(1500);
  const namesAfterRename = await evalInManager(
    'Array.from(document.querySelectorAll("#grid .card .name")).map((n) => n.textContent)',
  );
  assert('C4 重命名后列表反映新名字', Array.isArray(namesAfterRename) && namesAfterRename.includes(newName), {
    names: namesAfterRename,
    newName,
  });
  await evalInManager(
    `(async () => { await window.crosshairAPI.remove(${JSON.stringify(beforeOps[0].id)}); })()`,
  );
  await sleep(1800);
  const afterDelete = await evalInManager('window.__libTest.gridStats()');
  log(
    `C4 操作: 切换 active=${afterSwitch.active}(${afterSwitch.activeName}) 卡片 ${opCards.cards} -> ${afterDelete.cards}`,
  );
  assert('C4 删除后卡片数量减一', afterDelete.cards === opCards.cards - 1, {
    before: opCards.cards,
    after: afterDelete.cards,
  });
  await endPhase();

  /* --- 收尾 --- */
  const failed = checks.filter((c) => !c.pass);
  const report = {
    kind: 'crosshair-memory-probe',
    tag: options.tag,
    startedAt: options.startedAt,
    finishedAt: new Date().toISOString(),
    options: {
      wait: options.wait,
      idle: options.idle,
      dragSeconds: options.dragSeconds,
      skipIdle: options.skipIdle,
      cycles: cycleRounds,
    },
    environment: env,
    enabledBefore,
    enabledAfter: appMain.enabledList().length,
    crosshairs: appMain.enabledList().map((c) => ({ id: c.id, name: c.name, source: c.source })),
    managerRendererGone: managerGone,
    checks,
    phases,
    facts,
    samples,
  };
  fs.mkdirSync(options.out, { recursive: true });
  const file = path.join(options.out, `probe-${options.tag}.json`);
  fs.writeFileSync(file, JSON.stringify(report, null, 2));
  log(`REPORT ${file}`);
  log(`CHECKS total=${checks.length} failed=${failed.length}`);
  app.exit(failed.length ? 1 : 0);
}

// 由 main.js 在 --memory-probe-run 时调用：接管应用启动流程并运行场景
function startScenario(mainApi) {
  const { app } = require('electron');
  const options = parseRunOptions(process.argv);
  // 只写文件：父进程 stdout 管道断开时 write 会抛 EPIPE，而主进程未捕获异常会让
  // Electron 弹出阻塞对话框，导致无人值守的测量挂死。
  const log = (line) => {
    try {
      fs.appendFileSync(options.logPath, `[probe] ${line}\n`);
    } catch {
      /* 日志失败不影响测量 */
    }
  };

  const fail = (kind, error) => {
    log(`${kind} ${error && error.stack ? error.stack : error}`);
    try {
      app.exit(3);
    } catch {
      process.exit(3);
    }
  };
  process.on('uncaughtException', (error) => fail('UNCAUGHT_EXCEPTION', error));
  process.on('unhandledRejection', (reason) => fail('UNHANDLED_REJECTION', reason));
  process.on('error', (error) => fail('PROCESS_ERROR', error));

  if (!mainApi || typeof mainApi.initStore !== 'function') {
    fail('BOOTSTRAP', new Error('main.js 未提供启动流程'));
    return;
  }

  app.whenReady().then(
    () => {
      log('whenReady 触发，开始执行场景');
      return runProbe(options, log, mainApi);
    },
    (error) => fail('WHEN_READY_FAILED', error),
  );

  // 看门狗：卡住时记录并退出，避免编排进程无限等待
  const budgetSeconds = options.wait * 26 + (options.skipIdle ? 0 : options.idle) + options.dragSeconds + 300;
  setTimeout(() => {
    log(`WATCHDOG_TIMEOUT 超过 ${budgetSeconds}s 未完成`);
    try {
      app.exit(2);
    } catch {
      process.exit(2);
    }
  }, budgetSeconds * 1000).unref();
}

/* ==================================================================
 * 第二部分：父进程编排（node scripts/memory-probe.js）
 * ================================================================== */

function parseArgs(argv) {
  const out = {
    reps: 3,
    wait: 60,
    idle: 600,
    dragSeconds: 60,
    cycles: 10,
    out: path.join(ROOT, 'memory-reports'),
    tag: 'run',
    skipIdle: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = () => argv[++i];
    if (arg === '--reps') out.reps = Math.max(1, parseInt(next(), 10) || 1);
    else if (arg === '--wait') out.wait = Math.max(1, parseInt(next(), 10) || 60);
    else if (arg === '--idle') out.idle = Math.max(1, parseInt(next(), 10) || 600);
    else if (arg === '--drag-seconds') out.dragSeconds = Math.max(1, parseInt(next(), 10) || 60);
    else if (arg === '--cycles') out.cycles = Math.max(0, parseInt(next(), 10) || 0);
    else if (arg === '--out') out.out = path.resolve(next());
    else if (arg === '--tag') out.tag = String(next());
    else if (arg === '--skip-idle') out.skipIdle = true;
    else if (arg === '--fast') {
      out.reps = 1;
      out.wait = Math.min(out.wait, 20);
      out.idle = Math.min(out.idle, 60);
      out.dragSeconds = Math.min(out.dragSeconds, 20);
      out.cycles = Math.min(out.cycles, 2);
      out.skipIdle = true;
    }
  }
  return out;
}

function runOne(options, index) {
  const userData = path.join(require('os').tmpdir(), `crosshair-probe-${options.tag}-${index}-${Date.now()}`);
  const tag = `${options.tag}-rep${index + 1}`;
  const liveLog = path.join(options.out, `live-${tag}.txt`);
  const stdoutLog = path.join(options.out, `stdout-${tag}.txt`);
  const args = [
    ROOT,
    '--user-data-dir=' + userData, // Chromium 开关：在 main.js 取单实例锁之前隔离数据目录
    '--js-flags=--expose-gc', // 允许探针强制回收主进程堆，便于区分“延迟回收”和“真的没释放”
    '--memory-probe-run',
    '--probe-wait', String(options.wait),
    '--probe-idle', String(options.idle),
    '--probe-drag-seconds', String(options.dragSeconds),
    '--probe-cycles', String(options.cycles),
    '--probe-out', options.out,
    '--probe-tag', tag,
    '--probe-log', liveLog,
  ];
  if (options.skipIdle) args.push('--probe-skip-idle');

  const started = new Date().toISOString();
  fs.mkdirSync(options.out, { recursive: true });

  return new Promise((resolve) => {
    const childEnv = { ...process.env };
    delete childEnv.ELECTRON_RUN_AS_NODE; // 否则 electron.exe 会退化成纯 Node
    const child = spawn(ELECTRON_BIN, args, {
      cwd: ROOT,
      env: childEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: false,
    });
    let buffer = '';
    const write = (chunk) => {
      const text = chunk.toString('utf8');
      buffer += text;
      try {
        process.stdout.write(text);
      } catch {
        /* 忽略 EPIPE，结果以文件为准 */
      }
    };
    child.stdout.on('data', write);
    child.stderr.on('data', write);
    child.on('error', (error) => {
      buffer += `SPAWN_ERROR ${error.message}\n`;
    });
    // 父进程看门狗：比子进程宽 120s，超过则强杀
    const parentBudget =
      (options.wait * 26 + (options.skipIdle ? 0 : options.idle) + options.dragSeconds + 420) * 1000;
    const killTimer = setTimeout(() => {
      buffer += `PARENT_WATCHDOG 超过 ${Math.round(parentBudget / 1000)}s，强制结束\n`;
      try {
        child.kill();
      } catch {
        /* 忽略 */
      }
    }, parentBudget);
    child.on('close', (code) => {
      clearTimeout(killTimer);
      try {
        fs.writeFileSync(stdoutLog, buffer);
      } catch {
        /* 忽略 */
      }
      const reportFile = path.join(options.out, `probe-${tag}.json`);
      let report = null;
      if (fs.existsSync(reportFile)) {
        try {
          report = JSON.parse(fs.readFileSync(reportFile, 'utf8'));
        } catch (error) {
          report = { parseError: error.message };
        }
      }
      resolve({
        rep: index + 1,
        tag,
        startedAt: started,
        finishedAt: new Date().toISOString(),
        exitCode: code,
        userData,
        stdoutFile: stdoutLog,
        liveLogFile: liveLog,
        reportFile: fs.existsSync(reportFile) ? reportFile : null,
        report,
      });
    });
  });
}

function summarizeAcrossReps(reps) {
  const phaseNames = [];
  for (const rep of reps) {
    for (const phase of (rep.report && rep.report.phases) || []) {
      if (!phaseNames.includes(phase.phase)) phaseNames.push(phase.phase);
    }
  }
  const phases = {};
  for (const name of phaseNames) {
    const found = [];
    for (const rep of reps) {
      const phase = ((rep.report && rep.report.phases) || []).find((p) => p.phase === name);
      if (phase) found.push(phase);
    }
    phases[name] = {
      reps: found.length,
      // 同口径：先取每个 rep 内的中位数，再取这些中位数的中位数
      workingSetSize: {
        median: medianStat(found.map((p) => p.workingSetSize.median)),
        medians: found.map((p) => p.workingSetSize.median),
        minOfMins: stat(found.map((p) => p.workingSetSize.min)).min,
        maxOfMaxs: stat(found.map((p) => p.workingSetSize.max)).max,
      },
      privateBytes: {
        median: medianStat(found.map((p) => p.privateBytes.median)),
        medians: found.map((p) => p.privateBytes.median),
        minOfMins: stat(found.map((p) => p.privateBytes.min)).min,
        maxOfMaxs: stat(found.map((p) => p.privateBytes.max)).max,
      },
      peakWorkingSetSizeSum: { median: medianStat(found.map((p) => p.peakWorkingSetSizeSum.median)) },
      cpuPercentSum: { median: medianStat(found.map((p) => p.cpuPercentSum.median)) },
      processCount: { median: medianStat(found.map((p) => p.processCount.median)) },
      dom: (found[found.length - 1] || {}).dom || null,
      byType: {},
    };
    const types = new Set();
    for (const p of found) for (const t of Object.keys(p.byType || {})) types.add(t);
    for (const t of types) {
      phases[name].byType[t] = {
        workingSetSizeMedian: medianStat(found.map((p) => p.byType[t] && p.byType[t].workingSetSize.median)),
        privateBytesMedian: medianStat(found.map((p) => p.byType[t] && p.byType[t].privateBytes.median)),
      };
    }
  }
  const cycleSamples = reps.flatMap((rep, i) =>
    (((rep.report || {}).facts || {}).cycles || []).map((c) => ({ ...c, rep: i + 1 })),
  );
  return { phases, cycleSamples };
}

async function runOrchestrator() {
  const options = parseArgs(process.argv.slice(2));
  fs.mkdirSync(options.out, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  options.tag = `${options.tag}-${stamp}`;
  options.out = path.resolve(options.out);

  const consoleLog = (line) => {
    try {
      process.stdout.write(`[orchestrator] ${line}\n`);
    } catch {
      /* 忽略 */
    }
  };

  consoleLog(
    `开始：reps=${options.reps} wait=${options.wait}s idle=${options.idle}s drag=${options.dragSeconds}s ` +
      `skipIdle=${options.skipIdle} cycles=${options.cycles} out=${options.out}`,
  );
  const reps = [];
  for (let i = 0; i < options.reps; i += 1) {
    consoleLog(`--- rep ${i + 1}/${options.reps} 冷启动 ---`);
    const rep = await runOne(options, i);
    reps.push(rep);
    consoleLog(`--- rep ${i + 1} 结束 exitCode=${rep.exitCode} ---`);
  }
  const summary = summarizeAcrossReps(reps);
  const failing = [];
  for (const rep of reps) {
    for (const check of (rep.report && rep.report.checks) || []) {
      if (!check.pass) failing.push({ rep: rep.rep, name: check.name, detail: check.detail });
    }
    if (rep.exitCode !== 0) failing.push({ rep: rep.rep, name: 'probe-exit-code', detail: rep.exitCode });
  }
  const firstReport = (reps.find((r) => r.report) || {}).report || null;
  const result = {
    kind: 'crosshair-memory-probe-summary',
    tag: options.tag,
    startedAt: new Date().toISOString(),
    finishedAt: new Date().toISOString(),
    options: {
      reps: options.reps,
      wait: options.wait,
      idle: options.idle,
      dragSeconds: options.dragSeconds,
      skipIdle: options.skipIdle,
      cycles: options.cycles,
    },
    environment: firstReport ? firstReport.environment : null,
    facts: firstReport ? firstReport.facts : null,
    checks: reps.map((r) => ({ rep: r.rep, checks: ((r.report || {}).checks) || [] })),
    reps: reps.map((r) => ({
      rep: r.rep,
      exitCode: r.exitCode,
      reportFile: r.reportFile,
      stdoutFile: r.stdoutFile,
      liveLogFile: r.liveLogFile,
      phases: ((r.report || {}).phases || []).map((p) => ({
        phase: p.phase,
        workingSetSize: p.workingSetSize,
        privateBytes: p.privateBytes,
        processCount: p.processCount,
        dom: p.dom,
      })),
    })),
    ...summary,
    failing,
  };
  const file = path.join(options.out, `summary-${options.tag}.json`);
  fs.writeFileSync(file, JSON.stringify(result, null, 2));
  consoleLog(`汇总报告: ${file}`);
  for (const [name, phase] of Object.entries(summary.phases)) {
    consoleLog(
      `${name}: Private 中位数=${phase.privateBytes.median} [${phase.privateBytes.minOfMins},${phase.privateBytes.maxOfMaxs}]  ` +
        `WS 中位数=${phase.workingSetSize.median} [${phase.workingSetSize.minOfMins},${phase.workingSetSize.maxOfMaxs}]  reps=${phase.reps}`,
    );
  }
  if (failing.length) {
    consoleLog(`失败检查 ${failing.length} 项:`);
    for (const f of failing) consoleLog(`  rep${f.rep} ${f.name} :: ${JSON.stringify(f.detail)}`);
  } else {
    consoleLog('全部检查通过');
  }
  process.exit(failing.length ? 1 : 0);
}

// 作为普通 Node 脚本直接运行时（node scripts/memory-probe.js）启动编排器；
// 被 main.js require（子进程模式）时只提供 startScenario，不启动编排。
if (!process.argv.includes('--memory-probe-run')) {
  runOrchestrator().catch((error) => {
    try {
      process.stdout.write(`[orchestrator] FATAL ${error && error.stack ? error.stack : error}\n`);
    } catch {
      /* 忽略 */
    }
    process.exit(1);
  });
}

module.exports = { startScenario, parseArgs, median, stat };
