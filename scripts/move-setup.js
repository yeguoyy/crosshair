'use strict';
// 打包完成后把安装包集中到 dist/setup/ 目录
const fs = require('fs');
const path = require('path');

const dist = path.join(__dirname, '..', 'dist');
const setup = path.join(dist, 'setup');
fs.mkdirSync(setup, { recursive: true });

let moved = 0;
for (const name of fs.readdirSync(dist)) {
  if (/^Crosshair Setup .+\.exe(\.blockmap)?$/.test(name)) {
    fs.renameSync(path.join(dist, name), path.join(setup, name));
    moved += 1;
  }
}
console.log('[move-setup] 已将 ' + moved + ' 个安装包移动到 dist/setup/');
