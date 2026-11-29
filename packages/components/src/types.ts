/**
 * Component specification model (docs/spec/components.md is generated from
 * the registry built on these types; see scripts/gen-docs.ts).
 */
import type { A11yRole, TokenCategory } from '@webster/wir';

export type ComponentCategory =
  | 'layout'
  | 'content'
  | 'media'
  | 'navigation'
  | 'input'
  | 'social'
  | 'commerce'
  | 'feedback';

export const COMPONENT_CATEGORIES: readonly ComponentCategory[] = [
  'layout',
  'content',
  'media',
  'navigation',
  'input',
  'social',
  'commerce',
  'feedback',
];

export interface PropSpec {
  name: string;
  /** Type expression in Webster View type syntax, e.g. `length | "auto"`, `list<string>`, `image?`. */
  type: string;
  required: boolean;
  /** Default value as Webster View source text (e.g. `start`, `0px`, `false`, `"Like"`, `none`). */
  default?: string;
  description: string;
  /** Allowed bare-identifier values when the type contains string-literal members. */
  enum?: string[];
  /** Design token category this prop is normally fed from (`$space.md` for gap…). */
  token?: TokenCategory;
  /** Inclusive numeric range for int/float props. */
  range?: [number, number];
  /** True when the prop accepts `bind <state>` (two-way binding). */
  bindable?: boolean;
}

export interface EventSpec {
  name: string;
  /** Type of `$event` inside the handler (record type expression), if any. */
  payload?: string;
  description: string;
}

export type ChildrenSpec = 'none' | 'text' | 'any' | { only: string[] };

export interface SlotSpec {
  name: string;
  description: string;
  children: ChildrenSpec;
}

export interface A11ySpec {
  /** Role the renderer MUST expose (host.ts A11yRole). */
  role?: A11yRole;
  /** Props that MUST be present (compile error when missing, unless `unless` matches). */
  requiredProps?: string[];
  /** Exemption: when this prop has this literal value the required props are not needed. */
  unless?: { prop: string; equals: boolean | string };
  /** Diagnostic code reported when a required prop is missing (default WV4102). */
  code?: string;
  /** Where the accessible name comes from (prop name or "children"). */
  labelFrom?: string;
  notes: string;
}

export interface PlatformNotes {
  web: string;
  ios: string;
  android: string;
}

export interface ComponentSpec {
  name: string;
  category: ComponentCategory;
  summary: string;
  props: PropSpec[];
  events: EventSpec[];
  children: ChildrenSpec;
  slots?: SlotSpec[];
  a11y: A11ySpec;
  platforms: PlatformNotes;
  /**
   * Built-in behaviour executed on the primary event when the author supplies no handler for it
   * (e.g. FollowButton toggles follow). Supplying `on <event>:` replaces it.
   */
  defaultAction?: string;
  since: '1.0';
}
