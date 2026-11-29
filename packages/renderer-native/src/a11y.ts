/** RenderA11y → React Native accessibility props (runtime.md §10.3, iOS + Android columns). */
import type { AccessibilityRole, AccessibilityState, AccessibilityValue, Role } from 'react-native';
import type { RenderA11y } from '@webster/wir';

const ROLE: Partial<Record<string, AccessibilityRole>> = {
  button: 'button',
  link: 'link',
  heading: 'header',
  image: 'image',
  text: 'text',
  tab: 'tab',
  tablist: 'tablist',
  switch: 'switch',
  checkbox: 'checkbox',
  radio: 'radio',
  radiogroup: 'radiogroup',
  slider: 'adjustable',
  search: 'search',
  progressbar: 'progressbar',
  alert: 'alert',
  menu: 'menu',
  menuitem: 'menuitem',
  toolbar: 'toolbar',
  timer: 'timer',
  summary: 'summary',
  none: 'none',
};

export interface NativeA11yProps {
  accessible?: boolean;
  accessibilityRole?: AccessibilityRole;
  role?: Role;
  accessibilityLabel?: string;
  accessibilityHint?: string;
  accessibilityState?: AccessibilityState;
  accessibilityValue?: AccessibilityValue;
  accessibilityLiveRegion?: 'none' | 'polite' | 'assertive';
  accessibilityViewIsModal?: boolean;
  accessibilityElementsHidden?: boolean;
  importantForAccessibility?: 'auto' | 'yes' | 'no' | 'no-hide-descendants';
  'aria-level'?: number;
}

export function nativeA11y(a: RenderA11y | undefined): NativeA11yProps {
  if (!a) return {};
  if (a.hidden) return { accessible: false, accessibilityElementsHidden: true, importantForAccessibility: 'no-hide-descendants' };
  const out: NativeA11yProps = {};
  const role = a.role;
  if (role === 'list' || role === 'listitem') out.role = role;
  else if (role && ROLE[role]) out.accessibilityRole = ROLE[role];
  else if (role === 'dialog') out.accessibilityViewIsModal = true;
  if (role === 'heading' && a.level) out['aria-level'] = a.level;
  if (a.label) out.accessibilityLabel = a.label;
  if ((role === 'region' || role === 'group') && a.label) out.accessible = false;
  if (a.hint) out.accessibilityHint = a.hint;
  const st = a.state;
  if (st) {
    const s: AccessibilityState = {
      ...(st.disabled !== undefined ? { disabled: st.disabled } : {}),
      ...(st.selected !== undefined ? { selected: st.selected } : {}),
      ...(st.checked !== undefined ? { checked: st.checked } : {}),
      ...(st.expanded !== undefined ? { expanded: st.expanded } : {}),
      ...(st.busy !== undefined ? { busy: st.busy } : {}),
    };
    if (Object.keys(s).length) out.accessibilityState = s;
  }
  if (a.value) {
    const v: AccessibilityValue = {
      ...(a.value.min !== undefined ? { min: a.value.min } : {}),
      ...(a.value.max !== undefined ? { max: a.value.max } : {}),
      ...(a.value.now !== undefined ? { now: a.value.now } : {}),
      ...(a.value.text !== undefined ? { text: a.value.text } : {}),
    };
    out.accessibilityValue = v;
  }
  if (a.live && a.live !== 'off') out.accessibilityLiveRegion = a.live;
  if (role === 'status' || role === 'alert') out.accessibilityLiveRegion = role === 'alert' ? 'assertive' : 'polite';
  return out;
}
