'use strict';
// 生成多风格应用图标：assets/icons/<style>/icon.png(256) + tray.png(32) + preview.png
const zlib = require('zlib');
const fs = require('fs');
const path = require('path');

/* ---------- PNG 编码 ---------- */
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
    raw[y * stride] = 0;
    rgba.copy(raw, y * stride + 1, y * width * 4, (y + 1) * width * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', idat),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/* ---------- 工具 ---------- */
function hexToRgb(hex) {
  const h = hex.replace('#', '');
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}
function blendPixel(buf, i, color, alpha) {
  const a = alpha / 255;
  buf[i] = Math.round(color[0] * a + buf[i] * (1 - a));
  buf[i + 1] = Math.round(color[1] * a + buf[i + 1] * (1 - a));
  buf[i + 2] = Math.round(color[2] * a + buf[i + 2] * (1 - a));
  buf[i + 3] = Math.round(255 * a + buf[i + 3] * (1 - a));
}
function setPixel(buf, i, color) {
  buf[i] = color[0];
  buf[i + 1] = color[1];
  buf[i + 2] = color[2];
  buf[i + 3] = 255;
}

/* ---------- 形状判定（输入已按 256 基准缩放） ---------- */
function inCross(dx, dy, gap, arm, thick, pad) {
  const g = Math.max(0, gap - pad);
  const a = arm + pad;
  const t = thick + pad;
  const ax = Math.abs(dx);
  const ay = Math.abs(dy);
  return (ax >= g && ax <= a && ay <= t) || (ay >= g && ay <= a && ax <= t);
}
function inRing(dx, dy, r, w, pad) {
  const d = Math.hypot(dx, dy);
  return d >= r - w / 2 - pad && d <= r + w / 2 + pad;
}
function inDot(dx, dy, r, pad) {
  return Math.hypot(dx, dy) <= r + pad;
}
function inRoundedRect(px, py, cx, cy, half, rad) {
  const qx = Math.abs(px - cx) - (half - rad);
  const qy = Math.abs(py - cy) - (half - rad);
  const ax = Math.max(qx, 0);
  const ay = Math.max(qy, 0);
  return ax * ax + ay * ay <= rad * rad;
}

/* ---------- 渲染 ---------- */
function render(size, style) {
  const buf = Buffer.alloc(size * size * 4);
  const s = size / 256;
  const half = size / 2;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = x - half;
      const dy = y - half;
      for (const sh of style.shapes) {
        let hit = false;
        let color = null;
        if (sh.type === 'cross' && inCross(dx, dy, sh.gap * s, sh.arm * s, sh.thick * s, (sh.pad || 0) * s)) {
          hit = true;
          color = hexToRgb(sh.color);
        } else if (sh.type === 'cross-grad' && inCross(dx, dy, sh.gap * s, sh.arm * s, sh.thick * s, (sh.pad || 0) * s)) {
          hit = true;
          const t = (x / size - 0.5) * 2; // -1..1
          const from = hexToRgb(sh.from);
          const to = hexToRgb(sh.to);
          const tt = (t + 1) / 2;
          color = [
            Math.round(from[0] + (to[0] - from[0]) * tt),
            Math.round(from[1] + (to[1] - from[1]) * tt),
            Math.round(from[2] + (to[2] - from[2]) * tt),
          ];
        } else if (sh.type === 'ring' && inRing(dx, dy, sh.r * s, sh.w * s, (sh.pad || 0) * s)) {
          hit = true;
          color = hexToRgb(sh.color);
        } else if (sh.type === 'dot' && inDot(dx, dy, sh.r * s, (sh.pad || 0) * s)) {
          hit = true;
          color = hexToRgb(sh.color);
        } else if (sh.type === 'rrect' && inRoundedRect(x, y, (sh.cx || 128) * s, (sh.cy || 128) * s, sh.half * s, sh.radius * s)) {
          hit = true;
          color = hexToRgb(sh.color);
        }
        if (hit) {
          const i = (y * size + x) * 4;
          const alpha = sh.alpha == null ? 255 : sh.alpha;
          if (alpha >= 255) setPixel(buf, i, color);
          else blendPixel(buf, i, color, alpha);
        }
      }
    }
  }
  return buf;
}

/* ---------- 降采样 ---------- */
function downsample(src, srcSize, dstSize) {
  const factor = srcSize / dstSize;
  const dst = Buffer.alloc(dstSize * dstSize * 4);
  for (let y = 0; y < dstSize; y++) {
    for (let x = 0; x < dstSize; x++) {
      const x0 = Math.floor(x * factor);
      const x1 = Math.min(srcSize - 1, Math.ceil((x + 1) * factor) - 1);
      const y0 = Math.floor(y * factor);
      const y1 = Math.min(srcSize - 1, Math.ceil((y + 1) * factor) - 1);
      let r = 0, g = 0, b = 0, a = 0, n = 0;
      for (let yy = y0; yy <= y1; yy++) {
        for (let xx = x0; xx <= x1; xx++) {
          const i = (yy * srcSize + xx) * 4;
          r += src[i]; g += src[i + 1]; b += src[i + 2]; a += src[i + 3]; n++;
        }
      }
      const j = (y * dstSize + x) * 4;
      dst[j] = Math.round(r / n);
      dst[j + 1] = Math.round(g / n);
      dst[j + 2] = Math.round(b / n);
      dst[j + 3] = Math.round(a / n);
    }
  }
  return dst;
}

