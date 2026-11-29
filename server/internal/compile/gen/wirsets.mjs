// Generates server/internal/compile/wirsets.json — the closed sets of WIR 1.0 that the Go bundle verifier
// (wirverify.go, ADR-0833) enforces — from @webster/wir and @webster/components (build them first:
// pnpm turbo run build --filter=@webster/cli). Run from anywhere:  node server/internal/compile/gen/wirsets.mjs
// `--check` exits 1 when the committed file differs (used by TestWirSetsInSync).
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const pkgs = join(here, '../../../../packages');
const wir = await import(join(pkgs, 'wir/dist/index.js'));
const { COMPONENTS } = await import(join(pkgs, 'components/dist/index.js'));

const sets = {
  generatedFrom: '@webster/wir + @webster/components (server/internal/compile/gen/wirsets.mjs)',
  wirVersion: wir.WIR_VERSION,
  platformActions: [...wir.PLATFORM_ACTIONS],
  builtins: Object.fromEntries(Object.entries(wir.BUILTINS).map(([k, b]) => [k, [b.minArgs, b.maxArgs]])),
  tokenCategories: [...wir.TOKEN_CATEGORIES],
  lengthUnits: [...wir.WIR_LENGTH_UNITS],
  binaryOps: [...wir.WIR_BINARY_OPS],
  siteKinds: [...wir.SITE_KINDS],
  visibilities: [...wir.VISIBILITIES],
  transitions: [...wir.PAGE_TRANSITIONS],
  limits: { ...wir.WIR_LIMITS },
  components: Object.fromEntries(
    COMPONENTS.map((c) => [
      c.name,
      {
        props: Object.fromEntries(c.props.map((p) => [p.name, p.type])),
        events: c.events.map((e) => e.name),
        slots: (c.slots ?? []).map((s) => s.name),
      },
    ]),
  ),
};
const text = JSON.stringify(sets, null, 1) + '\n';
const file = join(here, '..', 'wirsets.json');
if (process.argv.includes('--check')) {
  let old = '';
  try {
    old = readFileSync(file, 'utf8');
  } catch {}
  if (old !== text) {
    console.error('server/internal/compile/wirsets.json is stale: run node server/internal/compile/gen/wirsets.mjs');
    process.exit(1);
  }
  console.log('wirsets.json is up to date');
} else {
  writeFileSync(file, text);
  console.log(`wirsets.json: ${Object.keys(sets.components).length} components, ${sets.platformActions.length} platform actions, ${Object.keys(sets.builtins).length} builtins`);
}
