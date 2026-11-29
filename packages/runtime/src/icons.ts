/**
 * The built-in Webster icon set (components.md Icon: Lucide-compatible kebab-case names).
 *
 * Every icon is drawn in a 24×24 viewBox as stroke paths (`stroke-width: 2`, round caps and joins, no fill) unless
 * listed in `filled`. Both renderers draw exactly these paths (web `<svg>`, native `react-native-svg`), so the set
 * cannot drift between platforms. Unknown names render the `placeholder` glyph and report WR4003.
 */

/** Circle as path data. */
const c = (cx: number, cy: number, r: number): string => `M${cx - r} ${cy}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0`;
/** Rounded rectangle as path data. */
const rr = (x: number, y: number, w: number, h: number, r: number): string =>
  `M${x + r} ${y}h${w - 2 * r}a${r} ${r} 0 0 1 ${r} ${r}v${h - 2 * r}a${r} ${r} 0 0 1 ${-r} ${r}h${-(w - 2 * r)}a${r} ${r} 0 0 1 ${-r} ${-r}v${-(h - 2 * r)}a${r} ${r} 0 0 1 ${r} ${-r}z`;

export interface IconDef {
  readonly paths: readonly string[];
  /** Filled glyph (fill: currentColor, no stroke). */
  readonly filled?: boolean;
}

