import type { NextConfig } from 'next';
import path from 'node:path';

/**
 * The browser talks to the Go API same-origin: `/v1/*` (and the app-association files under `/.well-known/*`) are
 * proxied to WEBSTER_API_ORIGIN, so the httpOnly `wst` cookie is first-party (ADR-0304, ADR-0703).
 *
 * Note: Next resolves rewrites when `next build` runs, so WEBSTER_API_ORIGIN must be set at build time for the
 * browser proxy. Server components read it at request time (src/lib/config.ts).
 */
const apiOrigin = (process.env.WEBSTER_API_ORIGIN ?? 'http://localhost:18000').replace(/\/+$/, '');

const config: NextConfig = {
  reactStrictMode: true,
  // Self-contained server (`.next/standalone/apps/web/server.js`) for the container image (deploy/Dockerfile.web).
  output: 'standalone',
  poweredByHeader: false,
  // The monorepo root, so file tracing and Turbopack resolve workspace packages.
  outputFileTracingRoot: path.join(import.meta.dirname, '../..'),
  turbopack: { root: path.join(import.meta.dirname, '../..') },
  async rewrites() {
    return {
      beforeFiles: [
        { source: '/v1/:path*', destination: `${apiOrigin}/v1/:path*` },
        { source: '/.well-known/apple-app-site-association', destination: `${apiOrigin}/.well-known/apple-app-site-association` },
        { source: '/.well-known/assetlinks.json', destination: `${apiOrigin}/.well-known/assetlinks.json` },
        // Vanity profile URLs: /@jane → route handler that resolves the id URL through the API.
        { source: '/@:handle', destination: '/h/:handle' },
        // /@jane/portfolio → the site with slug `portfolio` of @jane (resolveSite handle + slug).
        { source: '/@:handle/:slug', destination: '/h/:handle/:slug' },
      ],
    };
  },
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
        ],
      },
      {
        // Everything except the embed route refuses to be framed.
        source: '/((?!embed/).*)',
        headers: [{ key: 'X-Frame-Options', value: 'DENY' }],
      },
    ];
  },
};

export default config;
