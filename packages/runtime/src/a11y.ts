/**
 * Accessibility semantics of RenderNodes (runtime.md R-4.5, §10.3), derived from the component registry and the
 * normalised props. Renderers only map `RenderA11y` to DOM / React Native props.
 */
import type { RenderA11y, RenderNode, RenderValue } from '@webster/wir';
import { componentMeta } from './components.js';
import { t, type UiLang } from './i18n.js';
import { formatNumber, type FormatLang } from './format.js';

/** Concatenated text content of a subtree (`#text` runs), whitespace-collapsed. */
export function textContent(node: RenderNode | readonly RenderNode[]): string {
  const out: string[] = [];
  const walk = (n: RenderNode): void => {
    if (n.type === '#text') {
      const v = n.props.value;
      if (typeof v === 'string') out.push(v);
      return;
    }
    if (n.a11y?.hidden) return;
    for (const c of n.children) walk(c);
  };
  if (Array.isArray(node)) for (const n of node as readonly RenderNode[]) walk(n);
  else walk(node as RenderNode);
  return out.join(' ').replace(/\s+/g, ' ').trim();
}

function firstOfType(children: readonly RenderNode[], type: string): RenderNode | undefined {
  for (const c of children) {
    if (c.type === type) return c;
    const d = firstOfType(c.children, type);
    if (d) return d;
  }
  return undefined;
}

const str = (v: RenderValue | undefined): string | undefined => (typeof v === 'string' && v.length > 0 ? v : undefined);

export interface A11yContext {
  uiLang: UiLang;
  formatLang: FormatLang;
}

