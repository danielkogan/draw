// Just enough PNG for the bake: reading images of up to 8 bits without
// interlacing, and writing 8-bit RGB.

import { inflateSync, deflateSync, crc32 } from 'node:zlib';
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const CHANNELS = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }; // gray, rgb, palette, gray+alpha, rgba

// Returns { width, height, channels, data } with rows top to bottom.
export function decodePng(bytes) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (dv.getUint32(0) !== 0x89504e47) throw new Error('only PNG textures are supported');
  let off = 8, width = 0, height = 0, channels = 0, depth = 8, palette = null;
  const idat = [];
  while (off < bytes.length) {
    const len = dv.getUint32(off), type = String.fromCharCode(...bytes.subarray(off + 4, off + 8));
    const body = bytes.subarray(off + 8, off + 8 + len);
    if (type === 'IHDR') {
      width = dv.getUint32(off + 8); height = dv.getUint32(off + 12);
      const color = body[9], interlace = body[12];
      depth = body[8];
      channels = CHANNELS[color];
      if (depth > 8 || !channels || interlace) throw new Error(`unsupported PNG (depth ${depth}, color ${color}, interlace ${interlace})`);
    } else if (type === 'PLTE') palette = body;
    else if (type === 'IDAT') idat.push(body);
    else if (type === 'IEND') break;
    off += 12 + len;
  }
  const raw = inflateSync(Buffer.concat(idat));
  // below 8 bits several pixels share a byte, and a byte is filtered with the one before it
  const stride = Math.ceil((width * channels * depth) / 8), step = Math.max(1, (channels * depth) >> 3);
  let data = new Uint8Array(height * stride);
  for (let y = 0; y < height; y++) {
    const f = raw[y * (stride + 1)], src = y * (stride + 1) + 1, dst = y * stride;
    for (let x = 0; x < stride; x++) {
      const a = x >= step ? data[dst + x - step] : 0;
      const b = y ? data[dst - stride + x] : 0;
      const c = y && x >= step ? data[dst - stride + x - step] : 0;
      let p = 0;
      if (f === 1) p = a;
      else if (f === 2) p = b;
      else if (f === 3) p = (a + b) >> 1;
      else if (f === 4) {
        const pa = Math.abs(b - c), pb = Math.abs(a - c), pc = Math.abs(a + b - 2 * c);
        p = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      data[dst + x] = (raw[src + x] + p) & 255;
    }
  }
  if (depth < 8) {
    const mask = (1 << depth) - 1, scale = palette ? 1 : 255 / mask, wide = new Uint8Array(width * height);
    for (let y = 0; y < height; y++)
      for (let x = 0; x < width; x++)
        wide[y * width + x] = ((data[y * stride + ((x * depth) >> 3)] >> (8 - depth - ((x * depth) & 7))) & mask) * scale;
    data = wide;
  }
  if (palette && channels === 1) {
    const rgb = new Uint8Array(width * height * 3);
    for (let i = 0; i < data.length; i++) for (let c = 0; c < 3; c++) rgb[3 * i + c] = palette[3 * data[i] + c];
    return { width, height, channels: 3, data: rgb };
  }
  return { width, height, channels, data };
}

// rgb: width * height * 3 bytes, rows top to bottom.
export function encodePng(width, height, rgb) {
  const stride = width * 3, raw = Buffer.alloc(height * (stride + 1));
  for (let y = 0; y < height; y++) {
    // filter "up" (2): neighbouring rows of the atlas are much alike
    raw[y * (stride + 1)] = 2;
    for (let x = 0; x < stride; x++)
      raw[y * (stride + 1) + 1 + x] = (rgb[y * stride + x] - (y ? rgb[(y - 1) * stride + x] : 0)) & 255;
  }
  const chunk = (type, body) => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(body.length);
    head.write(type, 4, 'ascii');
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), body])));
    return Buffer.concat([head, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width); ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = 2; // 8-bit rgb
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0)),
  ]);
}

// An image as PNG bytes; JPEGs are converted with macOS's sips.
export function toPng(bytes) {
  if (bytes[0] === 0x89 && bytes[1] === 0x50) return bytes;
  if (!(bytes[0] === 0xff && bytes[1] === 0xd8)) throw new Error('texture is neither PNG nor JPEG');
  const dir = mkdtempSync(join(tmpdir(), 'dino-texture-'));
  try {
    writeFileSync(join(dir, 'in.jpg'), bytes);
    execFileSync('sips', ['-s', 'format', 'png', join(dir, 'in.jpg'), '--out', join(dir, 'out.png')], { stdio: 'ignore' });
    return readFileSync(join(dir, 'out.png'));
  } catch (err) {
    throw new Error(`could not turn a JPEG texture into PNG (sips is macOS only): ${err.message}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
