import { describe, expect, it } from 'vitest';
import { parse } from '@webster/wview-lang';
import { SIMPLE_GROUPS, SIMPLE_TEMPLATES, Studio, buildFromTemplate, compilePreview, setSimpleField, simpleFields, templateFields } from '../src/index.js';

describe('Simple templates', () => {
  for (const t of SIMPLE_TEMPLATES) {
    it(`${t.id} compiles cleanly and exposes fields in every group`, () => {
      const r = compilePreview({ 'main.wview': t.source });
      expect(r.diagnostics.filter((d) => d.severity !== 'info')).toEqual([]);
      expect(r.ok).toBe(true);
      expect(r.wir!.site.kind).toBe(t.kind);
      const fields = templateFields(t.id);
      for (const g of SIMPLE_GROUPS) expect(fields.some((f) => f.group === g.id), `${t.id} has a ${g.id} field`).toBe(true);
      expect(fields.every((f) => !f.locked)).toBe(true);
    });
  }

  it('buildFromTemplate writes the values and keeps the field annotations', () => {
    const src = buildFromTemplate('profile', {
      'intro.title': '민아의 프로필',
      'intro.name': 'Kim Mina',
      'intro.bio': 'Line one\nline {two}',
      'composition.heading': 'About "me"',
      'component.cta': 'Go up',
    });
    const r = compilePreview({ 'main.wview': src });
    expect(r.ok).toBe(true);
    expect(r.wir!.site.title).toBe('민아의 프로필');
    const fields = Object.fromEntries(simpleFields(parse('main.wview', src).ast).map((f) => [f.key, f.value]));
    expect(fields['intro.name']).toBe('Kim Mina');
    expect(fields['intro.bio']).toBe('Line one\nline {two}');
    expect(fields['composition.heading']).toBe('About "me"');
    expect(fields['component.cta']).toBe('Go up');
    expect(src).toContain('// @field intro.bio "Introduction" multiline');
    expect(JSON.stringify(r.wir)).toContain('Line one\\nline {two}');
  });

  it('fields survive Visual and Code edits; a field computed in code is locked', () => {
    const studio = new Studio();
    studio.load([{ path: 'main.wview', content: buildFromTemplate('page', {}), revision: 1 }]);
    expect(setSimpleField(studio, 'main.wview', 'intro.headline', 'Hi there').ok).toBe(true);
    // Code Mode: wrap the headline into an interpolation
    const src = studio.file('main.wview')!.source.replace('Heading(level: 1) { "Hi there" }', 'Heading(level: 1) { "Hi {len(\\"ab\\")}" }');
    studio.setSource('main.wview', src);
    const f = simpleFields(studio.file('main.wview')!.ast).find((x) => x.key === 'intro.headline')!;
    expect(f.locked).toBe(true);
    expect(setSimpleField(studio, 'main.wview', 'intro.headline', 'x').ok).toBe(false);
    expect(setSimpleField(studio, 'main.wview', 'composition.body', 'Body text').ok).toBe(true);
    expect(studio.file('main.wview')!.source).toContain('Text { "Body text" }');
    expect(studio.history().undo.at(-1)!.origin).toBe('simple');
  });
});
