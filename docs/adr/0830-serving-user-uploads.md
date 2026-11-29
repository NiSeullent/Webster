# ADR-0830: Serving user uploads

- Status: Accepted
- Date: 2026-11-29
- Owner: A10 (S2)
- Related: ADR-0827, data-model.md §5.6, OpenAPI `uploadMedia` / `getAssetContent`

## Context

Uploads are already type-sniffed from their bytes (declared names/types ignored) against a closed list (JPEG, PNG, GIF,
WebP, AVIF, WebM, MP4, Ogg, MP3, M4A, WOFF2 — never SVG/HTML/script), images are decoded and re-encoded (metadata and
polyglot tails dropped), and object storage is a separate origin behind signed URLs that force
`response-content-type` to the sniffed type. Video, audio and fonts are stored as uploaded, though: a WebM signature
followed by an HTML document is accepted, and its signed URL was served without `Content-Disposition` (proved by
`media.TestUploadsNeverServedAsActiveContent`) and, in production, without `nosniff`.

## Decision

- Every signed URL of a non-image asset carries `response-content-disposition: attachment; filename="<asset id>"`
  (`media.signOpts`, used by both signing sites). `<video>`, `<audio>` and `@font-face` ignore the disposition; opening
  the URL as a page downloads it. Images stay inline (re-encoded, never active).
- The media vhost sends `X-Content-Type-Options: nosniff`, `Content-Security-Policy: default-src 'none'; sandbox` and
  `Referrer-Policy: no-referrer` (Caddyfile).
- SVG stays refused for uploads; the only SVG the server emits (share QR codes) is generated server-side with
  `Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'`.

## Consequences

No change for players and the service UI (media elements and images). The Caddyfile change was reviewed but not executed
in this container (no Caddy binary).
