'use strict';

const updates = window.crosshairAPI.updates;
const updatesBtn = document.getElementById('updatesBtn');
const updatesModal = document.getElementById('updatesModal');
const closeUpdates = document.getElementById('closeUpdates');
const checkUpdates = document.getElementById('checkUpdates');
const readUpdates = document.getElementById('readUpdates');
const updateHistory = document.getElementById('updateHistory');
const updateError = document.getElementById('updateError');
const updateProgress = document.getElementById('updateProgress');
const downloadUpdate = document.getElementById('downloadUpdate');
let updateState;
let historyKey;

function releaseNotes(release) {
  const notes = document.createElement('div');
  notes.className = 'release-notes';
  for (const line of release.notes.split('\n')) {
    const heading = /^#{1,6}\s+/.test(line);
    const item = document.createElement(heading ? 'h3' : 'p');
    item.textContent = line.replace(/^#{1,6}\s+/, '').replace(/^[-*]\s+/, '• ')
      .replace(/\*\*|`/g, '').replace(/\[([^\]]+)\]\([^)]+\)/g, '$1');
    notes.appendChild(item);
  }
  if (!release.notes) notes.textContent = '请在 GitHub 发布页查看此版本说明。';
  return notes;
}

function renderHistory(data) {
  const key = JSON.stringify([data.releases, data.readThrough]);
  if (key === historyKey) return;
  historyKey = key;
  const expanded = new Map(Array.from(updateHistory.children, el => [el.dataset.version, el.open]));
  updateHistory.replaceChildren();
  data.releases.forEach((release, index) => {
    const details = document.createElement('details');
    details.dataset.version = release.version;
    details.open = expanded.get(release.version) ?? index === 0;
    const summary = document.createElement('summary');
    summary.textContent = 'v' + release.version;
    if (release.code > data.readThrough) {
      const dot = document.createElement('span');
      dot.className = 'unread-dot';
      dot.setAttribute('aria-label', '未读');
      summary.appendChild(dot);
    }
    const label = document.createElement('span');
    if (data.available?.version === release.version) {
      label.textContent = '可更新';
      label.className = 'can-update';
    } else if (release.version === data.current) {
      label.textContent = '已安装';
    }
    const date = document.createElement('time');
    date.textContent = release.date;
    summary.append(label, date);
    details.append(summary, releaseNotes(release));
    updateHistory.appendChild(details);
  });
}

function renderUpdates(data) {
  updateState = data;
  const { current, available, unread, phase, progress, ready, error } = data;
  document.getElementById('updatesDot').hidden = !unread;
  readUpdates.hidden = !unread;
  checkUpdates.disabled = phase !== 'idle';
  let summary = `当前版本 v${current}`;
  let detail = '每天首次启动时自动检查';
  let action = ready ? '立即安装' : '下载并安装';
  if (phase === 'checking') {
    detail = '正在检查更新…';
  } else if (available) {
    summary = `发现新版本 v${available.version}`;
    detail = `当前版本 v${current}`;
    if (!available.sha256) detail = '缺少安装包校验信息，请前往 GitHub 发布页。';
    else if (phase === 'installing') detail = '正在校验并启动安装程序…';
    else if (phase === 'downloading') {
      const { received = 0, total = 0 } = progress || {};
      detail = `已下载 ${(received / 1048576).toFixed(1)} MB`;
      action = '正在下载…';
      if (total) {
        updateProgress.value = received / total;
        action = received === total ? '正在校验…' : `下载中 ${Math.floor(received / total * 100)}%`;
      } else {
        updateProgress.removeAttribute('value');
      }
    } else if (ready) detail = '安装包已通过 SHA-256 校验，安装时将退出 Crosshair。';
  } else if (!error && data.releases.length) {
    if (current === data.releases[0].version) summary = `v${current} 已是最新版本`;
    else detail = `GitHub 最新发布 v${data.releases[0].version}`;
  }
  document.getElementById('updateSummary').textContent = summary;
  document.getElementById('updateDetail').textContent = detail;
  updateError.hidden = !error;
  updateError.textContent = error;
  updateProgress.hidden = phase !== 'downloading';
  downloadUpdate.hidden = !available?.sha256;
  downloadUpdate.disabled = phase !== 'idle';
  downloadUpdate.textContent = action;
  renderHistory(data);
}

function showUpdatePanel() {
  if (!updatesModal.open) openDialog(updatesModal, closeUpdates);
}

updatesBtn.addEventListener('click', showUpdatePanel);
closeUpdates.addEventListener('click', () => closeDialog(updatesModal));
updatesModal.addEventListener('click', event => {
  if (event.target === updatesModal) closeDialog(updatesModal);
});
checkUpdates.addEventListener('click', () => updates.check());
readUpdates.addEventListener('click', () => updates.markRead());
document.getElementById('openReleases').addEventListener('click', () => updates.openReleases());
downloadUpdate.addEventListener('click', async () => {
  if (updateState.ready) return updates.install();
  const downloaded = await updates.download();
  if (downloaded && updatesModal.open && document.hasFocus()) await updates.install();
});
updates.onOpen(showUpdatePanel);
updates.onChange(renderUpdates);
updates.getState().then(renderUpdates);
