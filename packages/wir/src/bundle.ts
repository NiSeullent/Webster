/**
 * .wvb bundle codec (docs/spec/wir.md §9).
 *
 *   bytes = gzip( canonicalJSON( { format: "wvb", version: 1, manifest, wir } ) )
 *
 * Works unchanged in browsers, Node and React Native: fflate for gzip and a
 * pure-TS SHA-256; no Node built-ins, no async APIs.
 */
import { Gunzip, gzipSync } from 'fflate';
import { canonicalBytes, canonicalStringify } from './canonical.js';
import { WIR_LIMITS } from './limits.js';
import { sha256Hex, utf8Decode, utf8Encode } from './sha256.js';
import type { BundleEnvelope, BundleManifest, WirDocument } from './types.js';
import { declaredForms, validateWir, type ValidateOptions } from './validate.js';

export type BundleErrorCode =
  | 'too_large'
  | 'bad_gzip'
  | 'too_large_uncompressed'
  | 'bad_utf8'
  | 'bad_json'
  | 'not_canonical'
  | 'bad_envelope'
  | 'unsupported_version'
  | 'hash_mismatch'
  | 'manifest_mismatch'
  | 'invalid_wir';

export class BundleError extends Error {
  constructor(
    public readonly code: BundleErrorCode,
    message: string,
    public readonly details?: unknown,
  ) {
    super(`${code}: ${message}`);
    this.name = 'BundleError';
  }
}

export interface EncodeBundleOptions {
  compiler: { name: string; version: string };
  /** sha256 hex of the canonical source set (wir.md §9.4, computeSourceHash). */
  sourceHash: string;
  /** Total bytes of all source files. Default 0. */
  sourceBytes?: number;
  siteId?: string;
  /** Build id (`bld_…`) when the server produces the bundle. */
  buildId?: string;
  /** Minimum runtime version "MAJOR.MINOR.PATCH". */
  minRuntime?: string;
  /** Options passed to validateWir before encoding. */
  validate?: ValidateOptions;
  /** gzip level 0..9 (default 9). Output is deterministic for a given level. */
  level?: 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9;
}

export interface DecodeBundleOptions {
  validate?: ValidateOptions;
  /** Reject unless manifest.siteId equals this value. */
  expectSiteId?: string;
  /** Reject unless manifest.buildId equals this value. */
  expectBuildId?: string;
  /** Reject unless manifest.contentHash equals this value (e.g. from the build record). */
  expectContentHash?: string;
  maxBundleBytes?: number;
  maxUncompressedBytes?: number;
}

export interface DecodedBundle {
  manifest: BundleManifest;
  wir: WirDocument;
  /** sha256 hex of the bundle bytes as given (useful as a cache key / ETag). */
  bundleHash: string;
}

const SHA_RE = /^[0-9a-f]{64}$/;

/** Sorted, de-duplicated system component names (`el` node types) used anywhere in a WIR document. */
export function usedSystemComponents(wir: WirDocument): string[] {
  const out = new Set<string>();
  const walk = (v: unknown): void => {
    if (Array.isArray(v)) {
      for (const x of v) walk(x);
      return;
    }
    if (typeof v !== 'object' || v === null) return;
    const o = v as Record<string, unknown>;
    if (o.n === 'el' && typeof o.type === 'string') out.add(o.type);
    for (const x of Object.values(o)) walk(x);
  };
  walk(wir.pages);
  walk(wir.components);
  return [...out].sort();
}

/** Build the manifest for a WIR document (does not validate the document). */
export function buildManifest(wir: WirDocument, opts: EncodeBundleOptions): BundleManifest {
  const wirBytes = canonicalBytes(wir);
  const manifest: BundleManifest = {
    wir: wir.wir,
    compiler: { name: opts.compiler.name, version: opts.compiler.version },
    sourceHash: opts.sourceHash,
    contentHash: sha256Hex(wirBytes),
    sizes: { wir: wirBytes.length, sources: opts.sourceBytes ?? 0 },
    assets: wir.assets.map((a) => {
      const m: BundleManifest['assets'][number] = { id: a.id, path: a.path };
      if (a.sha256 !== undefined) m.sha256 = a.sha256;
      if (a.mime !== undefined) m.mime = a.mime;
      if (a.bytes !== undefined) m.bytes = a.bytes;
      return m;
    }),
    pages: wir.pages.map((p) => ({ id: p.id, title: p.title })),
    components: usedSystemComponents(wir),
    forms: declaredForms(wir),
  };
  if (opts.siteId !== undefined) manifest.siteId = opts.siteId;
  if (opts.buildId !== undefined) manifest.buildId = opts.buildId;
  if (opts.minRuntime !== undefined) manifest.minRuntime = opts.minRuntime;
  return manifest;
}

