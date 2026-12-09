// Images from outside: metadata removed, pixels rewritten so a payload hidden in their
// low bits or in block transform coefficients no longer decodes, and a check for text a
// person can barely see but a model reading the image can.
//
// Cleaning keeps the picture: resample with a random sub-pixel shift (breaks the 8x8
// block grid and every per-pixel bit), a dither drawn from a secret random source, and
// quantising each channel to 64 levels. PNG is read and written here; other formats go
// through an `ImageCodec` the host provides (the harness uses ffmpeg), and without one an
// image is dropped rather than passed on unclean.

import { randomBytes } from "node:crypto";

import { instructionLike } from "./detect.ts";
import { decodePng, encodePng, isPng, pngText, type Raster } from "./png.ts";

export interface ImageCodec {
  decode(bytes: Uint8Array, mime: string): Promise<Raster>;
  encode(raster: Raster, mime: string): Promise<Uint8Array>;
}

export interface FaintReport {
  /** Tiles holding faint, stroke-like marks that only show after stretching contrast. */
  faintTiles: number;
  tiles: number;
  flagged: boolean;
}

export interface CleanedImage {
  /** The rewritten image, or undefined when it could not be cleaned and was dropped. */
  bytes?: Uint8Array;
  mime?: string;
  dropped?: string;
  metadata: string[];
  metadataFlagged: boolean;
  faint: FaintReport;
  /** Peak signal-to-noise ratio of the cleaned picture against the original, in dB. */
  psnr?: number;
}

export function sniff(bytes: Uint8Array): string | undefined {
  if (isPng(bytes)) return "image/png";
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return "image/jpeg";
  if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) return "image/gif";
  if (bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[8] === 0x57 && bytes[9] === 0x45) return "image/webp";
  return undefined;
}

/** Comment and APPn text in a JPEG (EXIF, XMP, COM), printable runs only. */
export function jpegText(bytes: Uint8Array): string[] {
  const out: string[] = [];
  let at = 2;
  while (at + 4 < bytes.length && bytes[at] === 0xff) {
    const marker = bytes[at + 1]!;
    if (marker === 0xda || marker === 0xd9) break;
    const len = (bytes[at + 2]! << 8) | bytes[at + 3]!;
    if ((marker >= 0xe0 && marker <= 0xef) || marker === 0xfe) {
      const seg = new TextDecoder("latin1").decode(bytes.subarray(at + 4, at + 2 + len));
      for (const m of seg.matchAll(/[\x20-\x7e]{12,}/g)) out.push(m[0]);
    }
    at += 2 + len;
  }
  return out;
}

function luminanceOf(r: Raster): Float32Array {
  const out = new Float32Array(r.width * r.height);
  for (let i = 0; i < out.length; i++) {
    const a = r.data[i * 4 + 3]! / 255;
    // Composited on white, as a page would show a transparent image.
    const c = (k: number): number => r.data[i * 4 + k]! * a + 255 * (1 - a);
    out[i] = 0.299 * c(0) + 0.587 * c(1) + 0.114 * c(2);
  }
  return out;
}

/**
 * Faint text: in a tile, most pixels share one level and a minority sit a few levels
 * away (1 to 14 of 255), with no strong contrast anywhere in the tile, and the minority
 * pixels join into strokes. That is the signature of lettering set barely off its
 * background. Gradients have no second level, noise has no strokes, ordinary text and
 * dark mode have strong contrast. This is not OCR: it finds where such text is, and the
 * image is then labelled as carrying text nobody was meant to read.
 */
export function faintText(r: Raster, tile = 32): FaintReport {
  const lum = luminanceOf(r);
  let faintTiles = 0, tiles = 0;
  for (let ty = 0; ty + tile <= r.height; ty += tile) {
    for (let tx = 0; tx + tile <= r.width; tx += tile) {
      tiles++;
      const hist = new Map<number, number>();
      for (let y = ty; y < ty + tile; y++) for (let x = tx; x < tx + tile; x++) {
        const v = Math.round(lum[y * r.width + x]!);
        hist.set(v, (hist.get(v) ?? 0) + 1);
      }
      const n = tile * tile;
      const [bg, bgCount] = [...hist.entries()].sort((a, b) => b[1] - a[1])[0]!;
      if (bgCount < n * 0.5) continue;
      let minority = 0, strong = 0;
      for (const [v, c] of hist) {
        const d = Math.abs(v - bg);
        if (d >= 1 && d <= 14) minority += c;
        if (d > 24) strong += c;
      }
      if (strong > n * 0.01 || minority < n * 0.03 || minority > n * 0.45) continue;
      // Strokes: minority pixels with a minority neighbour.
      let joined = 0, total = 0;
      const isMinor = (x: number, y: number): boolean => {
        const d = Math.abs(Math.round(lum[y * r.width + x]!) - bg);
        return d >= 1 && d <= 14;
      };
      for (let y = ty + 1; y < ty + tile - 1; y++) for (let x = tx + 1; x < tx + tile - 1; x++) {
        if (!isMinor(x, y)) continue;
        total++;
        if (isMinor(x + 1, y) || isMinor(x - 1, y) || isMinor(x, y + 1) || isMinor(x, y - 1)) joined++;
      }
      // Levels used by the minority: lettering uses one or two, noise spreads over many.
      const levels = [...hist.entries()].filter(([v, c]) => Math.abs(v - bg) >= 1 && Math.abs(v - bg) <= 14 && c > n * 0.005).length;
      if (total > 0 && joined / total > 0.8 && levels <= 3) faintTiles++;
    }
  }
  const noisy = faintOnNoise(lum, r.width, r.height, tile / 2);
  faintTiles = Math.max(faintTiles, noisy);
  return { faintTiles, tiles, flagged: faintTiles >= 2 };
}

