'use strict';

const path = require('path');
const crypto = require('crypto');
const fs = require('fs');
const fsp = require('fs/promises');
const { pipeline } = require('stream/promises');
const { RELEASES, installerName, newerVersion, fetchReleases } = require('./releases');

async function matches(file, sha256) {
  const hash = crypto.createHash('sha256');
  try {
    for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
    return hash.digest('hex') === sha256;
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

async function downloadInstaller(request, release, file, progress) {
  const { version, sha256 } = release;
  const part = file + '.part';
  const url = `${RELEASES}/download/v${version}/${installerName(version)}`;
  const offset = (await fsp.stat(part).catch(() => null))?.size || 0;
  const response = await request(url, {
    headers: offset ? { Range: `bytes=${offset}-` } : {},
    signal: AbortSignal.timeout(15 * 60 * 1000),
  });
  if (response.status === 416 && offset) {
    // The app may have exited between writing the last byte and verifying the file.
    if (await matches(part, sha256)) return fsp.rename(part, file);
    await fsp.unlink(part);
    return downloadInstaller(request, release, file, progress);
  }
  const append = response.status === 206;
  if (append && !response.headers.get('content-range')?.startsWith(`bytes ${offset}-`)) {
    throw new Error('下载位置不匹配，请重试');
  }
  if (!append && response.status !== 200) throw new Error(`下载失败（HTTP ${response.status}），请重试`);
  let received = append ? offset : 0;
  const size = Number(response.headers.get('content-length'));
  const total = size ? received + size : 0;
  let lastUpdate = 0;
  await pipeline(response.body, async function* (source) {
    for await (const chunk of source) {
      received += chunk.length;
      if (Date.now() - lastUpdate >= 200) {
        progress(received, total);
        lastUpdate = Date.now();
      }
      yield chunk;
    }
  }, fs.createWriteStream(part, { flags: append ? 'a' : 'w' }));
  progress(received, total);
  if (total && received !== total) throw new Error('下载中断，请重试');
  if (!await matches(part, sha256)) {
    await fsp.unlink(part);
    throw new Error('安装包 SHA-256 校验失败，请重新下载');
  }
  await fsp.rename(part, file);
}

class Updater {
  constructor({ current, cache, directory, request, notify, install }) {
    this.current = current;
    this.cache = cache;
    this.directory = directory;
    this.request = request;
    this.notify = notify;
    this.install = install;
    this.releases = cache.get('releases', []);
    this.readThrough = cache.get('readThrough', 0);
    this.phase = 'idle';
    this.error = '';
    this.ready = false;
  }

  get available() {
    const latest = this.releases[0];
    return latest && latest.code > this.current.versionCode && newerVersion(latest.version, this.current.version)
      ? latest : null;
  }

  get state() {
    return {
      current: this.current.version,
      releases: this.releases,
      available: this.available,
      unread: (this.available?.code || 0) > this.readThrough,
      readThrough: Math.max(this.readThrough, this.current.versionCode),
      phase: this.phase,
      error: this.error,
      progress: this.progress,
      ready: this.ready,
    };
  }

  markRead() {
    if (!this.state.unread) return;
    this.readThrough = this.available.code;
    this.cache.set('readThrough', this.readThrough);
    this.notify(this.state);
  }

  get file() {
    return path.join(this.directory, installerName(this.available.version));
  }

  async check(automatic = false) {
    if (this.phase !== 'idle') return;
    const today = new Date().toDateString();
    this.phase = 'checking';
    this.error = '';
    this.notify(this.state);
    try {
      if (!automatic || !this.releases.length || this.cache.get('checkedDay') !== today) {
        const releases = await fetchReleases(this.request, this.current.version);
        this.cache.set({ releases, checkedDay: today });
        this.releases = releases;
      }
    } catch {
      this.error = this.releases.length ? '检查失败，正在显示上次获取的记录。' : '无法连接 GitHub，请稍后重试。';
    } finally {
      this.ready = false;
      if (this.available?.sha256) {
        this.ready = await matches(this.file, this.available.sha256).catch(() => false);
      }
      this.phase = 'idle';
      this.notify(this.state);
    }
  }

  async download() {
    if (this.phase !== 'idle' || !this.available?.sha256 || this.ready) return false;
    this.phase = 'downloading';
    this.progress = null;
    this.error = '';
    this.notify(this.state);
    try {
      await fsp.mkdir(this.directory, { recursive: true });
      await downloadInstaller(this.request, this.available, this.file, (received, total) => {
        this.progress = { received, total };
        this.notify(this.state);
      });
      this.ready = true;
      return true;
    } catch (error) {
      this.error = error.message.startsWith('下载') || error.message.includes('SHA-256')
        ? error.message : '下载中断，请重试或前往 GitHub 下载。';
      return false;
    } finally {
      this.phase = 'idle';
      this.notify(this.state);
    }
  }

  async installReady() {
    if (this.phase !== 'idle' || !this.ready || !this.available?.sha256) return;
    this.phase = 'installing';
    this.error = '';
    this.notify(this.state);
    try {
      this.ready = await matches(this.file, this.available.sha256);
      if (!this.ready) {
        this.error = '安装包已丢失或校验失败，请重新下载。';
        return;
      }
      await this.install(this.file);
    } catch {
      this.error = '无法启动安装程序，请重试或前往 GitHub 下载。';
    } finally {
      this.phase = 'idle';
      this.notify(this.state);
    }
  }
}

module.exports = { Updater };
