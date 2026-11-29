import { buildWorld, saveWorld } from './world';

/** Builds the test world once per run (see world.ts). `A11Y_REUSE_WORLD=1` keeps an existing .world.json. */
export default async function globalSetup(): Promise<void> {
  if (process.env.A11Y_REUSE_WORLD) {
    try {
      const { world } = await import('./world');
      world();
      return;
    } catch {
      /* build it */
    }
  }
  saveWorld(await buildWorld());
}
