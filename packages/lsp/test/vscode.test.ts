import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const dir = join(dirname(fileURLToPath(import.meta.url)), '..', 'vscode');

describe('VS Code extension folder', () => {
  it('declares the language, grammar and client', () => {
    const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
    expect(pkg.contributes.languages[0].extensions).toEqual(['.wview', '.wcomp', '.wdesign', '.wtemplate']);
    expect(pkg.contributes.grammars[0].scopeName).toBe('source.webster-view');
    expect(pkg.dependencies['vscode-languageclient']).toBeDefined();
    expect(readFileSync(join(dir, 'extension.js'), 'utf8')).toContain("args = cfg.get('server.args', ['lsp'])");
    JSON.parse(readFileSync(join(dir, 'language-configuration.json'), 'utf8'));
  });

  it('has a grammar whose patterns compile and tokenise the basics', () => {
    const g = JSON.parse(readFileSync(join(dir, 'syntaxes', 'webster-view.tmLanguage.json'), 'utf8'));
    const regexes: RegExp[] = [];
    const visit = (v: unknown): void => {
      if (Array.isArray(v)) v.forEach(visit);
      else if (v && typeof v === 'object') {
        for (const [k, x] of Object.entries(v)) {
          if ((k === 'match' || k === 'begin' || k === 'end') && typeof x === 'string') regexes.push(new RegExp(x));
          else visit(x);
        }
      }
    };
    visit(g);
    expect(regexes.length).toBeGreaterThan(15);
    const r = g.repository;
    expect(new RegExp(r.tokens.patterns[1].match).test('$color.primary')).toBe(true);
    expect(new RegExp(r.numbers.match).exec('16px')?.[0]).toBe('16px');
    expect(new RegExp(r.colors.match).test('#FF5A36')).toBe(true);
    expect(new RegExp(r.header.match).test('webster 1.0')).toBe(true);
  });
});
