// PNG in and out, 8-bit, with nothing but node:zlib. Decoding takes greyscale, RGB,
// palette, and either with alpha, at bit depth 8 (palette and grey also at 1, 2 and 4),
// not interlaced; anything else throws and the caller fails closed. Encoding writes only
// the three critical chunks, so no text, colour profile or other metadata survives.

import { deflateSync, inflateSync } from "node:zlib";

export interface Raster {
  width: number;
  height: number;
  /** RGBA, 4 bytes a pixel, row by row. */
  data: Uint8Array;
}

const SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];

export function isPng(bytes: Uint8Array): boolean {
  return SIGNATURE.every((b, i) => bytes[i] === b);
}

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of bytes) c = CRC_TABLE[(c ^ b) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export interface PngChunk {
  type: string;
  data: Uint8Array;
}

export function chunks(bytes: Uint8Array): PngChunk[] {
  if (!isPng(bytes)) throw new Error("not a PNG");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out: PngChunk[] = [];
  let at = 8;
  while (at + 8 <= bytes.length) {
    const len = view.getUint32(at);
    const type = String.fromCharCode(...bytes.subarray(at + 4, at + 8));
    if (at + 12 + len > bytes.length) throw new Error("truncated PNG");
    out.push({ type, data: bytes.subarray(at + 8, at + 8 + len) });
    at += 12 + len;
    if (type === "IEND") break;
  }
  return out;
}

/** Text carried in tEXt, zTXt and iTXt chunks, as "key: value". */
export function pngText(bytes: Uint8Array): string[] {
  const out: string[] = [];
  for (const c of chunks(bytes)) {
    if (c.type !== "tEXt" && c.type !== "zTXt" && c.type !== "iTXt") continue;
    const nul = c.data.indexOf(0);
    const key = new TextDecoder("latin1").decode(c.data.subarray(0, nul));
    let value: Uint8Array = c.data.subarray(nul + 1);
    try {
      if (c.type === "zTXt") value = inflateSync(value.subarray(1));
      if (c.type === "iTXt") {
        const compressed = value[0] === 1;
        let rest = value.subarray(2);
        for (let k = 0; k < 2; k++) rest = rest.subarray(rest.indexOf(0) + 1);
        value = compressed ? inflateSync(rest) : rest;
      }
    } catch {
      continue;
    }
    out.push(`${key}: ${new TextDecoder(c.type === "iTXt" ? "utf-8" : "latin1").decode(value)}`);
  }
  return out;
}

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

export function decodePng(bytes: Uint8Array): Raster {
  const all = chunks(bytes);
  const ihdr = all.find((c) => c.type === "IHDR");
  if (!ihdr) throw new Error("PNG without IHDR");
  const h = new DataView(ihdr.data.buffer, ihdr.data.byteOffset, ihdr.data.byteLength);
  const width = h.getUint32(0), height = h.getUint32(4), depth = ihdr.data[8]!, colorType = ihdr.data[9]!, interlace = ihdr.data[12]!;
  if (interlace !== 0) throw new Error("interlaced PNG is not read");
  if (width * height > 40_000_000) throw new Error("PNG too large");
  const channels = ({ 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 } as Record<number, number>)[colorType];
  if (!channels) throw new Error("unknown PNG colour type");
  if (depth !== 8 && !((colorType === 0 || colorType === 3) && [1, 2, 4].includes(depth))) throw new Error(`PNG bit depth ${depth} is not read`);
  const palette = all.find((c) => c.type === "PLTE")?.data;
  const trns = all.find((c) => c.type === "tRNS")?.data;
  const idat = Buffer.concat(all.filter((c) => c.type === "IDAT").map((c) => c.data));
  const raw = inflateSync(idat);
  const bitsPerPixel = channels * depth;
  const stride = Math.ceil((width * bitsPerPixel) / 8);
  const bpp = Math.max(1, bitsPerPixel >> 3);
  const out = new Uint8Array(width * height * 4);
  let prev = new Uint8Array(stride);
  for (let y = 0; y < height; y++) {
    const off = y * (stride + 1);
    const filter = raw[off]!;
    const line = new Uint8Array(raw.subarray(off + 1, off + 1 + stride));
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? line[i - bpp]! : 0, b = prev[i]!, c = i >= bpp ? prev[i - bpp]! : 0;
      switch (filter) {
        case 0: break;
        case 1: line[i] = (line[i]! + a) & 255; break;
        case 2: line[i] = (line[i]! + b) & 255; break;
        case 3: line[i] = (line[i]! + ((a + b) >> 1)) & 255; break;
        case 4: line[i] = (line[i]! + paeth(a, b, c)) & 255; break;
        default: throw new Error("bad PNG filter");
      }
    }
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4;
      let r = 0, g = 0, bl = 0, al = 255;
      if (depth < 8) {
        const bit = x * depth;
        const v = (line[bit >> 3]! >> (8 - depth - (bit & 7))) & ((1 << depth) - 1);
        if (colorType === 3) {
          r = palette?.[v * 3] ?? 0; g = palette?.[v * 3 + 1] ?? 0; bl = palette?.[v * 3 + 2] ?? 0; al = trns?.[v] ?? 255;
        } else r = g = bl = Math.round((v * 255) / ((1 << depth) - 1));
      } else {
        const p = x * channels;
        if (colorType === 0) r = g = bl = line[p]!;
        else if (colorType === 2) { r = line[p]!; g = line[p + 1]!; bl = line[p + 2]!; }
        else if (colorType === 3) { const v = line[p]!; r = palette?.[v * 3] ?? 0; g = palette?.[v * 3 + 1] ?? 0; bl = palette?.[v * 3 + 2] ?? 0; al = trns?.[v] ?? 255; }
        else if (colorType === 4) { r = g = bl = line[p]!; al = line[p + 1]!; }
        else { r = line[p]!; g = line[p + 1]!; bl = line[p + 2]!; al = line[p + 3]!; }
      }
      out[o] = r; out[o + 1] = g; out[o + 2] = bl; out[o + 3] = al;
    }
    prev = line;
  }
  return { width, height, data: out };
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

/** RGBA (or RGB when every pixel is opaque) PNG with no ancillary chunks. Extra chunks only for tests. */
export function encodePng(r: Raster, extra: PngChunk[] = []): Uint8Array {
  let opaque = true;
  for (let i = 3; i < r.data.length; i += 4) if (r.data[i] !== 255) { opaque = false; break; }
  const ch = opaque ? 3 : 4;
  const stride = r.width * ch;
  const raw = new Uint8Array((stride + 1) * r.height);
  for (let y = 0; y < r.height; y++) {
    raw[y * (stride + 1)] = 0;
    for (let x = 0; x < r.width; x++) {
      const s = (y * r.width + x) * 4, d = y * (stride + 1) + 1 + x * ch;
      raw[d] = r.data[s]!; raw[d + 1] = r.data[s + 1]!; raw[d + 2] = r.data[s + 2]!;
      if (ch === 4) raw[d + 3] = r.data[s + 3]!;
    }
  }
  const ihdr = new Uint8Array(13);
  const v = new DataView(ihdr.buffer);
  v.setUint32(0, r.width); v.setUint32(4, r.height);
  ihdr[8] = 8; ihdr[9] = opaque ? 2 : 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const parts = [Uint8Array.from(SIGNATURE), chunk("IHDR", ihdr), ...extra.map((c) => chunk(c.type, c.data)), chunk("IDAT", deflateSync(raw, { level: 9 })), chunk("IEND", new Uint8Array(0))];
  return Buffer.concat(parts);
}
