'use strict';
// 打包完成后把安装包集中到 dist/setup/ 目录
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { version, versionCode } = require('../package.json');
const { installerName } = require('../src/releases');

const dist = path.join(__dirname, '..', 'dist');
const setup = path.join(dist, 'setup');
fs.mkdirSync(setup, { recursive: true });

const name = installerName(version);
const source = path.join(dist, version, name);
const target = path.join(setup, name);
fs.renameSync(source, target);
if (fs.existsSync(source + '.blockmap')) fs.renameSync(source + '.blockmap', target + '.blockmap');
console.log('[move-setup]', target);
const hash = crypto.createHash('sha256');
const input = fs.createReadStream(target);
input.on('data', chunk => hash.update(chunk));
input.on('end', () => {
  console.log(`versionName: ${version}\nversionCode: ${versionCode}\nexe-sha256: ${hash.digest('hex')}`);
});
