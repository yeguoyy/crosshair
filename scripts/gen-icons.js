// 生成托盘图标与打包图标（纯 Node，无外部依赖）
'use strict';
const zlib = require('zlib');
const fs = require('fs');
const path = require('path');

const CRC_TABLE = new Int32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  CRC_TABLE[n] = c;
}
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}
function encodePng(width, height, rgba) {
  const stride = width * 4 + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    raw[y * stride] = 0; // filter: none
    rgba.copy(raw, y * stride + 1, y * width * 4, (y + 1) * width * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;  // bit depth
  ihdr[9] = 6;  // color type RGBA
  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', idat),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function drawCrosshair(size) {
  const px = Buffer.alloc(size * size * 4);
  const s = size / 256;
  const half = size / 2;
  const inShape = (x, y, pad) => {
    const dx = x - half;
    const dy = y - half;
    const ax = Math.abs(dx);
    const ay = Math.abs(dy);
    const d = Math.hypot(dx, dy);
    const gap = (46 - pad) * s;
    const arm = (116 + pad) * s;
    const thick = (13 + pad) * s;
    const armHit = (ax >= gap && ax <= arm && ay <= thick) || (ay >= gap && ay <= arm && ax <= thick);
    const ringR0 = (48 - pad) * s;
    const ringR1 = (56 + pad) * s;
    const ringHit = d >= ringR0 && d <= ringR1;
    const dotHit = d <= (10 + pad) * s;
    return armHit || ringHit || dotHit;
  };
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const white = inShape(x, y, 0);
      const outline = inShape(x, y, 2.4);
      const i = (y * size + x) * 4;
      if (white) {
        px[i] = 255; px[i + 1] = 255; px[i + 2] = 255; px[i + 3] = 255;
      } else if (outline) {
        px[i] = 0; px[i + 1] = 0; px[i + 2] = 0; px[i + 3] = 255;
      }
    }
  }
  return px;
}

const outDir = path.join(__dirname, '..', 'assets');
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, 'icon.png'), encodePng(256, 256, drawCrosshair(256)));
fs.writeFileSync(path.join(outDir, 'tray.png'), encodePng(32, 32, drawCrosshair(32)));
console.log('icons generated: assets/icon.png, assets/tray.png');
