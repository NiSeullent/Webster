# ADR 0104 — `.wvb` bundles: canonical JSON, deterministic gzip, strict fail-closed decoding

- Status: accepted
- Spec: wir.md §9, §10

## Decision

- Payload = gzip(canonical JSON of `{format:"wvb", version:1, manifest, wir}`); canonical JSON is RFC 8785 compatible.
- gzip MTIME is zeroed and no optional header fields are written: identical inputs give identical bytes (cacheable,
  reproducible builds, comparable across server and Studio).
- `contentHash` = sha256 of canonical `wir` bytes; it is the runtime's `integrity` and MUST also be compared with the
  out-of-band value from the API.
- Decoders reject **non-canonical** payloads (this also defeats duplicate-key and reordering tricks), cap compressed
  size at 2 MiB and decompressed size at 16 MiB while streaming (gzip bombs, lying ISIZE trailers), verify the
  manifest against the WIR (pages, assets, used components) and run the full validator.
- SHA-256 is implemented in pure TypeScript and gzip via fflate so the identical code runs in browser, Node and Hermes.
- The manifest adds `components` (runtime.md §3.2 step 5), optional `buildId` and `minRuntime` to the field set fixed by
  the contract.

## Consequences

The runtime cap (runtime.md: 4 MiB compressed) is looser than the producer cap (2 MiB); producers never exceed 2 MiB.