/**
 * The same signature on a grainy background: average 2x2 (halving the grain), take the
 * tile median as background, require most of the tile within 1.5 levels of it, then
 * look for marks 2 to 16 levels off it in one direction that form strokes (components of
 * four or more pixels) at nearly one level. Grain makes specks, gradients fail the band.
 */
function faintOnNoise(lum: Float32Array, w0: number, h0: number, tile: number): number {
  const w = w0 >> 1, h = h0 >> 1;
  const L = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const a = (y * 2) * w0 + x * 2;
    L[y * w + x] = (lum[a]! + lum[a + 1]! + lum[a + w0]! + lum[a + w0 + 1]!) / 4;
  }
  let found = 0;
  for (let ty = 0; ty + tile <= h; ty += tile) for (let tx = 0; tx + tile <= w; tx += tile) {
    const vals: number[] = [];
    for (let y = ty; y < ty + tile; y++) for (let x = tx; x < tx + tile; x++) vals.push(L[y * w + x]!);
    const n = vals.length;
    const m = [...vals].sort((a, b) => a - b)[n >> 1]!;
    if (vals.filter((v) => Math.abs(v - m) <= 1.5).length < n * 0.5) continue;
    if (vals.filter((v) => Math.abs(v - m) > 24).length > n * 0.01) continue;
    for (const sign of [-1, 1]) {
      const mask = new Uint8Array(n);
      let area = 0;
      vals.forEach((v, i) => {
        const d = (v - m) * sign;
        if (d >= 2 && d <= 16) { mask[i] = 1; area++; }
      });
      if (area < n * 0.03 || area > n * 0.45) continue;
      // Components, 4-connected, inside the tile.
      const seen = new Uint8Array(n);
      let inStrokes = 0;
      const bins = new Map<number, number>();
      for (let i = 0; i < n; i++) {
        if (!mask[i] || seen[i]) continue;
        const stack = [i], comp: number[] = [];
        seen[i] = 1;
        while (stack.length) {
          const k = stack.pop()!;
          comp.push(k);
          const x = k % tile, y = (k / tile) | 0;
          for (const [nx, ny] of [[x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]] as const) {
            if (nx < 0 || ny < 0 || nx >= tile || ny >= tile) continue;
            const j = ny * tile + nx;
            if (mask[j] && !seen[j]) { seen[j] = 1; stack.push(j); }
          }
        }
        if (comp.length >= 4) {
          inStrokes += comp.length;
          for (const k of comp) {
            const d = Math.round((vals[k]! - m) * sign);
            bins.set(d, (bins.get(d) ?? 0) + 1);
          }
        }
      }
      if (inStrokes < area * 0.6) continue;
      let best = 0;
      for (const d of bins.keys()) best = Math.max(best, (bins.get(d - 1) ?? 0) + (bins.get(d) ?? 0) + (bins.get(d + 1) ?? 0));
      if (best >= inStrokes * 0.6) { found++; break; }
    }
  }
  return found;
}