/** Compute `RenderNode.a11y` for a system component node. */
export function computeA11y(type: string, props: Readonly<Record<string, RenderValue>>, children: readonly RenderNode[], hasTap: boolean, ctx: A11yContext): RenderA11y | undefined {
  const meta = componentMeta(type);
  if (!meta) return undefined;
  const role = meta.spec.a11y.role;
  const disabled = props.disabled === true;
  switch (type) {
    case 'Section': {
      const h = firstOfType(children, 'Heading');
      const label = h ? textContent(h) : '';
      return label ? { role: 'region', label } : { role: 'group' };
    }
    case 'Box':
    case 'Card':
      if (hasTap) return { role: 'button', label: str(props.label) ?? textContent(children) };
      return str(props.label) ? { role: 'group', label: str(props.label)! } : { role: 'group' };
    case 'ListItem':
      return { role: 'listitem', ...(str(props.label) ? { label: str(props.label)! } : {}) };
    case 'Heading': {
      const level = typeof props.level === 'number' ? Math.min(6, Math.max(1, Math.round(props.level))) : 2;
      return { role: 'heading', level, label: textContent(children) };
    }
    case 'Stat': {
      const label = [str(props.value), str(props.label)].filter(Boolean).join(' ') + (str(props.delta) ? `, ${str(props.delta)}` : '');
      return { role: 'text', label };
    }
    case 'TimelineItem':
      return { role: 'listitem', label: [str(props.date), str(props.title)].filter(Boolean).join(', ') };
    case 'Quote':
      return { role: 'text', ...(str(props.cite) ? { hint: str(props.cite)! } : {}) };
    case 'Tag': {
      const toggle = props.toggle === true;
      if (toggle || hasTap) return { role: 'button', label: textContent(children), state: { selected: props.selected === true } };
      return { role: 'text' };
    }
    case 'Icon':
      return str(props.label) ? { role: 'image', label: str(props.label)! } : { role: 'image', hidden: true };
    case 'Image':
    case 'Avatar':
      if (props.decorative === true) return { role: 'image', hidden: true };
      return { role: 'image', label: str(props.alt) ?? (type === 'Avatar' ? '' : '') };
    case 'Video':
      if (props.decorative === true) return { role: 'none', hidden: true };
      return { role: 'none', label: str(props.alt) ?? '' };
    case 'Audio':
      return { role: 'group', label: str(props.title) ?? '' };
    case 'QRCode':
      return { role: 'image', label: str(props.label) ?? '' };
    case 'Gallery':
      return { role: 'group' };
    case 'Link':
      return { role: 'link', label: textContent(children) };
    case 'Button':
      return { role: 'button', label: str(props.label) ?? '', state: { disabled: disabled || props.loading === true, busy: props.loading === true } };
    case 'IconButton':
      return { role: 'button', label: str(props.label) ?? '', state: { disabled } };
    case 'Tabs':
      return { role: 'tablist' };
    case 'Tab':
      return { role: 'tab', label: str(props.label) ?? '', state: { selected: props.selected === true } };
    case 'AccordionItem':
      return { role: 'button', label: str(props.title) ?? '', state: { expanded: props.open === true } };
    case 'Sheet':
      return { role: 'dialog', label: str(props.title) ?? '' };
    case 'PageIndicator': {
      const i = typeof props.pageIndex === 'number' ? props.pageIndex + 1 : 1;
      const n = typeof props.pageCount === 'number' ? props.pageCount : 1;
      return { role: 'text', label: t('page', ctx.uiLang, { i, n }) };
    }
    case 'NextHint':
      return { role: 'button', label: str(props.label) ?? t('next', ctx.uiLang) };
    case 'TextField':
    case 'TextArea':
      return {
        role: 'textbox',
        label: str(props.label) ?? '',
        ...(str(props.helper) ? { hint: str(props.helper)! } : {}),
        state: { disabled, required: props.required === true, invalid: str(props.error) !== undefined },
      };
    case 'Toggle':
      return { role: 'switch', label: str(props.label) ?? '', state: { checked: props.value === true, disabled } };
    case 'Checkbox':
      return { role: 'checkbox', label: str(props.label) ?? '', state: { checked: props.value === true, disabled, required: props.required === true } };
    case 'Select':
      return { role: 'menu', label: str(props.label) ?? '', state: { disabled, required: props.required === true } };
    case 'Option':
      return { role: 'menuitem', label: str(props.label) ?? '', state: { disabled } };
    case 'Slider': {
      const min = typeof props.min === 'number' ? props.min : 0;
      const max = typeof props.max === 'number' ? props.max : 1;
      const now = typeof props.value === 'number' ? props.value : min;
      return { role: 'slider', label: str(props.label) ?? '', value: { min, max, now, text: formatNumber(now, 'decimal', 'KRW', ctx.formatLang) }, state: { disabled } };
    }
    case 'FollowButton': {
      const following = props.following === true;
      return { role: 'button', label: t(following ? 'following' : 'follow', ctx.uiLang), state: { selected: following, busy: props.busy === true } };
    }
    case 'ShareButton':
      return { role: 'button', label: str(props.label) ?? t('share', ctx.uiLang) };
    case 'ReactionBar':
      return { role: 'toolbar' };
    case 'GuestbookWidget':
      return { role: 'region', label: str(props.title) ?? t('guestbook', ctx.uiLang) };
    case 'CommentsWidget': {
      const n = typeof props.count === 'number' ? props.count : undefined;
      return { role: 'button', label: n === undefined ? t('commentsNone', ctx.uiLang) : t('comments', ctx.uiLang, { n }) };
    }
    case 'SocialLinks':
      return { role: 'list' };
    case 'ProfileHeader':
      return { role: 'region', label: str(props.name) ?? '' };
    case 'StoryRing':
      return { role: 'button', label: t('story', ctx.uiLang, { name: str(props.alt) ?? '' }) };
    case 'ProductCard':
      return { role: 'group', label: str(props.title) ?? '' };
    case 'PriceTag':
      return { role: 'text' };
    case 'BuyButton':
    case 'BookingButton':
      return { role: 'button', label: str(props.label) ?? '', state: { disabled: disabled || props.busy === true, busy: props.busy === true } };
    case 'ServiceItem':
      return { role: 'group', label: str(props.title) ?? '' };
    case 'Countdown':
      return { role: 'timer', ...(str(props.label) ? { label: str(props.label)! } : {}), live: 'off' };
    case 'Progress': {
      const v = typeof props.value === 'number' ? Math.round(Math.min(1, Math.max(0, props.value)) * 100) : 0;
      return { role: 'progressbar', label: str(props.label) ?? '', value: { min: 0, max: 100, now: v, text: `${v}%` } };
    }
    case 'Skeleton':
      return { role: 'none', hidden: true };
    case 'Spacer':
    case 'Divider':
      return { role: 'none', hidden: true };
    case 'EmptyState':
      return { role: 'status', label: [str(props.title), str(props.message)].filter(Boolean).join('. ') };
    default:
      return role ? { role } : undefined;
  }
}