/* ---------- 风格定义 ---------- */
const STYLES = {
  classic: {
    name: '经典白十字',
    shapes: [
      { type: 'cross', gap: 46, arm: 118, thick: 13, pad: 2.5, color: '#000000' },
      { type: 'cross', gap: 46, arm: 118, thick: 13, color: '#ffffff' },
    ],
  },
  ring: {
    name: '蓝色圆环',
    shapes: [
      { type: 'ring', r: 62, w: 16, pad: 3, color: '#1f3a6b' },
      { type: 'ring', r: 62, w: 16, color: '#4d96ff' },
      { type: 'dot', r: 12, pad: 3, color: '#1f3a6b' },
      { type: 'dot', r: 9, color: '#ffffff' },
    ],
  },
  gradient: {
    name: '渐变十字',
    shapes: [
      { type: 'cross', gap: 46, arm: 118, thick: 13, pad: 2.5, color: '#1b1140' },
      { type: 'cross-grad', gap: 46, arm: 118, thick: 13, from: '#845ef7', to: '#4d96ff' },
    ],
  },
  flat: {
    name: '扁平蓝十字',
    shapes: [
      { type: 'cross', gap: 52, arm: 112, thick: 16, color: '#2f7bff' },
    ],
  },
  neon: {
    name: '霓虹绿准星',
    shapes: [
      { type: 'rrect', cx: 128, cy: 128, half: 112, radius: 36, color: '#101820' },
      { type: 'cross', gap: 44, arm: 110, thick: 11, pad: 7, color: '#39ff88', alpha: 42 },
      { type: 'cross', gap: 44, arm: 110, thick: 11, pad: 3.5, color: '#39ff88', alpha: 110 },
      { type: 'cross', gap: 44, arm: 110, thick: 11, color: '#d8ffe9' },
      { type: 'dot', r: 5, color: '#39ff88' },
    ],
  },
  reddot: {
    name: '红点准星',
    shapes: [
      { type: 'ring', r: 58, w: 12, pad: 3, color: '#4a1a1a' },
      { type: 'ring', r: 58, w: 12, color: '#ffffff' },
      { type: 'dot', r: 16, pad: 3, color: '#4a1a1a' },
      { type: 'dot', r: 13, color: '#ff3b3b' },
    ],
  },
};

/* ---------- 生成 ---------- */
const outDir = path.join(__dirname, '..', 'assets', 'icons');
fs.mkdirSync(outDir, { recursive: true });

const names = Object.keys(STYLES);
for (const name of names) {
  const style = STYLES[name];
  const big = downsample(render(512, style), 512, 256); // 256 icon
  const tray = downsample(big, 256, 32);                 // 32 tray
  const dir = path.join(outDir, name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'icon.png'), encodePng(256, 256, big));
  fs.writeFileSync(path.join(dir, 'tray.png'), encodePng(32, 32, tray));
  console.log(`generated ${name}: ${style.name}`);
}

/* ---------- 预览图 ---------- */
const slot = 250;
const pad = 30;
const W = pad + names.length * slot + pad;
const H = 300;
const bg = hexToRgb('#1e1f24');
const prev = Buffer.alloc(W * H * 4);
for (let i = 0; i < prev.length; i += 4) {
  prev[i] = bg[0]; prev[i + 1] = bg[1]; prev[i + 2] = bg[2]; prev[i + 3] = 255;
}
names.forEach((name, idx) => {
  const icon = downsample(render(512, STYLES[name]), 512, 200);
  const ox = pad + idx * slot + (slot - 200) / 2;
  const oy = (H - 200) / 2;
  for (let y = 0; y < 200; y++) {
    for (let x = 0; x < 200; x++) {
      const si = (y * 200 + x) * 4;
      const a = icon[si + 3] / 255;
      const di = ((oy + y) * W + ox + x) * 4;
      prev[di] = Math.round(icon[si] * a + prev[di] * (1 - a));
      prev[di + 1] = Math.round(icon[si + 1] * a + prev[di + 1] * (1 - a));
      prev[di + 2] = Math.round(icon[si + 2] * a + prev[di + 2] * (1 - a));
      prev[di + 3] = 255;
    }
  }
});
fs.writeFileSync(path.join(outDir, 'preview.png'), encodePng(W, H, prev));
console.log(`preview.png: ${W}x${H}`);