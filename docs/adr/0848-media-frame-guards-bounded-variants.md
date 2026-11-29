# ADR 0848 — Media: frame-level bomb guard, animation, MP4 metadata, bounded variants, erasure-safe renders

- Status: Accepted
- Date: 2026-11-29
- Area: A10 Stage C step 2 (Q2, second hardening pass). Amends ADR-0843 §2, §3 and §5.

## Context

An adversarial review of the first Q2 pass (ADR-0843) confirmed:

1. The bomb guard checked only the header from `DecodeConfig`. For a VP8X WebP, `golang.org/x/image` v0.28 returns the
   VP8X canvas size, then decodes any VP8L bitstream behind it. A 1×1 canvas in front of a 16384×16384 lossless
   bitstream (56 bytes) was fully decoded on upload (268 MP, about 1.2 GB) and stored. The fix upstream (x/image ≥
   v0.48, "catch malicious images following a small VP8X header with a huge VP8L chunk") needs Go 1.26. This repository
   builds with Go 1.24 and `GOTOOLCHAIN=local`, so we cannot take the bump. `gif.Decode` also decodes every frame,
   even when it keeps only the first.
2. Animated WebP, accepted on `main`, was rejected with 415 because x/image cannot decode ANIM. APNG lost its
   animation because png.Decode/Encode keeps only the default image.
3. MP4/M4A uploads kept `©xyz` GPS location, comments and similar metadata.
4. Variant requests had about 151 ratios × 14 widths × fit × format. Every distinct shape was rendered and stored, and
   anonymous callers could ask for them. A 3072 px PNG of a JPEG photo is about 26 MB. Renders also shared the upload
   decode slots, so they delayed uploads.
5. A render that was still running wrote its variant back after `DeleteAllOwnedBy` (privacy erasure) or after the
   asset GC had removed the prefix. Nothing ever deleted that object.

## Decision

1. **Frame inspection before decoding** (`media/frames.go`, `inspectRaster`). This runs for every upload and every
   variant source:
   - WebP is parsed chunk by chunk. In the simple format the VP8/VP8L bitstream header gives the size. With VP8X,
     a still image must have exactly one bitstream whose header size equals the canvas. An animated image (flag
     0x02) must have ANIM, then ANMF frames only. Each frame must fit inside the canvas, and its bitstream header
     must equal the frame size.
   - PNG: IHDR, `acTL` (only before IDAT counts), and every `fcTL` frame must fit the canvas.
   - GIF: every image descriptor is summed.
   - The canvas and every frame bitstream pass the 50 MP / 20 000 px guard. A header that disagrees with its
     container is malformed (415). Anything over the limits is 422 `not_supported`, as before.
   - **The sum of frame areas is capped at 250 MP**, because decoders and viewers process every frame.

   x/image stays at v0.28. If the toolchain moves to Go ≥ 1.26, bump it as defence in depth. The check above does not
   depend on that bump.
2. **Animations are kept.** An animated WebP is stripped at chunk level. ANMF frames keep only their
   ALPH/VP8/VP8L sub-chunks, and the VP8X metadata flags are cleared. Its first frame is decoded on its own (rewrapped
   as a still WebP) to validate it and to compute the BlurHash.

   An APNG is stripped with a chunk whitelist:
   - Kept: IHDR, PLTE, tRNS, IDAT, acTL, fcTL, fdAT, IEND, gAMA, cHRM, sRGB, sBIT, bKGD, pHYs.
   - Dropped: text, EXIF, ICC, time, private chunks and trailing bytes.

   The APNG is not re-encoded or resized. Its BlurHash comes from the default image. Animated GIF, APNG and WebP
   are always delivered as the original, using the `.v/animated` marker of ADR-0843 §3.
3. **MP4 / M4A metadata** (`stripMP4Metadata`) is removed the same way as for AVIF:
   - Changed to zeroed `free` boxes: top-level `udta`/`meta`/`uuid`, `moov/udta`, `moov/meta`, `moov/uuid`, and
     `trak/udta|meta|uuid`. All offsets stay valid and the media data is untouched.
   - A malformed box structure is refused with 415.
   - Not covered: WebM tags, ID3 and Ogg comments (see Consequences).
4. **Bounded variants.**
   - An explicit height is snapped to a fixed list of 19 ratios. The list includes 1:1 and 0.525, the 1200×630
     Open Graph card.
   - `format=png` for a JPEG source gives a JPEG.
   - *Standard* shapes are a width alone in the source format, or a 1:1 or 0.525 crop. They stay at
     `<key>.v/…`; there are at most about 15 per asset.
   - Every other shape is *extra*. Extras go under `<key>.v/x/`, at most 16 per asset (`CountPrefix`). After that
     the original is delivered.
5. **Render budget and capacity.**
   - Each cache-miss render spends one unit of the new `media_render` rate-limit class: authenticated callers 240/min
     per user, anonymous callers 60/min per IP. Past the budget the original is delivered, not a 429, so images never
     break.
   - Uploads and renders have separate decode slots (2 + 2).
6. **Erasure-safe renders.** After a variant or marker is stored, the render checks that the original still exists.
   If it does not, the render deletes the variant and answers 404.
   - `DeleteAllOwnedBy` deletes the owner prefix twice.
   - The GC already deletes the original before it lists `.v/`.
   - With both, any Put either falls inside a listing that is later deleted, or its check sees the original gone.

## Consequences

- New internal API: `(*storage.S3).CountPrefix`, rate-limit class `media_render`. There is no contract change.
- Variants of still GIFs are now keyed `.png` instead of `.auto`. Old cached ones are orphans until erasure or GC
  removes the prefix.
- WebP files whose trailing chunk overruns the RIFF size are now 415. They used to be truncated silently.
- An attacker can fill an asset's 16 extra slots. Later extra shapes then get the original (still correct, just
  larger). Standard shapes are not affected.
- Known gaps: WebM (Matroska tags), MP3 (ID3) and Ogg (Vorbis comments) are stored as uploaded. No variant
  backfill.
