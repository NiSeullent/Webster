// Writes dist/wir.schema.json and dist/wvb.schema.json from the compiled schema module.
import { writeFileSync } from 'node:fs';
import { wirSchema, bundleEnvelopeSchema } from '../dist/schema.js';

const here = new URL('../dist/', import.meta.url);
writeFileSync(new URL('wir.schema.json', here), JSON.stringify(wirSchema, null, 2) + '\n');
writeFileSync(new URL('wvb.schema.json', here), JSON.stringify(bundleEnvelopeSchema, null, 2) + '\n');
console.log('wrote dist/wir.schema.json, dist/wvb.schema.json');
