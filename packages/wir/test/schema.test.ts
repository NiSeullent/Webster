import Ajv2020 from 'ajv/dist/2020.js';
import { describe, expect, it } from 'vitest';
import { wirSchema, bundleEnvelopeSchema } from '../src/schema.js';
import { validateWir } from '../src/validate.js';
import { buildManifest } from '../src/bundle.js';
import { loadDir } from './helpers.js';
import type { WirDocument } from '../src/types.js';

const ajv = new Ajv2020({ allErrors: true, strict: false });
const validateSchema = ajv.compile(wirSchema as object);
const validateEnvelope = ajv.compile(bundleEnvelopeSchema as object);

describe('JSON Schema', () => {
  for (const f of loadDir('valid')) {
    it(`accepts valid fixture ${f.name} (agrees with validateWir)`, () => {
      expect(validateWir(f.doc).ok).toBe(true);
      const ok = validateSchema(f.doc);
      expect(validateSchema.errors ?? []).toEqual([]);
      expect(ok).toBe(true);
    });
    it(`accepts an envelope for ${f.name}`, () => {
      const env = { format: 'wvb', version: 1, manifest: buildManifest(f.doc as WirDocument, { compiler: { name: 'wv', version: '1.0.0' }, sourceHash: '0'.repeat(64) }), wir: f.doc };
      expect(validateEnvelope(env)).toBe(true);
    });
  }
  it('rejects the structurally invalid fixture', () => {
    const f = loadDir('invalid').find((x) => x.name === 'structure')!;
    expect(validateSchema(f.doc)).toBe(false);
  });
});
