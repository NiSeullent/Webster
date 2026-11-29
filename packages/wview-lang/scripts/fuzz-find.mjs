// Debug helper (not part of the build): mutation fuzzing of parse/format/analyze/compile.
// Usage: node scripts/fuzz-find.mjs <base-file> [iterations] [seed]
// Prints the iteration index before each run; writes the current input to $FUZZ_OUT (if set).
import { readFileSync, writeFileSync } from 'node:fs';
import { analyzeProject, compileProject, format, parse } from '../dist/index.js';
const base = readFileSync(process.argv[2], 'utf8');
const iterations = Number(process.argv[3] ?? 300);
let seed = Number(process.argv[4] ?? 7);
const rnd = (n) => {
  seed = (seed * 1103515245 + 12345) & 0x7fffffff;
  return seed % n;
};
const ALPHABET = '{}()[]",:=$#\n.?!<>+-*|@\\/0123456789abcXYZ';
for (let i = 0; i < iterations; i++) {
  const chars = [...base];
  const edits = 1 + rnd(20);
  for (let k = 0; k < edits; k++) {
    const at = rnd(chars.length);
    const op = rnd(4);
    if (op === 0) chars.splice(at, 1 + rnd(5));
    else if (op === 1) chars.splice(at, 0, ALPHABET[rnd(ALPHABET.length)]);
    else if (op === 2) chars[at] = chars[rnd(chars.length)];
    else chars.splice(at, 0, ...chars.slice(rnd(chars.length), rnd(chars.length)));
  }
  const src = chars.join('');
  if (process.env.FUZZ_OUT) writeFileSync(process.env.FUZZ_OUT, src);
  process.stdout.write(i + ' ');
  parse('f.wview', src);
  format(src);
  const files = { 'main.wview': src, 'cards.wcomp': src, 'sunset.wdesign': src };
  analyzeProject({ files, entry: 'main.wview' });
  compileProject({ files, entry: 'main.wview' });
}
console.log('done');