/** Validate, canonicalize, hash and gzip a WIR document into .wvb bytes. */
export function encodeBundle(wir: WirDocument, opts: EncodeBundleOptions): Uint8Array {
  if (!SHA_RE.test(opts.sourceHash)) throw new BundleError('bad_envelope', 'sourceHash must be 64 lowercase hex chars');
  const v = validateWir(wir, opts.validate);
  if (!v.ok) throw new BundleError('invalid_wir', `WIR failed validation (${v.errors.length} error(s))`, v.errors);
  const envelope: BundleEnvelope = { format: 'wvb', version: 1, manifest: buildManifest(wir, opts), wir };
  const json = canonicalBytes(envelope);
  if (json.length > WIR_LIMITS.maxUncompressedBytes) {
    throw new BundleError('too_large_uncompressed', `canonical envelope is ${json.length} bytes (> ${WIR_LIMITS.maxUncompressedBytes})`);
  }
  const gz = gzipSync(json, { level: opts.level ?? 9 });
  // Determinism: zero the gzip MTIME field (bytes 4..7). No FHCRC is written, so no header CRC to fix.
  gz[4] = 0;
  gz[5] = 0;
  gz[6] = 0;
  gz[7] = 0;
  if (gz.length > WIR_LIMITS.maxBundleBytes) {
    throw new BundleError('too_large', `bundle is ${gz.length} bytes (> ${WIR_LIMITS.maxBundleBytes})`);
  }
  return gz;
}

