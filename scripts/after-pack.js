'use strict';
// signAndEditExecutable 关闭时，使用自带的 rcedit 写入 Windows 文件属性与应用图标。
const { execFileSync } = require('child_process');
const path = require('path');

module.exports = async function afterPack(context) {
  const { appOutDir, packager } = context;
  const projectDir = packager.projectDir;
  const { productFilename, productName, version } = packager.appInfo;
  const exeName = `${productFilename}.exe`;
  const exePath = path.join(appOutDir, exeName);
  const icoPath = path.join(projectDir, 'assets', 'custom.ico');
  const rcedit = path.join(projectDir, 'scripts', 'vendor', 'rcedit-x64.exe');
  execFileSync(rcedit, [
    exePath, '--set-icon', icoPath,
    '--set-product-version', version, '--set-file-version', version,
    '--set-version-string', 'ProductName', productName,
    '--set-version-string', 'FileDescription', productName,
    '--set-version-string', 'OriginalFilename', exeName,
  ], { stdio: 'pipe' });
  console.log(`[after-pack] ${exeName} ${version} 已写入图标和版本信息`);
};