export const ICONS: Readonly<Record<string, IconDef>> = {
  heart: { paths: ['M19 14c1.5-1.5 3-3.2 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.8 0-3 .5-4.5 2-1.5-1.5-2.7-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4 3 5.5l7 7z'] },
  star: { paths: ['M12 2l3.1 6.3 6.9 1-5 4.9 1.2 6.8L12 17.8 5.8 21l1.2-6.8-5-4.9 6.9-1z'] },
  share: { paths: ['M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8', 'M16 6l-4-4-4 4', 'M12 2v13'] },
  'share-2': { paths: [c(18, 5, 3), c(6, 12, 3), c(18, 19, 3), 'M8.6 13.5l6.8 4', 'M15.4 6.5l-6.8 4'] },
  link: { paths: ['M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7', 'M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7'] },
  'external-link': { paths: ['M15 3h6v6', 'M10 14L21 3', 'M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6'] },
  'map-pin': { paths: ['M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0z', c(12, 10, 3)] },
  map: { paths: ['M3 6l6-3 6 3 6-3v15l-6 3-6-3-6 3z', 'M9 3v15', 'M15 6v15'] },
  mail: { paths: [rr(2, 4, 20, 16, 2), 'M22 7l-10 6L2 7'] },
  phone: { paths: ['M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1 1 .4 1.9.7 2.8a2 2 0 0 1-.5 2.1L8 9.9a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.4c.9.3 1.8.6 2.8.7a2 2 0 0 1 1.7 2z'] },
  globe: { paths: [c(12, 12, 10), 'M2 12h20', 'M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z'] },
  web: { paths: [c(12, 12, 10), 'M2 12h20', 'M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z'] },
  instagram: { paths: [rr(2, 2, 20, 20, 5), c(12, 12, 4), 'M17.5 6.5h.01'] },
  youtube: { paths: ['M2.5 17a24 24 0 0 1 0-10 2 2 0 0 1 1.4-1.4 49.6 49.6 0 0 1 16.2 0A2 2 0 0 1 21.5 7a24 24 0 0 1 0 10 2 2 0 0 1-1.4 1.4 49.6 49.6 0 0 1-16.2 0A2 2 0 0 1 2.5 17', 'M10 15l5-3-5-3z'] },
  github: { paths: ['M15 22v-4a4.8 4.8 0 0 0-1-3.5c3 0 6-2 6-5.5.1-1.3-.3-2.5-1-3.5.3-1.2.3-2.4 0-3.5 0 0-1 0-3 1.5-2.6-.5-5.4-.5-8 0C6 2 5 2 5 2c-.3 1.1-.3 2.3 0 3.5A5.4 5.4 0 0 0 4 9c0 3.5 3 5.5 6 5.5-.4.5-.7 1.1-.8 1.7-.2.6-.2 1.2-.2 1.8v4', 'M9 18c-4.5 2-5-2-7-2'] },
  linkedin: { paths: ['M16 8a6 6 0 0 1 6 6v7h-4v-7a2 2 0 0 0-4 0v7h-4v-7a6 6 0 0 1 6-6z', 'M2 9h4v12H2z', c(4, 4, 2)] },
  x: { paths: ['M18 6L6 18', 'M6 6l12 12'] },
  twitter: { paths: ['M4 4l16 16', 'M20 4L4 20'] },
  tiktok: { paths: ['M9 12a4 4 0 1 0 4 4V2h3a5 5 0 0 0 5 5'] },
  facebook: { paths: ['M18 2h-3a5 5 0 0 0-5 5v3H7v4h3v8h4v-8h3l1-4h-4V7a1 1 0 0 1 1-1h3z'] },
  home: { paths: ['M3 10l9-7 9 7v10a2 2 0 0 1-2 2h-4v-7H9v7H5a2 2 0 0 1-2-2z'] },
  user: { paths: ['M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2', c(12, 7, 4)] },
  users: { paths: ['M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2', c(9, 7, 4), 'M22 21v-2a4 4 0 0 0-3-3.9', 'M16 3.1a4 4 0 0 1 0 7.8'] },
  settings: { paths: [c(12, 12, 3), 'M12 2v3', 'M12 19v3', 'M4.9 4.9l2.1 2.1', 'M17 17l2.1 2.1', 'M2 12h3', 'M19 12h3', 'M4.9 19.1L7 17', 'M17 7l2.1-2.1'] },
  search: { paths: [c(11, 11, 8), 'M21 21l-4.3-4.3'] },
  plus: { paths: ['M12 5v14', 'M5 12h14'] },
  minus: { paths: ['M5 12h14'] },
  check: { paths: ['M20 6L9 17l-5-5'] },
  'chevron-left': { paths: ['M15 18l-6-6 6-6'] },
  'chevron-right': { paths: ['M9 18l6-6-6-6'] },
  'chevron-up': { paths: ['M18 15l-6-6-6 6'] },
  'chevron-down': { paths: ['M6 9l6 6 6-6'] },
  'arrow-left': { paths: ['M19 12H5', 'M12 19l-7-7 7-7'] },
  'arrow-right': { paths: ['M5 12h14', 'M12 5l7 7-7 7'] },
  'arrow-up': { paths: ['M12 19V5', 'M5 12l7-7 7 7'] },
  'arrow-down': { paths: ['M12 5v14', 'M19 12l-7 7-7-7'] },
  calendar: { paths: [rr(3, 4, 18, 18, 2), 'M16 2v4', 'M8 2v4', 'M3 10h18'] },
  clock: { paths: [c(12, 12, 10), 'M12 6v6l4 2'] },
  camera: { paths: ['M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3z', c(12, 13, 3)] },
  image: { paths: [rr(3, 3, 18, 18, 2), c(9, 9, 2), 'M21 15l-3.1-3.1a2 2 0 0 0-2.8 0L6 21'] },
  video: { paths: ['M16 13l5.2 3.5a.5.5 0 0 0 .8-.4V7.9a.5.5 0 0 0-.8-.4L16 11', rr(2, 6, 14, 12, 2)] },
  music: { paths: ['M9 18V5l12-2v13', c(6, 18, 3), c(18, 16, 3)] },
  play: { paths: ['M6 3l14 9-14 9z'] },
  pause: { paths: ['M14 4h4v16h-4z', 'M6 4h4v16H6z'] },
  bookmark: { paths: ['M19 21l-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z'] },
  bell: { paths: ['M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9', 'M10.3 21a1.9 1.9 0 0 0 3.4 0'] },
  'message-circle': { paths: ['M7.9 20A9 9 0 1 0 4 16.1L2 22z'] },
  'message-square': { paths: ['M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z'] },
  send: { paths: ['M14.5 21.7a.5.5 0 0 0 .9 0L22 2.6a.5.5 0 0 0-.6-.6L2.3 8.6a.5.5 0 0 0 0 .9l7.9 3.2a2 2 0 0 1 1.1 1.1z', 'M21.9 2.1L11 13'] },
  'shopping-bag': { paths: ['M6 2L3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4z', 'M3 6h18', 'M16 10a4 4 0 0 1-8 0'] },
  'shopping-cart': { paths: [c(8, 21, 1), c(19, 21, 1), 'M2 2h2l2.7 12.4a2 2 0 0 0 2 1.6h9.7a2 2 0 0 0 2-1.6L22 7H5.1'] },
  tag: { paths: ['M12.6 2.6A2 2 0 0 0 11.2 2H4a2 2 0 0 0-2 2v7.2a2 2 0 0 0 .6 1.4l8.7 8.7a2.4 2.4 0 0 0 3.4 0l6.6-6.6a2.4 2.4 0 0 0 0-3.4z', c(7.5, 7.5, 0.5)] },
  gift: { paths: [rr(3, 8, 18, 4, 1), 'M12 8v13', 'M19 12v7a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-7', 'M7.5 8a2.5 2.5 0 0 1 0-5C10 3 12 8 12 8s2-5 4.5-5a2.5 2.5 0 0 1 0 5'] },
  coffee: { paths: ['M10 2v2', 'M14 2v2', 'M16 8a1 1 0 0 1 1 1v8a4 4 0 0 1-4 4H7a4 4 0 0 1-4-4V9a1 1 0 0 1 1-1h14a4 4 0 1 1 0 8h-1', 'M6 2v2'] },
  briefcase: { paths: [rr(2, 7, 20, 14, 2), 'M16 21V5a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v16'] },
  award: { paths: [c(12, 8, 6), 'M15.5 12.9L17 22l-5-3-5 3 1.5-9.1'] },
  sparkles: { paths: ['M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z', 'M20 3v4', 'M22 5h-4', 'M4 17v2', 'M5 18H3'] },
  sun: { paths: [c(12, 12, 4), 'M12 2v2', 'M12 20v2', 'M4.9 4.9l1.4 1.4', 'M17.7 17.7l1.4 1.4', 'M2 12h2', 'M20 12h2', 'M6.3 17.7l-1.4 1.4', 'M19.1 4.9l-1.4 1.4'] },
  moon: { paths: ['M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9z'] },
  info: { paths: [c(12, 12, 10), 'M12 16v-4', 'M12 8h.01'] },
  'alert-triangle': { paths: ['M21.7 18L13.7 4a2 2 0 0 0-3.5 0L2.3 18A2 2 0 0 0 4 21h16a2 2 0 0 0 1.7-3', 'M12 9v4', 'M12 17h.01'] },
  'alert-circle': { paths: [c(12, 12, 10), 'M12 8v4', 'M12 16h.01'] },
  'check-circle': { paths: [c(12, 12, 10), 'M9 12l2 2 4-4'] },
  'x-circle': { paths: [c(12, 12, 10), 'M15 9l-6 6', 'M9 9l6 6'] },
  eye: { paths: ['M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7z', c(12, 12, 3)] },
  edit: { paths: ['M12 20h9', 'M16.4 3.6a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z'] },
  trash: { paths: ['M3 6h18', 'M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6', 'M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2'] },
  download: { paths: ['M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4', 'M7 10l5 5 5-5', 'M12 15V3'] },
  copy: { paths: [rr(8, 8, 14, 14, 2), 'M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2'] },
  menu: { paths: ['M4 6h16', 'M4 12h16', 'M4 18h16'] },
  'more-horizontal': { paths: [c(12, 12, 1), c(19, 12, 1), c(5, 12, 1)] },
  'more-vertical': { paths: [c(12, 12, 1), c(12, 5, 1), c(12, 19, 1)] },
  filter: { paths: ['M22 3H2l8 9.5V19l4 2v-8.5z'] },
  flame: { paths: ['M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.4-.5-2-1-3-1.1-2.1-.2-4 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.2.4-2.3 1-3.3.6 1.3 1.6 2.3 2.5 2.8z'] },
  fire: { paths: ['M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.4-.5-2-1-3-1.1-2.1-.2-4 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.2.4-2.3 1-3.3.6 1.3 1.6 2.3 2.5 2.8z'] },
  'thumbs-up': { paths: ['M7 10v12', 'M15 5.9L14 10h5.8a2 2 0 0 1 1.9 2.6l-2.3 8A2 2 0 0 1 17.5 22H4a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2h2.8a2 2 0 0 0 1.8-1.1L12 2a3.1 3.1 0 0 1 3 3.9z'] },
  smile: { paths: [c(12, 12, 10), 'M8 14s1.5 2 4 2 4-2 4-2', 'M9 9h.01', 'M15 9h.01'] },
  'book-open': { paths: ['M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z', 'M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z'] },
  palette: { paths: ['M12 22a10 10 0 1 1 10-10c0 2.2-1.8 4-4 4h-1.8a1.7 1.7 0 0 0-1.2 2.9 1.7 1.7 0 0 1-1.2 2.9z', c(7.5, 10.5, 0.5), c(10.5, 7, 0.5), c(15, 7.5, 0.5)] },
  code: { paths: ['M16 18l6-6-6-6', 'M8 6l-6 6 6 6'] },
  zap: { paths: ['M13 2L3 14h9l-1 8 10-12h-9z'] },
  leaf: { paths: ['M11 20A7 7 0 0 1 9.8 6.1C15.5 5 17 4.5 19 2c1 2 2 4.2 2 8 0 5.5-4.8 10-10 10z', 'M2 21c0-3 1.9-5.4 5.1-6'] },
  'qr-code': { paths: [rr(3, 3, 6, 6, 1), rr(15, 3, 6, 6, 1), rr(3, 15, 6, 6, 1), 'M21 16h-3a2 2 0 0 0-2 2v3', 'M21 21v.01', 'M12 7v3a2 2 0 0 1-2 2H7', 'M3 12h.01', 'M12 3h.01', 'M12 16v.01', 'M16 12h1', 'M21 12v.01', 'M12 21v-1'] },
  wow: { paths: [c(12, 12, 10), c(12, 15, 2), 'M9 9h.01', 'M15 9h.01'] },
  clap: { paths: ['M11 4l1.5 1.5', 'M7 8l7.5 7.5', 'M9.5 5.5l6 6a3.5 3.5 0 0 1 0 5l-1 1a5 5 0 0 1-7 0L4 14a2 2 0 0 1 2.8-2.8', 'M18 3v2', 'M21 6h-2'] },
  love: { paths: ['M19 14c1.5-1.5 3-3.2 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.8 0-3 .5-4.5 2-1.5-1.5-2.7-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4 3 5.5l7 7z'], filled: true },
  like: { paths: ['M7 10v12', 'M15 5.9L14 10h5.8a2 2 0 0 1 1.9 2.6l-2.3 8A2 2 0 0 1 17.5 22H4a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2h2.8a2 2 0 0 0 1.8-1.1L12 2a3.1 3.1 0 0 1 3 3.9z'] },
  'badge-check': { paths: ['M3.9 8.6a2 2 0 0 1 1.4-2.4l1.2-.3.7-1.1a2 2 0 0 1 2.8-.7l1 .6 1-.6a2 2 0 0 1 2.8.7l.7 1.1 1.2.3a2 2 0 0 1 1.4 2.4l-.3 1.2.6 1.1a2 2 0 0 1-.6 2.8l-.9.7-.1 1.2a2 2 0 0 1-2.2 1.9l-1.2-.1-1 .7a2 2 0 0 1-2.4 0l-1-.7-1.2.1a2 2 0 0 1-2.2-1.9l-.1-1.2-.9-.7a2 2 0 0 1-.6-2.8l.6-1.1z', 'M9 12l2 2 4-4'] },
  'loader': { paths: ['M21 12a9 9 0 1 1-6.2-8.6'] },
  maximize: { paths: ['M8 3H5a2 2 0 0 0-2 2v3', 'M21 8V5a2 2 0 0 0-2-2h-3', 'M3 16v3a2 2 0 0 0 2 2h3', 'M16 21h3a2 2 0 0 0 2-2v-3'] },
  volume: { paths: ['M11 5L6 9H2v6h4l5 4z', 'M15.5 8.5a5 5 0 0 1 0 7'] },
  'volume-x': { paths: ['M11 5L6 9H2v6h4l5 4z', 'M22 9l-6 6', 'M16 9l6 6'] },
  placeholder: { paths: [rr(4, 4, 16, 16, 3), 'M9.1 9a3 3 0 0 1 5.8 1c0 2-3 3-3 3', 'M12 17h.01'] },
};

/** Icon names (documented in docs/status/A02.md). */
export const ICON_NAMES: readonly string[] = Object.keys(ICONS).filter((n) => n !== 'placeholder').sort();

export function iconDef(name: string): { def: IconDef; known: boolean } {
  const def = ICONS[name];
  return def ? { def, known: true } : { def: ICONS.placeholder!, known: false };
}

/** Service icon for SocialLinks `kind`. */
export function socialIcon(kind: string): string {
  const k = kind.toLowerCase();
  if (k === 'x' || k === 'twitter') return 'x';
  if (k === 'mail' || k === 'email') return 'mail';
  if (k === 'phone' || k === 'tel') return 'phone';
  if (ICONS[k] && k !== 'placeholder') return k;
  return 'globe';
}

/** Icon for a reaction kind. */
export function reactionIcon(kind: string): string {
  switch (kind) {
    case 'like':
      return 'thumbs-up';
    case 'love':
      return 'heart';
    case 'wow':
      return 'wow';
    case 'fire':
      return 'flame';
    case 'clap':
      return 'clap';
    default:
      return 'placeholder';
  }
}
