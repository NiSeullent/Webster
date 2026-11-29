// @vitest-environment node
/**
 * Defence in depth of the site renderer (A10 S2): values of a (validated) WIR document never escape into markup or
 * CSS structure, even when the document was not produced by the server's compiler (Studio preview, a hand-made
 * bundle). The WIR validator only bounds a font family to 200 characters.
 */
import { describe, expect, it } from 'vitest';
import { renderToString } from 'react-dom/server';
import type { WirDocument } from '@webster/wir';
import { WebsterPage } from '../src/index.js';
import { fixture, runtimeFor } from './helpers.js';

const FONT_ASSET = 'ast_01J9Z8Q4N6V7W8X9Y0Z1A2B3C9';

function withFontFamily(family: string): WirDocument {
  const doc = structuredClone(fixture('profile-basic')) as WirDocument & { assets: unknown[]; design: { fonts: unknown[] } };
  doc.assets.push({ id: FONT_ASSET, path: 'fonts/brand.woff2', kind: 'font', mime: 'font/woff2' });
  doc.design.fonts.push({ family, source: 'asset', ref: FONT_ASSET, weights: [400], italic: false });
  return doc;
}

function styleText(html: string): string {
  return [...html.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map((m) => m[1]).join('\n');
}

describe('renderer security', () => {
  it('@font-face family names cannot inject CSS rules or markup', () => {
    const evil = [
      'x\n}.wv-root{background:url(https://evil.example/leak)}@font-face{font-family:y',
      'x;}body{display:none}',
      'x</style><img src=x onerror=alert(1)>',
      'x\\"}body{color:red}',
    ];
    for (const family of evil) {
      const { rt } = runtimeFor(withFontFamily(family));
      const pid = rt.pageIds[0]!;
      const html = renderToString(<WebsterPage instance={rt} pageKey={pid} />);
      const css = styleText(html);
      const faces = css.match(/@font-face\{[^}]*\}/g) ?? [];
      expect(faces.length, family).toBeGreaterThan(0);
      // every @font-face rule is self-contained: its family string has no rule/declaration delimiters or newlines
      for (const f of faces) {
        const fam = /font-family:"([^"]*)"/.exec(f)?.[1] ?? '';
        expect(fam, family).not.toMatch(/[\n\r{};<>\\]/);
      }
      // exactly one @font-face rule (one weight) and no rule injected after it
      expect(css.split('@font-face{').length - 1, family).toBe(1);
      expect(css, family).not.toMatch(/\}\s*(body|\.wv-root)\s*\{(background|display|color)/);
      // outside of (well-formed, single-line) CSS strings nothing of the family survives
      expect(css.replace(/"[^"\n\\]*"/g, '""'), family).not.toContain('evil.example');
      expect(html, family).not.toContain('<img src=x');
      // no event-handler attribute in any tag (style element text is not markup)
      expect(html.replace(/<style[^>]*>[\s\S]*?<\/style>/g, ''), family).not.toMatch(/<[^>]*\son[a-z]+=/i);
    }
  });

  it('renders no <script>, inline handler or dangerous URL for any fixture', () => {
    for (const name of ['business-shop', 'portfolio-components', 'profile-basic', 'story-three-pages']) {
      const { rt } = runtimeFor(fixture(name));
      for (const pid of rt.pageIds) {
        const html = renderToString(<WebsterPage instance={rt} pageKey={pid} />);
        expect(html, `${name}/${pid}`).not.toMatch(/<script|<iframe|<object|<embed|<base\b/i);
        expect(html, `${name}/${pid}`).not.toMatch(/\son[a-z]+=/i);
        expect(html, `${name}/${pid}`).not.toMatch(/(href|src)="\s*(javascript|data|vbscript):/i);
      }
    }
  });
});