function gunzipLimited(bytes: Uint8Array, max: number): Uint8Array {
  if (bytes.length < 18 || bytes[0] !== 0x1f || bytes[1] !== 0x8b || bytes[2] !== 8) {
    throw new BundleError('bad_gzip', 'not a gzip (deflate) stream');
  }
  // ISIZE trailer (uncompressed size mod 2^32) is a cheap pre-check; the streaming limit below is authoritative.
  const n = bytes.length;
  const isize = (bytes[n - 4]! | (bytes[n - 3]! << 8) | (bytes[n - 2]! << 16) | (bytes[n - 1]! << 24)) >>> 0;
  if (isize > max) throw new BundleError('too_large_uncompressed', `declared uncompressed size ${isize} > ${max}`);
  const chunks: Uint8Array[] = [];
  let total = 0;
  let done = false;
  const g = new Gunzip((chunk, final) => {
    total += chunk.length;
    if (total > max) throw new BundleError('too_large_uncompressed', `uncompressed size exceeds ${max}`);
    chunks.push(chunk);
    if (final) done = true;
  });
  try {
    g.push(bytes, true);
  } catch (e) {
    if (e instanceof BundleError) throw e;
    throw new BundleError('bad_gzip', (e as Error).message ?? 'gzip decode failed');
  }
  if (!done) throw new BundleError('bad_gzip', 'truncated gzip stream');
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.length;
  }
  return out;
}

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function checkManifestShape(m: unknown): asserts m is BundleManifest {
  const fail = (msg: string): never => {
    throw new BundleError('bad_envelope', `manifest: ${msg}`);
  };
  if (!isObj(m)) fail('must be an object');
  const mm = m as Record<string, unknown>;
  const allowed = ['wir', 'siteId', 'buildId', 'minRuntime', 'compiler', 'sourceHash', 'contentHash', 'sizes', 'assets', 'pages', 'components', 'forms'];
  for (const k of ['compiler', 'sourceHash', 'contentHash', 'sizes', 'assets', 'pages', 'components', 'forms']) if (!(k in mm)) fail(`missing "${k}"`);
  for (const k of Object.keys(mm)) if (!allowed.includes(k)) fail(`unknown property "${k}"`);
  if (mm.wir !== '1.0') throw new BundleError('unsupported_version', `manifest.wir ${JSON.stringify(mm.wir)} is not supported`);
  if (mm.siteId !== undefined && (typeof mm.siteId !== 'string' || !/^sit_[0-9A-HJKMNP-TV-Z]{26}$/.test(mm.siteId))) fail('siteId must be sit_<ULID>');
  if (mm.buildId !== undefined && (typeof mm.buildId !== 'string' || !/^bld_[0-9A-HJKMNP-TV-Z]{26}$/.test(mm.buildId))) fail('buildId must be bld_<ULID>');
  if (mm.minRuntime !== undefined && (typeof mm.minRuntime !== 'string' || !/^[0-9]+\.[0-9]+\.[0-9]+$/.test(mm.minRuntime))) fail('minRuntime must be MAJOR.MINOR.PATCH');
  if (!Array.isArray(mm.components) || !mm.components.every((c) => typeof c === 'string')) fail('components must be a list of strings');
  if (!Array.isArray(mm.forms) || !mm.forms.every((f) => typeof f === 'string')) fail('forms must be a list of strings');
  const c = mm.compiler;
  if (!isObj(c) || typeof c.name !== 'string' || typeof c.version !== 'string' || Object.keys(c).length !== 2) fail('compiler must be {name, version}');
  if (typeof mm.sourceHash !== 'string' || !SHA_RE.test(mm.sourceHash)) fail('sourceHash must be sha256 hex');
  if (typeof mm.contentHash !== 'string' || !SHA_RE.test(mm.contentHash)) fail('contentHash must be sha256 hex');
  const s = mm.sizes;
  if (!isObj(s) || !Number.isSafeInteger(s.wir) || !Number.isSafeInteger(s.sources) || Object.keys(s).length !== 2) fail('sizes must be {wir, sources}');
  if (!Array.isArray(mm.assets)) fail('assets must be an array');
  for (const a of mm.assets as unknown[]) {
    if (!isObj(a) || typeof a.id !== 'string' || typeof a.path !== 'string') fail('asset entries need id and path');
    const aa = a as Record<string, unknown>;
    for (const k of Object.keys(aa)) if (!['id', 'path', 'sha256', 'mime', 'bytes'].includes(k)) fail(`asset: unknown property "${k}"`);
  }
  if (!Array.isArray(mm.pages)) fail('pages must be an array');
  for (const p of mm.pages as unknown[]) {
    if (!isObj(p) || typeof p.id !== 'string' || typeof p.title !== 'string' || Object.keys(p).length !== 2) fail('page entries must be {id, title}');
  }
}

/**
 * Decode and fully verify .wvb bytes: size limits, gzip, strict UTF-8, JSON,
 * canonical form, envelope shape, versions, contentHash, manifest/WIR agreement,
 * and WIR validation. Throws BundleError on any failure.
 */
