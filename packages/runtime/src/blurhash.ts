/**
 * BlurHash decoding (https://blurha.sh, algorithm by Wolt, MIT) for the image placeholder of design.md D-13.6. The
 * media module computes `asset.placeholder` at upload (server/internal/media/blurhash.go); renderers show it until
 * the image has loaded. Pure and platform-neutral; invalid input returns `null` / `undefined`, never throws.
 */

const CHARS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz#$%*+,-.:;=?@[]^_{|}~';

function b83(s: string, from: number, to: number): number {
  let v = 0;
  for (let i = from; i < to; i++) {
    const d = CHARS.indexOf(s[i]!);
    if (d < 0) return NaN;
    v = v * 83 + d;
  }
  return v;
}

function srgbToLinear(v: number): number {
  const f = v / 255;
  return f <= 0.04045 ? f / 12.92 : Math.pow((f + 0.055) / 1.055, 2.4);
}

function linearToSrgb(v: number): number {
  const c = Math.max(0, Math.min(1, v));
  return Math.round(c <= 0.0031308 ? c * 12.92 * 255 : (1.055 * Math.pow(c, 1 / 2.4) - 0.055) * 255);
}

const signPow = (v: number, e: number): number => Math.sign(v) * Math.pow(Math.abs(v), e);

/** Component counts of a well-formed BlurHash, or null. */
export function blurhashComponents(hash: unknown): { x: number; y: number } | null {
  if (typeof hash !== 'string' || hash.length < 6 || hash.length > 200) return null;
  const size = b83(hash, 0, 1);
  if (!Number.isFinite(size)) return null;
  const x = (size % 9) + 1;
  const y = Math.floor(size / 9) + 1;
  if (hash.length !== 4 + 2 * x * y) return null;
  for (const c of hash) if (!CHARS.includes(c)) return null;
  return { x, y };
}

/** The average colour (`#RRGGBBFF`) encoded in a BlurHash, or undefined. */
export function blurhashAverage(hash: unknown): string | undefined {
  if (!blurhashComponents(hash)) return undefined;
  const v = b83(hash as string, 2, 6);
  const hex = (n: number): string => n.toString(16).padStart(2, '0').toUpperCase();
  return `#${hex(v >> 16)}${hex((v >> 8) & 255)}${hex(v & 255)}FF`;
}

/** Decode a BlurHash into `width × height` RGBA pixels (row-major), or null when the hash is invalid. */
export function decodeBlurhash(hash: unknown, width: number, height: number, punch = 1): Uint8ClampedArray | null {
  const n = blurhashComponents(hash);
  if (!n || width < 1 || height < 1 || width > 64 || height > 64) return null;
  const h = hash as string;
  const maxAc = (b83(h, 1, 2) + 1) / 166;
  const colors: [number, number, number][] = [];
  const dc = b83(h, 2, 6);
  colors.push([srgbToLinear(dc >> 16), srgbToLinear((dc >> 8) & 255), srgbToLinear(dc & 255)]);
  for (let i = 1; i < n.x * n.y; i++) {
    const v = b83(h, 4 + i * 2, 6 + i * 2);
    const q = (c: number): number => signPow((c - 9) / 9, 2) * maxAc * punch;
    colors.push([q(Math.floor(v / 361)), q(Math.floor(v / 19) % 19), q(v % 19)]);
  }
  const out = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let r = 0;
      let g = 0;
      let b = 0;
      for (let j = 0; j < n.y; j++) {
        for (let i = 0; i < n.x; i++) {
          const basis = Math.cos((Math.PI * x * i) / width) * Math.cos((Math.PI * y * j) / height);
          const c = colors[i + j * n.x]!;
          r += c[0] * basis;
          g += c[1] * basis;
          b += c[2] * basis;
        }
      }
      const o = 4 * (x + y * width);
      out[o] = linearToSrgb(r);
      out[o + 1] = linearToSrgb(g);
      out[o + 2] = linearToSrgb(b);
      out[o + 3] = 255;
    }
  }
  return out;
}
