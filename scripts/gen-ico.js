'use strict';
const fs = require('fs');
const path = require('path');
const png = fs.readFileSync(path.join(__dirname, '..', 'assets', 'custom-icon.png'));
const header = Buffer.alloc(6);
header.writeUInt16LE(0, 0);  // reserved
header.writeUInt16LE(1, 2);  // type: icon
header.writeUInt16LE(1, 4);  // count: 1
const entry = Buffer.alloc(16);
entry[0] = 0;   // width 0 => 256
entry[1] = 0;   // height 0 => 256
entry[2] = 0;   // colors
entry[3] = 0;   // reserved
entry.writeUInt16LE(1, 4);   // planes
entry.writeUInt16LE(32, 6);  // bit count
entry.writeUInt32LE(png.length, 8);   // image bytes
entry.writeUInt32LE(22, 12);          // offset
fs.writeFileSync(path.join(__dirname, '..', 'assets', 'custom.ico'), Buffer.concat([header, entry, png]));
console.log('assets/custom.ico 生成完成');