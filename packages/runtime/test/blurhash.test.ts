import { describe, expect, it } from 'vitest';
import { blurhashAverage, blurhashComponents, decodeBlurhash } from '../src/index.js';

describe('BlurHash decoding', () => {
  it('decodes the reference hash', () => {
    const h = 'LEHV6nWB2yk8pyo0adR*.7kCMdnj'; // blurha.sh reference image
    expect(blurhashComponents(h)).toEqual({ x: 4, y: 3 });
    const px = decodeBlurhash(h, 8, 6)!;
    expect(px).toHaveLength(8 * 6 * 4);
    expect(px.every((v, i) => i % 4 !== 3 || v === 255)).toBe(true);
  });
  it('reads the average colour written by the Go encoder', () => {
    // server/internal/media: solid rgb(200,60,30) JPEG.
    const avg = blurhashAverage('L8M.S@=JfQ=J}Do1fQo1fQfQfQfQ')!;
    const [r, g, b] = [1, 3, 5].map((i) => Number.parseInt(avg.slice(i, i + 2), 16));
    expect(Math.abs(r! - 200) + Math.abs(g! - 60) + Math.abs(b! - 30)).toBeLessThan(6);
    expect(avg.endsWith('FF')).toBe(true);
  });
  it('rejects malformed input without throwing', () => {
    for (const bad of [undefined, 42, '', 'L8M.S', 'L8M.S@=JfQ', 'L8M.S@=JfQ=J}Do1fQo1fQfQfQf"', 'x'.repeat(500)]) {
      expect(blurhashComponents(bad)).toBeNull();
      expect(blurhashAverage(bad)).toBeUndefined();
      expect(decodeBlurhash(bad, 4, 4)).toBeNull();
    }
    expect(decodeBlurhash('LEHV6nWB2yk8pyo0adR*.7kCMdnj', 0, 4)).toBeNull();
    expect(decodeBlurhash('LEHV6nWB2yk8pyo0adR*.7kCMdnj', 1000, 4)).toBeNull();
  });
});
