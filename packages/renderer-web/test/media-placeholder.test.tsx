// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { AssetUrlOptions, AssetValue, WirDocument } from '@webster/wir';
import { WebsterCanvas, WebsterPage, blurhashDataUrl, srcSet } from '../src/index.js';
import { TestHost, fixture, runtimeFor } from './helpers.js';

// A BlurHash produced by the Go media module (server/internal/media/blurhash.go) for a solid rgb(200,60,30) JPEG.
const GO_HASH = 'L8M.S@=JfQ=J}Do1fQo1fQfQfQfQ';

class DprHost extends TestHost {
  override assetUrl(a: AssetValue, o?: AssetUrlOptions) {
    return `https://media.webster.test/${encodeURIComponent(a.ref)}?w=${o?.width ?? 0}&dpr=${o?.dpr ?? 1}`;
  }
}

function storyWithAssetMeta(): WirDocument {
  const doc = structuredClone(fixture('story-three-pages'));
  const assets = [...doc.assets];
  assets[0] = { ...assets[0]!, width: 1200, height: 800, mime: 'image/jpeg', placeholder: GO_HASH };
  return { ...doc, assets };
}

describe('Image placeholder and srcset (D-13.5, D-13.6)', () => {
  it('srcset candidates are requested at their descriptor width, not multiplied by the page dpr', () => {
    const host = new DprHost();
    const { rt } = runtimeFor(storyWithAssetMeta(), { host });
    const html = renderToStaticMarkup(
      <WebsterCanvas instance={rt} pageKey={rt.pageIds[0]!}>
        <WebsterPage instance={rt} pageKey={rt.pageIds[0]!} dpr={2} />
      </WebsterCanvas>,
    );
    const set = /srcSet="([^"]+)"/i.exec(html)?.[1] ?? '';
    const candidates = set.split(', ').map((c) => c.split(' '));
    expect(candidates.length).toBeGreaterThan(3);
    for (const [url, descriptor] of candidates) {
      const u = new URL(url!.replace(/&amp;/g, '&'));
      expect(`${u.searchParams.get('w')}w`).toBe(descriptor);
      expect(u.searchParams.get('dpr')).toBe('1');
    }
    // Candidates never exceed the intrinsic width.
    expect(candidates.every(([, d]) => Number.parseInt(d!, 10) <= 1200)).toBe(true);
  });

  it('shows the BlurHash (and its average colour) until the image loads, also in SSR', () => {
    const { rt } = runtimeFor(storyWithAssetMeta());
    const html = renderToStaticMarkup(<WebsterPage instance={rt} pageKey={rt.pageIds[0]!} />);
    expect(html).toContain('data-wv-placeholder="blurhash"');
    expect(html).toContain('data:image/bmp;base64,');
    // Average colour from the hash: rgb(200,60,30) ± JPEG rounding.
    const style = /data-wv-placeholder="blurhash" style="([^"]*)"/.exec(html)?.[1] ?? '';
    const bg = /background-color:\s*#([0-9a-f]{6})/i.exec(style)?.[1] ?? '';
    const rgb = [0, 2, 4].map((i) => Number.parseInt(bg.slice(i, i + 2), 16));
    expect(Math.abs(rgb[0]! - 200) + Math.abs(rgb[1]! - 60) + Math.abs(rgb[2]! - 30)).toBeLessThan(10);
    // Assets without a placeholder fall back to the theme colour, with no data URL.
    const plain = runtimeFor(fixture('story-three-pages')).rt;
    const html2 = renderToStaticMarkup(<WebsterPage instance={plain} pageKey={plain.pageIds[0]!} />);
    expect(html2).not.toContain('data:image/bmp');
  });

  it('blurhashDataUrl builds a valid top-down 24-bit BMP and rejects invalid hashes', () => {
    const url = blurhashDataUrl(GO_HASH, 1.5)!;
    const bin = Buffer.from(url.replace('data:image/bmp;base64,', ''), 'base64');
    expect(bin.subarray(0, 2).toString()).toBe('BM');
    expect(bin.readUInt32LE(2)).toBe(bin.length);
    expect(bin.readInt32LE(18)).toBe(16);
    expect(bin.readInt32LE(22)).toBe(-11);
    // Mean pixel (BGR) ≈ the solid colour (BlurHash keeps a little discrete-cosine ripple even for flat images).
    const row = Math.ceil((16 * 3) / 4) * 4;
    const sum = [0, 0, 0];
    for (let y = 0; y < 11; y++) for (let x = 0; x < 16; x++) for (let c = 0; c < 3; c++) sum[c]! += bin[54 + y * row + x * 3 + c]!;
    const mean = sum.map((v) => v / (16 * 11));
    expect(Math.abs(mean[2]! - 200)).toBeLessThan(15);
    expect(Math.abs(mean[1]! - 60)).toBeLessThan(15);
    expect(Math.abs(mean[0]! - 30)).toBeLessThan(15);
    expect(blurhashDataUrl('not a hash')).toBeNull();
    expect(blurhashDataUrl('L8M.S@')).toBeNull();
  });

  it('srcSet uses dpr 1 for every candidate', () => {
    const seen: AssetUrlOptions[] = [];
    const { srcSet: set } = srcSet({ assetUrl: (_a, o) => (seen.push(o!), `u${o!.width}`) }, { $t: 'asset', ref: 'ast_x', kind: 'image', width: 500 } as AssetValue, 'cover');
    expect(set).toBe('u160 160w, u240 240w, u320 320w, u480 480w');
    expect(seen.every((o) => o.dpr === 1)).toBe(true);
  });
});
