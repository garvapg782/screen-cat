/**
 * Turns the raw generated cat art into usable sprites.
 *
 * The image model returns opaque RGB PNGs, so the white studio background has
 * to be removed before the cat can float over a desktop. A naive "make white
 * transparent" pass would punch holes in the cat's cream chest and white paws,
 * so instead we flood-fill inwards from the border: only background connected
 * to the edge is cleared, and enclosed light areas survive.
 *
 * Dependency-free on purpose. PNG is simple enough to read and write with
 * nothing but node:zlib, and this keeps the project's install to four packages.
 *
 * Usage: node tools/processSprites.mjs
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { deflateSync, inflateSync } from 'node:zlib';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const RAW_DIR = join(ROOT, 'assets', 'raw');
const OUT_DIR = join(ROOT, 'assets', 'cat');
const TRAY_DIR = join(ROOT, 'assets', 'tray');

const SPRITE_SIZE = 256;
const TRAY_SIZE = 32;
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

// ---------------------------------------------------------------- PNG decoding

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  return pb <= pc ? b : c;
}

/** Decodes an 8-bit non-interlaced RGB or RGBA PNG into a flat RGBA buffer. */
function decodePng(buffer) {
  if (!buffer.subarray(0, 8).equals(PNG_SIGNATURE)) throw new Error('Not a PNG');

  let offset = 8;
  let width = 0;
  let height = 0;
  let channels = 0;
  const idat = [];

  while (offset < buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.subarray(offset + 4, offset + 8).toString('latin1');
    const data = buffer.subarray(offset + 8, offset + 8 + length);

    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      const bitDepth = data[8];
      const colorType = data[9];
      const interlace = data[12];
      if (bitDepth !== 8) throw new Error(`Unsupported bit depth ${bitDepth}`);
      if (interlace !== 0) throw new Error('Interlaced PNG not supported');
      if (colorType === 2) channels = 3;
      else if (colorType === 6) channels = 4;
      else throw new Error(`Unsupported colour type ${colorType}`);
    } else if (type === 'IDAT') {
      idat.push(data);
    } else if (type === 'IEND') {
      break;
    }
    offset += 12 + length;
  }

  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  const pixels = Buffer.alloc(width * height * 4);
  let previous = Buffer.alloc(stride);
  let pos = 0;

  for (let y = 0; y < height; y++) {
    const filter = raw[pos++];
    const line = Buffer.from(raw.subarray(pos, pos + stride));
    pos += stride;

    for (let i = 0; i < stride; i++) {
      const left = i >= channels ? line[i - channels] : 0;
      const up = previous[i];
      const upLeft = i >= channels ? previous[i - channels] : 0;
      switch (filter) {
        case 0:
          break;
        case 1:
          line[i] = (line[i] + left) & 0xff;
          break;
        case 2:
          line[i] = (line[i] + up) & 0xff;
          break;
        case 3:
          line[i] = (line[i] + ((left + up) >> 1)) & 0xff;
          break;
        case 4:
          line[i] = (line[i] + paeth(left, up, upLeft)) & 0xff;
          break;
        default:
          throw new Error(`Unknown filter ${filter}`);
      }
    }

    for (let x = 0; x < width; x++) {
      const src = x * channels;
      const dst = (y * width + x) * 4;
      pixels[dst] = line[src];
      pixels[dst + 1] = line[src + 1];
      pixels[dst + 2] = line[src + 2];
      pixels[dst + 3] = channels === 4 ? line[src + 3] : 255;
    }
    previous = line;
  }

  return { width, height, pixels };
}

// ---------------------------------------------------------------- PNG encoding

function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

