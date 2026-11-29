import { createHash, randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { sha256Hex, utf8Decode, utf8Encode } from '../src/sha256.js';

describe('sha256', () => {
  it('matches FIPS 180-4 test vectors', () => {
    expect(sha256Hex('')).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
    expect(sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    expect(sha256Hex('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq')).toBe(
      '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1',
    );
  });
  it('matches node:crypto for random inputs of many lengths (block boundaries)', () => {
    for (const n of [1, 55, 56, 57, 63, 64, 65, 119, 120, 127, 128, 1000, 4096, 100_003]) {
      const b = new Uint8Array(randomBytes(n));
      expect(sha256Hex(b)).toBe(createHash('sha256').update(b).digest('hex'));
    }
  });
});

describe('utf8', () => {
  it('round-trips BMP, astral and Korean text', () => {
    const s = 'Hi 안녕 👋🏽 — \u0000 \u{10FFFF}';
    const b = utf8Encode(s);
    expect(Buffer.from(b).equals(Buffer.from(s, 'utf8'))).toBe(true);
    expect(utf8Decode(b)).toBe(s);
  });
  it('encodes lone surrogates as U+FFFD', () => {
    expect(Array.from(utf8Encode('\ud800'))).toEqual([0xef, 0xbf, 0xbd]);
  });
  it('rejects malformed UTF-8', () => {
    expect(() => utf8Decode(new Uint8Array([0xc0, 0x80]))).toThrow();
    expect(() => utf8Decode(new Uint8Array([0xe0, 0x80, 0x80]))).toThrow();
    expect(() => utf8Decode(new Uint8Array([0xed, 0xa0, 0x80]))).toThrow();
    expect(() => utf8Decode(new Uint8Array([0xe4, 0xbd]))).toThrow();
    expect(() => utf8Decode(new Uint8Array([0xff]))).toThrow();
  });
});
