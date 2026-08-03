'use strict';
// afterPack hook：用 rcedit 给打包后的 exe 嵌入自定义图标（解决 signAndEditExecutable:false 时 exe 无图标的问题）
const { execFileSync } = require('child_process');
const path = require('path');

module.exports = async function afterPack(context) {
  const { appOutDir, packager } = context;
  const projectDir = packager.projectDir;
  const exeName = `${packager.appInfo.productFilename}.exe`;
  const exePath = path.join(appOutDir, exeName);
  const icoPath = path.join(projectDir, 'assets', 'custom.ico');
  const rcedit = path.join(projectDir, 'scripts', 'vendor', 'rcedit-x64.exe');
  execFileSync(rcedit, [exePath, '--set-icon', icoPath], { stdio: 'pipe' });
  console.log(`[after-pack] 已为 ${exeName} 嵌入自定义图标`);
};