/**
 * Profile relationship rules (pure; tests/action-menus.test.mjs). The server (A05 social module) enforces them; these
 * only decide which entries the profile's "More" menu shows.
 */
export type ProfileMenuItem = 'unfriend' | 'mute' | 'unmute' | 'block' | 'report';

/**
 * Profile "More": Unfriend (friends only), Mute / Unmute, Block, Report. Up to four actions plus Cancel, so it is shown
 * through `showActions` (an in-app sheet on Android, whose native alert keeps only three buttons).
 */
export function profileMenu(rel: { friend: boolean; muting: unknown }): ProfileMenuItem[] {
  return [...(rel.friend ? (['unfriend'] as const) : []), rel.muting ? 'unmute' : 'mute', 'block', 'report'];
}
