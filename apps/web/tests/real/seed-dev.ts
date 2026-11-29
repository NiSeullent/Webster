/**
 * Dev helper: publishes the three E2E sites for one new user against the running API and prints their ids.
 *   npx tsx tests/real/seed-dev.ts
 */
import { publish, register } from './api';
import { SITES } from './sites';

const owner = await register('seed');
const out: Record<string, unknown> = { owner: { id: owner.id, handle: owner.handle, token: owner.token } };
for (const s of SITES) {
  out[s.slug] = await publish(owner, s.files, { slug: s.slug });
}
console.log(JSON.stringify(out, null, 2));
