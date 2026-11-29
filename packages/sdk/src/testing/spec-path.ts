import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

/** docs/api/openapi.yaml of the repository (works from src/testing and dist/testing). */
export function defaultSpecPath(): string {
  if (process.env.WEBSTER_OPENAPI && existsSync(process.env.WEBSTER_OPENAPI)) return process.env.WEBSTER_OPENAPI;
  const here = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(here, '../../../../docs/api/openapi.yaml');
}
