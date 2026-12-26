'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { RELEASES, fetchReleases } = require('../src/releases');
const { Updater } = require('../src/updater');

const bytes = Buffer.from('verified test installer');
const digest = createHash('sha256').update(bytes).digest('hex');
const body = `versionName: 1.10.0\nversionCode: 200\nexe-sha256: ${digest}\n\n# Crosshair 1.10.0\n## 新功能\n- 测试`;
const entry = `<entry><link href="${RELEASES}/tag/v1.10.0"/>
  <content type="html">&lt;p&gt;versionName: 1.10.0&lt;br&gt;
  versionCode: 200&lt;br&gt;
  exe-sha256: ${digest}&lt;/p&gt;
  &lt;h2&gt;新功能&lt;/h2&gt;&lt;li&gt;测试&lt;/li&gt;</content></entry>`;

test('Atom retains legacy history, strips metadata and checks the stable asset by numeric version', async () => {
  const calls = [];
  const releases = await fetchReleases(async (url, options) => {
    calls.push([url, options.method]);
    return new Response(`<feed><entry><link href="${RELEASES}/tag/v1.9.0"/></entry>${entry}${entry}</feed>`);
  }, '1.9.0');
  assert.deepEqual(calls, [[RELEASES + '.atom', 'GET'], [RELEASES + '/latest/download/Crosshair.Setup.1.10.0.exe', 'HEAD']]);
  assert.deepEqual(releases.map(item => item.version), ['1.10.0', '1.9.0']);
  assert.equal(releases[0].notes, '## 新功能\n- 测试');
  assert.equal(releases[0].sha256, digest);
  assert.equal(releases[1].sha256, null);
});

test('failed stable check falls back to API and rejects drafts, previews and mismatched versions', async () => {
  const result = await fetchReleases(async (url, options) => {
    if (url.endsWith('.atom')) return new Response(entry);
    if (options.method === 'HEAD') return new Response(null, { status: 404 });
    return Response.json([
      { tag_name: 'v2.0.0', draft: true },
      { tag_name: 'v1.12.0', prerelease: true },
      { tag_name: 'v1.11.0', body },
      { tag_name: 'v1.10.0', body: body.replace(digest, 'malformed') },
      { tag_name: 'v1.10.1-beta', body: '' },
    ]);
  }, '1.9.0');
  assert.equal(result.length, 1);
  assert.equal(result[0].code, 200);
  assert.equal(result[0].sha256, null);
});

async function setup(t, download) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crosshair-update-test-'));
  const file = path.join(directory, 'Crosshair.Setup.1.10.0.exe');
  t.after(async () => {
    await fs.rm(file, { force: true });
    await fs.rm(file + '.part', { force: true });
    await fs.rmdir(directory);
  });
  const saved = {};
  const cache = {
    get: (key, fallback) => saved[key] ?? fallback,
    set: (key, value) => {
      if (typeof key === 'string') saved[key] = value;
      else Object.assign(saved, key);
    },
  };
  const installed = [];
  const create = () => new Updater({
    current: { version: '1.9.0', versionCode: 190 }, cache, directory,
    request: async (url, options) => {
      if (url.endsWith('.atom')) return new Response(entry);
      if (options.method === 'HEAD') return new Response(null);
      return download(url, options);
    },
    notify: () => {},
    install: target => installed.push(target),
  });
  const updater = create();
  await updater.check(true);
  return { updater, create, file, installed };
}

test('daily check and read status survive restart, manual refresh failure preserves messages', async t => {
  const { updater, create } = await setup(t);
  assert(updater.state.unread);
  updater.markRead();
  const restarted = create();
  restarted.request = async () => { throw new Error('offline'); };
  await restarted.check(true);
  assert.equal(restarted.state.error, '');
  assert.equal(restarted.state.unread, false);
  await restarted.check();
  assert(restarted.state.error);
  assert.equal(restarted.state.available.version, '1.10.0');
});

test('resume, deduplicate, reuse a verified file and check again before launch', async t => {
  const { updater, create, file, installed } = await setup(t, (url, { headers }) => {
    assert.equal(url, RELEASES + '/download/v1.10.0/Crosshair.Setup.1.10.0.exe');
    assert.equal(headers.Range, 'bytes=4-');
    return new Response(bytes.subarray(4), {
      status: 206,
      headers: { 'content-range': `bytes 4-${bytes.length - 1}/${bytes.length}`, 'content-length': bytes.length - 4 },
    });
  });
  await fs.writeFile(file + '.part', bytes.subarray(0, 4));
  assert.deepEqual(await Promise.all([updater.download(), updater.download()]), [true, false]);
  assert.equal(updater.state.progress.received, bytes.length);
  const restarted = create();
  await restarted.check(true);
  assert(restarted.state.ready);
  await restarted.installReady();
  assert.deepEqual(installed, [file]);
  await fs.writeFile(file, 'changed');
  await restarted.installReady();
  assert(!restarted.state.ready);
  assert.deepEqual(installed, [file]);
});

test('a corrupt response cannot launch and a full retry can recover', async t => {
  let response = 'corrupted';
  const { updater, installed, file } = await setup(t, () => new Response(response));
  assert.equal(await updater.download(), false);
  assert.match(updater.state.error, /SHA-256/);
  await updater.installReady();
  assert.deepEqual(installed, []);
  await assert.rejects(fs.stat(file + '.part'), { code: 'ENOENT' });
  response = bytes;
  assert(await updater.download());
  assert.deepEqual(await fs.readFile(file), bytes);
});