function encodePng({ width, height, pixels }) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0; // filter: none
    pixels.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }

  return Buffer.concat([
    PNG_SIGNATURE,
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

// ------------------------------------------------------------ image operations

/**
 * Clears background by flood-filling from the border. Only near-neutral bright
 * pixels reachable from an edge are removed, so interior cream and white areas
 * of the cat are never touched.
 */
function removeBackground({ width, height, pixels }) {
  const isBackgroundish = (i) => {
    const r = pixels[i * 4];
    const g = pixels[i * 4 + 1];
    const b = pixels[i * 4 + 2];
    const min = Math.min(r, g, b);
    const max = Math.max(r, g, b);
    // Bright and close to neutral grey: the studio backdrop, not the cat.
    return min >= 228 && max - min <= 16;
  };

  const background = new Uint8Array(width * height);
  const queue = new Int32Array(width * height);
  let head = 0;
  let tail = 0;

  const push = (i) => {
    if (background[i] || !isBackgroundish(i)) return;
    background[i] = 1;
    queue[tail++] = i;
  };

  for (let x = 0; x < width; x++) {
    push(x);
    push((height - 1) * width + x);
  }
  for (let y = 0; y < height; y++) {
    push(y * width);
    push(y * width + width - 1);
  }

  while (head < tail) {
    const i = queue[head++];
    const x = i % width;
    const y = (i - x) / width;
    if (x > 0) push(i - 1);
    if (x < width - 1) push(i + 1);
    if (y > 0) push(i - width);
    if (y < height - 1) push(i + width);
  }

  let cleared = 0;
  for (let i = 0; i < width * height; i++) {
    if (background[i]) {
      pixels[i * 4 + 3] = 0;
      cleared++;
    }
  }
  return { width, height, pixels, clearedRatio: cleared / (width * height) };
}

function contentBounds({ width, height, pixels }) {
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (pixels[(y * width + x) * 4 + 3] > 8) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < 0) throw new Error('Sprite is fully transparent; background keying was too greedy');
  return { minX, minY, maxX, maxY };
}

/**
 * Crops to the cat, then re-centres it on a square canvas, bottom-aligned so
 * the cat appears to sit on the same ground line in every state instead of
 * jumping around as the sprite swaps.
 */
function squareAndBottomAlign(image, marginRatio = 0.04) {
  const { minX, minY, maxX, maxY } = contentBounds(image);
  const contentW = maxX - minX + 1;
  const contentH = maxY - minY + 1;
  const side = Math.round(Math.max(contentW, contentH) * (1 + marginRatio * 2));
  const out = Buffer.alloc(side * side * 4);
  const offsetX = Math.round((side - contentW) / 2);
  const offsetY = side - contentH - Math.round(side * marginRatio);

  for (let y = 0; y < contentH; y++) {
    for (let x = 0; x < contentW; x++) {
      const src = ((minY + y) * image.width + (minX + x)) * 4;
      const dstX = offsetX + x;
      const dstY = offsetY + y;
      if (dstX < 0 || dstY < 0 || dstX >= side || dstY >= side) continue;
      const dst = (dstY * side + dstX) * 4;
      image.pixels.copy(out, dst, src, src + 4);
    }
  }
  return { width: side, height: side, pixels: out };
}

/**
 * Box-filter downscale. Colour is averaged weighted by alpha so the cleared
 * white background cannot bleed a pale halo around the cat's edges.
 */
function resize({ width, height, pixels }, size) {
  const out = Buffer.alloc(size * size * 4);
  const scaleX = width / size;
  const scaleY = height / size;

  for (let y = 0; y < size; y++) {
    const y0 = Math.floor(y * scaleY);
    const y1 = Math.max(y0 + 1, Math.floor((y + 1) * scaleY));
    for (let x = 0; x < size; x++) {
      const x0 = Math.floor(x * scaleX);
      const x1 = Math.max(x0 + 1, Math.floor((x + 1) * scaleX));

      let r = 0;
      let g = 0;
      let b = 0;
      let alphaSum = 0;
      let count = 0;

      for (let sy = y0; sy < y1 && sy < height; sy++) {
        for (let sx = x0; sx < x1 && sx < width; sx++) {
          const i = (sy * width + sx) * 4;
          const a = pixels[i + 3];
          r += pixels[i] * a;
          g += pixels[i + 1] * a;
          b += pixels[i + 2] * a;
          alphaSum += a;
          count++;
        }
      }

      const dst = (y * size + x) * 4;
      if (alphaSum > 0) {
        out[dst] = Math.round(r / alphaSum);
        out[dst + 1] = Math.round(g / alphaSum);
        out[dst + 2] = Math.round(b / alphaSum);
        out[dst + 3] = Math.round(alphaSum / count);
      }
    }
  }
  return { width: size, height: size, pixels: out };
}

// ------------------------------------------------------------------------ main

const STATES = ['idle', 'watching', 'alert', 'sleeping'];

mkdirSync(OUT_DIR, { recursive: true });
mkdirSync(TRAY_DIR, { recursive: true });

const dataUrls = {};

for (const state of STATES) {
  const decoded = decodePng(readFileSync(join(RAW_DIR, `${state}.png`)));
  const keyed = removeBackground(decoded);
  const framed = squareAndBottomAlign(keyed);
  const sprite = resize(framed, SPRITE_SIZE);
  const png = encodePng(sprite);

  writeFileSync(join(OUT_DIR, `${state}.png`), png);
  dataUrls[state] = `data:image/png;base64,${png.toString('base64')}`;
  console.log(
    `${state}: ${decoded.width}x${decoded.height} -> ${SPRITE_SIZE}x${SPRITE_SIZE}, ` +
      `${(keyed.clearedRatio * 100).toFixed(1)}% cleared as background, ` +
      `${(png.length / 1024).toFixed(0)}KB`,
  );
}

/**
 * The renderer gets the sprites inlined as data URLs. Resolving image paths
 * from a nested HTML entry differs between the dev tree and an asar bundle,
 * and at this size inlining is simply not worth the breakage.
 */
const generated =
  '// Generated by tools/processSprites.mjs. Do not edit by hand.\n' +
  "import type { CatState } from '../shared/types';\n\n" +
  'export const CAT_SPRITES: Record<CatState, string> = {\n' +
  STATES.map((state) => `  ${state}: '${dataUrls[state]}',`).join('\n') +
  '\n};\n';
writeFileSync(join(ROOT, 'src', 'renderer', 'sprites.generated.ts'), generated);
console.log(`src/renderer/sprites.generated.ts: ${(generated.length / 1024).toFixed(0)}KB`);

// The tray needs a tiny icon; reuse the awake and asleep poses.
for (const [state, name] of [
  ['idle', 'watching'],
  ['sleeping', 'paused'],
]) {
  const decoded = decodePng(readFileSync(join(RAW_DIR, `${state}.png`)));
  const framed = squareAndBottomAlign(removeBackground(decoded), 0.02);
  writeFileSync(join(TRAY_DIR, `${name}.png`), encodePng(resize(framed, TRAY_SIZE)));
  console.log(`tray/${name}.png: ${TRAY_SIZE}x${TRAY_SIZE}`);
}