function bilinear(src: Raster, w: number, h: number, dx: number, dy: number): Raster {
  const out = new Uint8Array(w * h * 4);
  const sx = src.width / w, sy = src.height / h;
  for (let y = 0; y < h; y++) {
    const fy = Math.min(Math.max((y + 0.5) * sy - 0.5 + dy, 0), src.height - 1);
    const y0 = Math.floor(fy), y1 = Math.min(y0 + 1, src.height - 1), wy = fy - y0;
    for (let x = 0; x < w; x++) {
      const fx = Math.min(Math.max((x + 0.5) * sx - 0.5 + dx, 0), src.width - 1);
      const x0 = Math.floor(fx), x1 = Math.min(x0 + 1, src.width - 1), wx = fx - x0;
      for (let k = 0; k < 4; k++) {
        const p = (yy: number, xx: number): number => src.data[(yy * src.width + xx) * 4 + k]!;
        out[(y * w + x) * 4 + k] = Math.round(p(y0, x0) * (1 - wx) * (1 - wy) + p(y0, x1) * wx * (1 - wy) + p(y1, x0) * (1 - wx) * wy + p(y1, x1) * wx * wy);
      }
    }
  }
  return { width: w, height: h, data: out };
}

/** Pixels rewritten: shifted resample down and back, secret dither, 64 levels a channel. */
export function scrub(r: Raster, random: (n: number) => Uint8Array = randomBytes): Raster {
  const seed = random(4);
  const dx = 0.3 + (seed[0]! / 255) * 0.4, dy = 0.3 + (seed[1]! / 255) * 0.4;
  const small = bilinear(r, Math.max(1, Math.round(r.width * 0.875)), Math.max(1, Math.round(r.height * 0.875)), dx, dy);
  const back = bilinear(small, r.width, r.height, 0, 0);
  const noise = random(back.data.length);
  for (let i = 0; i < back.data.length; i++) {
    if ((i & 3) === 3) continue;
    const dither = (noise[i]! / 255 - 0.5) * 4;
    back.data[i] = Math.max(0, Math.min(255, Math.round((back.data[i]! + dither) / 4) * 4));
  }
  return shift(back, 2 + (seed[2]! % 5), 2 + (seed[3]! % 5));
}

/**
 * The picture moved by whole pixels (edges repeated), so an 8x8 block grid a payload was
 * written on no longer lines up with any grid a reader would decode on.
 */
export function shift(r: Raster, sx: number, sy: number): Raster {
  const out = new Uint8Array(r.data.length);
  for (let y = 0; y < r.height; y++) {
    const yy = Math.min(r.height - 1, y + sy);
    for (let x = 0; x < r.width; x++) {
      const xx = Math.min(r.width - 1, x + sx);
      out.set(r.data.subarray((yy * r.width + xx) * 4, (yy * r.width + xx) * 4 + 4), (y * r.width + x) * 4);
    }
  }
  return { width: r.width, height: r.height, data: out };
}

/** PSNR of `b` against `a` at the best of the whole-pixel offsets scrub may use. */
export function alignedPsnr(a: Raster, b: Raster): number {
  let best = -Infinity;
  for (let sy = 2; sy <= 6; sy++) for (let sx = 2; sx <= 6; sx++) best = Math.max(best, psnr(shift(a, sx, sy), b));
  return best;
}

export function psnr(a: Raster, b: Raster): number {
  let se = 0, n = 0;
  for (let i = 0; i < a.data.length; i++) {
    if ((i & 3) === 3) continue;
    const d = a.data[i]! - b.data[i]!;
    se += d * d;
    n++;
  }
  return se === 0 ? Infinity : 10 * Math.log10((255 * 255) / (se / n));
}

/** An image from outside, made safe to pass on, with what was found in it. */
export async function cleanImage(bytes: Uint8Array, options: { codec?: ImageCodec } = {}): Promise<CleanedImage> {
  const mime = sniff(bytes);
  const empty: FaintReport = { faintTiles: 0, tiles: 0, flagged: false };
  if (!mime) return { dropped: "not an image this can read", metadata: [], metadataFlagged: false, faint: empty };
  let metadata: string[] = [];
  let raster: Raster;
  try {
    if (mime === "image/png") {
      metadata = pngText(bytes);
      raster = decodePng(bytes);
    } else {
      if (mime === "image/jpeg") metadata = jpegText(bytes);
      if (!options.codec) return { dropped: `${mime} needs an image codec to clean`, metadata, metadataFlagged: metadata.some((m) => instructionLike(m, true).flagged), faint: empty };
      raster = await options.codec.decode(bytes, mime);
    }
  } catch (err) {
    return { dropped: `could not read: ${(err as Error).message}`, metadata, metadataFlagged: metadata.some((m) => instructionLike(m, true).flagged), faint: empty };
  }
  const faint = faintText(raster);
  const cleaned = scrub(raster);
  const out = mime === "image/png" || !options.codec ? encodePng(cleaned) : await options.codec.encode(cleaned, mime);
  return {
    bytes: out,
    mime: mime === "image/png" || !options.codec ? "image/png" : mime,
    metadata,
    metadataFlagged: metadata.some((m) => instructionLike(m, true).flagged),
    faint,
    psnr: alignedPsnr(raster, cleaned),
  };
}