export function decodeBundle(bytes: Uint8Array, opts: DecodeBundleOptions = {}): DecodedBundle {
  const maxBundle = opts.maxBundleBytes ?? WIR_LIMITS.maxBundleBytes;
  const maxRaw = opts.maxUncompressedBytes ?? WIR_LIMITS.maxUncompressedBytes;
  if (bytes.length > maxBundle) throw new BundleError('too_large', `bundle is ${bytes.length} bytes (> ${maxBundle})`);
  const raw = gunzipLimited(bytes, maxRaw);
  let text: string;
  try {
    text = utf8Decode(raw);
  } catch (e) {
    throw new BundleError('bad_utf8', (e as Error).message);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (e) {
    throw new BundleError('bad_json', (e as Error).message);
  }
  let canonical: string;
  try {
    canonical = canonicalStringify(parsed, { maxDepth: WIR_LIMITS.maxJsonDepth + 4 });
  } catch (e) {
    throw new BundleError('bad_json', (e as Error).message);
  }
  if (canonical !== text) throw new BundleError('not_canonical', 'bundle payload is not canonical JSON');
  if (!isObj(parsed)) throw new BundleError('bad_envelope', 'envelope must be an object');
  for (const k of Object.keys(parsed)) {
    if (!['format', 'version', 'manifest', 'wir'].includes(k)) throw new BundleError('bad_envelope', `unknown envelope property "${k}"`);
  }
  if (parsed.format !== 'wvb') throw new BundleError('bad_envelope', 'format must be "wvb"');
  if (parsed.version !== 1) throw new BundleError('unsupported_version', `bundle version ${JSON.stringify(parsed.version)} is not supported`);
  const manifest = parsed.manifest;
  checkManifestShape(manifest);
  const wir = parsed.wir;
  if (!isObj(wir)) throw new BundleError('bad_envelope', 'wir must be an object');
  if (wir.wir !== manifest.wir) throw new BundleError('manifest_mismatch', 'manifest.wir differs from wir.wir');

  const wirBytes = canonicalBytes(wir);
  const contentHash = sha256Hex(wirBytes);
  if (contentHash !== manifest.contentHash) throw new BundleError('hash_mismatch', 'contentHash does not match the canonical WIR');
  if (opts.expectContentHash !== undefined && opts.expectContentHash !== contentHash) {
    throw new BundleError('hash_mismatch', 'contentHash differs from the expected value');
  }
  if (manifest.sizes.wir !== wirBytes.length) throw new BundleError('manifest_mismatch', 'sizes.wir does not match');
  if (opts.expectSiteId !== undefined && manifest.siteId !== opts.expectSiteId) {
    throw new BundleError('manifest_mismatch', 'siteId differs from the expected value');
  }
  if (opts.expectBuildId !== undefined && manifest.buildId !== opts.expectBuildId) {
    throw new BundleError('manifest_mismatch', 'buildId differs from the expected value');
  }

  const v = validateWir(wir, opts.validate);
  if (!v.ok) throw new BundleError('invalid_wir', `WIR failed validation (${v.errors.length} error(s))`, v.errors);
  const doc = wir as unknown as WirDocument;

  const pagesOk =
    manifest.pages.length === doc.pages.length && manifest.pages.every((p, i) => p.id === doc.pages[i]!.id && p.title === doc.pages[i]!.title);
  if (!pagesOk) throw new BundleError('manifest_mismatch', 'manifest.pages does not match wir.pages');
  const assetsOk =
    manifest.assets.length === doc.assets.length &&
    manifest.assets.every((a, i) => {
      const w = doc.assets[i]!;
      return a.id === w.id && a.path === w.path && a.sha256 === w.sha256 && a.mime === w.mime && a.bytes === w.bytes;
    });
  if (!assetsOk) throw new BundleError('manifest_mismatch', 'manifest.assets does not match wir.assets');
  if (usedSystemComponents(doc).join(',') !== manifest.components.join(',')) {
    throw new BundleError('manifest_mismatch', 'manifest.components does not match the components used in wir');
  }
  if (declaredForms(doc).join(',') !== manifest.forms.join(',')) {
    throw new BundleError('manifest_mismatch', 'manifest.forms does not match the Form ids declared in wir');
  }

  return { manifest, wir: doc, bundleHash: sha256Hex(bytes) };
}

/** One project source file for computeSourceHash. */
export interface SourceFile {
  /** Project-relative path with "/" separators. */
  path: string;
  /** File contents (bytes, or text which is UTF-8 encoded). */
  content: Uint8Array | string;
}

/**
 * manifest.sourceHash (wir.md §9.4): sha256 hex of the canonical JSON of
 * [{ path, sha256 }] over all source files sorted by path (UTF-16 code units).
 */
export function computeSourceHash(files: SourceFile[]): { sourceHash: string; sourceBytes: number } {
  let sourceBytes = 0;
  const entries = files
    .map((f) => {
      const bytes = typeof f.content === 'string' ? utf8Encode(f.content) : f.content;
      sourceBytes += bytes.length;
      return { path: f.path, sha256: sha256Hex(bytes) };
    })
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  for (let i = 1; i < entries.length; i++) {
    if (entries[i]!.path === entries[i - 1]!.path) throw new BundleError('bad_envelope', `duplicate source path ${entries[i]!.path}`);
  }
  return { sourceHash: sha256Hex(canonicalBytes(entries)), sourceBytes };
}
