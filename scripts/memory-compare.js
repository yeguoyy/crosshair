// 对比两次内存探针汇总（开发/验收用）
//
// 用法：
//   node scripts/memory-compare.js --before memory-reports-before/summary-*.json --after memory-reports/summary-*.json
//
// 只做同口径比较：同一场景、同一指标、Private Bytes 与 Working Set 分列，绝不混算。
'use strict';

const fs = require('fs');
const path = require('path');

function parseArgs(argv) {
  const out = { before: null, after: null };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--before') out.before = argv[++i];
    else if (arg === '--after') out.after = argv[++i];
  }
  return out;
}

function resolveSummary(pattern) {
  if (!pattern) return null;
  if (fs.existsSync(pattern) && fs.statSync(pattern).isFile()) return path.resolve(pattern);
  const dir = path.dirname(pattern);
  const base = path.basename(pattern);
  if (!fs.existsSync(dir)) return null;
  const re = new RegExp('^' + base.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*') + '$');
  const hits = fs.readdirSync(dir).filter((f) => re.test(f)).sort();
  return hits.length ? path.join(dir, hits[hits.length - 1]) : null;
}

// app.getAppMetrics() 的内存单位是 KB
function mb(kb) {
  if (typeof kb !== 'number' || !Number.isFinite(kb)) return null;
  return Math.round((kb / 1024) * 10) / 10;
}

function pct(before, after) {
  if (!before || !after) return null;
  return Math.round(((after - before) / before) * 1000) / 10;
}

function load(file) {
  const json = JSON.parse(fs.readFileSync(file, 'utf8'));
  return json;
}

function phaseOf(summary, name) {
  return (summary.phases || {})[name] || null;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const beforeFile = resolveSummary(args.before);
  const afterFile = resolveSummary(args.after);
  if (!beforeFile || !afterFile) {
    console.error('需要 --before 与 --after 指向 summary-*.json');
    process.exit(2);
  }
  const before = load(beforeFile);
  const after = load(afterFile);

  console.log('# 内存探针对比（同口径）\n');
  console.log(`优化前: ${beforeFile}`);
  console.log(`优化后: ${afterFile}\n`);
  for (const [label, s] of [['优化前', before], ['优化后', after]]) {
    const env = s.environment || {};
    console.log(
      `${label} 环境: Electron ${env.electron} / Chrome ${env.chrome} / ${env.platform} ${env.release} / ` +
        `显示器 ${env.displayCount}（总面积 ${env.totalPixelArea}px）/ 启用准星 ${env.enabledCount}`,
    );
    console.log(`  reps=${s.options.reps} wait=${s.options.wait}s idle=${s.options.idle}s cycles=${s.options.cycles}`);
  }
  console.log('');

  const names = [];
  for (const n of Object.keys(before.phases || {})) if (!names.includes(n)) names.push(n);
  for (const n of Object.keys(after.phases || {})) if (!names.includes(n)) names.push(n);

  console.log('## 场景对比（中位数，MB）\n');
  console.log('| 场景 | 指标 | 优化前 | 优化后 | 变化 | 优化前范围 | 优化后范围 |');
  console.log('| --- | --- | --- | --- | --- | --- | --- |');
  for (const name of names) {
    const b = phaseOf(before, name);
    const a = phaseOf(after, name);
    for (const [key, label] of [
      ['privateBytes', 'Private Bytes'],
      ['workingSetSize', 'Working Set'],
    ]) {
      const bm = b && b[key] ? mb(b[key].median) : null;
      const am = a && a[key] ? mb(a[key].median) : null;
      const bRange =
        b && b[key] && b[key].minOfMins != null ? `${mb(b[key].minOfMins)}-${mb(b[key].maxOfMaxs)}` : '-';
      const aRange =
        a && a[key] && a[key].minOfMins != null ? `${mb(a[key].minOfMins)}-${mb(a[key].maxOfMaxs)}` : '-';
      const d = bm != null && am != null ? `${am - bm >= 0 ? '+' : ''}${Math.round((am - bm) * 1000) / 1000} (${pct(bm, am)}%)` : '-';
      console.log(`| ${name} | ${label} | ${bm ?? '-'} | ${am ?? '-'} | ${d} | ${bRange} | ${aRange} |`);
    }
  }

  console.log('\n## 图库开关循环（每轮 Private Bytes，MB）\n');
  const bc = before.cycleSamples || [];
  const ac = after.cycleSamples || [];
  if (bc.length || ac.length) {
    console.log('| 轮次 | 优化前 | 优化后 |');
    console.log('| --- | --- | --- |');
    const rounds = Math.max(bc.length, ac.length);
    for (let i = 0; i < rounds; i += 1) {
      console.log(`| ${i + 1} | ${bc[i] ? mb(bc[i].privateBytes) : '-'} | ${ac[i] ? mb(ac[i].privateBytes) : '-'} |`);
    }
    const trend = (list) => {
      if (list.length < 3) return null;
      const first = list[0].privateBytes;
      const last = list[list.length - 1].privateBytes;
      if (!first || !last) return null;
      return { first: mb(first), last: mb(last), growthPct: pct(first, last) };
    };
    console.log(`\n- 优化前趋势: ${JSON.stringify(trend(bc))}`);
    console.log(`- 优化后趋势: ${JSON.stringify(trend(ac))}`);
  } else {
    console.log('(无循环数据)');
  }

  console.log('\n## 结构性事实（非内存指标，用于判断优化是否真的生效）\n');
  const facts = [
    ['图库初次打开首屏图片数', (s) => s.facts && s.facts.b3FirstPaint && s.facts.b3FirstPaint.totalImgs],
    ['图库初次打开已完成解码数', (s) => s.facts && s.facts.b3FirstPaint && s.facts.b3FirstPaint.completeInWindow],
    ['图库打开时仍延迟的图片数', (s) => s.facts && s.facts.b3FirstPaint && s.facts.b3FirstPaint.deferred],
    ['滚动后已加载数', (s) => s.facts && s.facts.b4Browse && s.facts.b4Browse.afterScrollSettled && s.facts.b4Browse.afterScrollSettled.loaded],
    ['关闭图库后 DOM 条目数', (s) => s.facts && s.facts.b5Release && s.facts.b5Release.itemsLeftInDom],
    ['关闭图库后剩余子节点数', (s) => s.facts && s.facts.b5Release && s.facts.b5Release.childrenLeft],
    ['高频广播次数', (s) => s.facts && s.facts.c3Identity && s.facts.c3Identity.toggles],
    ['高频广播后存活卡片标记比例', (s) => s.facts && s.facts.c3Identity && s.facts.c3Identity.keptRatio],
  ];
  console.log('| 事实 | 优化前 | 优化后 |');
  console.log('| --- | --- | --- |');
  for (const [label, get] of facts) {
    console.log(`| ${label} | ${get(before) ?? '-'} | ${get(after) ?? '-'} |`);
  }

  console.log('\n## 检查项\n');
  for (const [label, s] of [['优化前', before], ['优化后', after]]) {
    const all = (s.checks || []).flatMap((c) => c.checks || []);
    const pass = all.filter((c) => c.pass).length;
    const fail = all.filter((c) => c.pass === false).length;
    const skip = all.filter((c) => c.skipped).length;
    console.log(`- ${label}: 通过 ${pass} / 失败 ${fail} / 跳过 ${skip}`);
    for (const f of all.filter((c) => c.pass === false)) console.log(`    FAIL ${f.name} :: ${JSON.stringify(f.detail)}`);
  }

  const beforeFail = (before.failing || []).filter((f) => f.name !== 'probe-exit-code');
  const afterFail = (after.failing || []).filter((f) => f.name !== 'probe-exit-code');
  console.log(`\n- 非退出码失败项：优化前 ${beforeFail.length}，优化后 ${afterFail.length}`);
}

main();
