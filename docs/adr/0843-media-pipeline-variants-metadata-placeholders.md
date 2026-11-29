# ADR 0843 — Media pipeline: variants, metadata stripping, bomb guard, BlurHash

- Status: Accepted (amended by ADR-0848: frame-level guard, animated WebP/APNG kept, bounded variant shapes, `format=png` of a JPEG gives JPEG, separate decode slots)
- Date: 2026-11-29
- Area: A10 Stage C step 2 (Q2), backlog item 22. Amends the media notes of docs/status/A04.md ("resizing is
  delegated to an image proxy").

## Context

`getAssetContent` validated `w`, `h`, `fit`, `format`, `dpr` and then ignored them (every client received the
original). `assets.placeholder` / `AssetRef.placeholder` / WIR `asset.placeholder` (BlurHash, design.md D-13.1) were
reserved but never written. GIF and AVIF uploads were stored with their metadata; WebP kept ICC profiles and bytes
after the RIFF payload; JPEG re-encoding dropped the EXIF orientation, so portrait phone photos were stored sideways.
The pixel guard was 100 MP (a decoded 100 MP image is 300–400 MB) and decodes were unbounded in parallel.

## Decision

1. **Pure Go only** (standard codecs, `golang.org/x/image` for WebP decoding and Catmull-Rom resampling, no cgo,
   no external service). Implementation: `server/internal/media/{imaging,variants,metadata,blurhash}.go`.
2. **Variants.** The query is normalised to a bounded set: pixel width `ceil(w·dpr)` rounded **up** to the D-13.5
   buckets plus 1200 (Open Graph) and 3072/4096; an explicit height is kept as an aspect ratio quantised to 1/40 and
   clamped to [0.25, 4]; nothing is upscaled; `fit=cover` with both dimensions is a centred crop, `contain` /
   `scale-down` fit inside. A variant equal to the original delivers the original. Variants are rendered once
   (singleflight per key, at most two concurrent decodes) and stored at `<storage_key>.v/<w>x<h>-<fit|crop>.<format>`
   next to the original — so the owner-prefix erasure (`DeleteAllOwnedBy`) and the asset GC (which now also deletes the
   `.v/` prefix) remove them. They are delivered exactly like originals, after `CanViewAsset`.
3. **Formats.** Go cannot encode WebP or AVIF. `format=jpeg|png` is honoured; `auto|webp|avif` keep the source
   family (JPEG→JPEG, PNG→PNG, still GIF→PNG, WebP→JPEG when opaque else PNG). The delivered object always has the
   correct `Content-Type`. AVIF and animated GIFs are always delivered as the original (a marker object
   `<key>.v/animated` remembers animated GIFs).
4. **Cache headers.** Redirects: public `public, max-age=3600`; others `private, no-store` (unchanged). Object
   responses now carry `response-cache-control` in the signed URL: public `public, max-age=604800, immutable` (asset
   bytes never change for an id), non-public `private, max-age=600` (never in shared caches, never longer than the
   signed URL lives).
5. **Upload processing** (`processImage`): header-only `DecodeConfig` first; refuse more than 20 000 px per side or
   **50 MP** (422 `not_supported`) before any pixel is decoded; JPEG: apply the EXIF orientation, then re-encode
   (drops EXIF incl. GPS, XMP, IPTC, ICC, comments, trailing data); PNG: re-encode; JPEG/PNG originals are capped at
   4096 px on the long side (the largest variant). Container-level stripping without re-encoding: WebP keeps only
   `VP8 `/`VP8L`/`VP8X`/`ALPH`/`ANIM`/`ANMF` chunks within the RIFF size (EXIF, XMP, ICCP, unknown chunks and appended
   bytes dropped, VP8X flags cleared); GIF drops comment extensions, application extensions other than
   `NETSCAPE2.0`/`ANIMEXTS1.0` (XMP, ICC, …) and bytes after the trailer; AVIF zeroes the payload of `Exif` and `mime`
   (XMP) items in place (iloc construction methods 0/1) and turns top-level `uuid`/`udta` boxes into zeroed `free`
   boxes — offsets stay valid, the image is unchanged; an AVIF whose metadata cannot be located safely (unknown iloc
   version, item-offset construction, extent length 0) is rejected (415). Every raster type except AVIF is fully
   decoded once, so a file whose signature matches but whose body does not decode is 415.
6. **Placeholder.** A BlurHash (4×3 components, 3×4 for portrait; 28 characters ≤ the 100 of the contract) is computed
   at upload for every decodable image and stored in `assets.placeholder`; it flows unchanged into `AssetRef`,
   `getAsset`, compile asset bindings and WIR assets. Renderers: `@webster/runtime` decodes BlurHash
   (`decodeBlurhash`, `blurhashAverage`); renderer-web shows the average colour plus a 16-px BMP data URL (works in
   SSR, no canvas) until the image loads (D-13.6); renderer-native uses the average colour. `dominant` is still not
   computed (no column; the BlurHash average serves the same purpose).
7. **Renderer srcset.** `srcset` candidates are requested with `dpr: 1`: the browser already multiplies the slot
   width by the device pixel ratio when choosing a `w` candidate, so multiplying again fetched 2–3× the pixels.

## Consequences

- No contract change: the OpenAPI parameters and `placeholder` fields already existed. New internal API:
  `storage.SignOpts.CacheControl`, `(*storage.S3).Exists`, `media.Writer.Import` (ADR-0846).
- Assets uploaded before this change have no placeholder and keep their original orientation/metadata until
  re-uploaded (no backfill job).
- CSP note for the web app: the placeholder is a `data:image/bmp` URL in an inline style; `img-src` must allow
  `data:` (it is a same-document data URL, no network access).
