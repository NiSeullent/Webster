/**
 * @webster/wir — WIR 1.0 contract package.
 * See docs/spec/wir.md (WIR + .wvb) and docs/spec/language.md (limits, diagnostics).
 */
export * from './types.js';
export * from './host.js';
export * from './limits.js';
export * from './builtins.js';
export * from './validate.js';
export * from './canonical.js';
export * from './bundle.js';
export { wirSchema, bundleEnvelopeSchema } from './schema.js';
export { sha256, sha256Hex, toHex, utf8Encode, utf8Decode } from './sha256.js';
