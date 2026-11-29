import { A11Y_ROLES, TOKEN_CATEGORIES } from '@webster/wir';
import { describe, expect, it } from 'vitest';
import { COMMON_PROPS, COMPONENTS, getComponent, isSystemComponent, listComponents } from '../src/registry.js';
import { COMPONENT_CATEGORIES } from '../src/types.js';
import { literalMembers, parseType, PRIMITIVE_TYPES, type TypeNode } from '../src/typesyntax.js';

const REQUIRED = `Section, Box, Stack, Row, Grid, Layer, Spacer, Divider, Scroll, Card, Text, Heading, RichText, Quote, Stat, List, ListItem, Timeline, TimelineItem, Badge, Tag, Icon, Countdown, Progress, Skeleton, EmptyState, Image, Video, Audio, Gallery, Avatar, QRCode, Link, Button, IconButton, Tabs, Tab, Accordion, AccordionItem, Sheet, PageIndicator, NextHint, Form, TextField, TextArea, Toggle, Checkbox, Select, Option, Slider, FollowButton, ShareButton, ReactionBar, GuestbookWidget, CommentsWidget, SocialLinks, ProfileHeader, StoryRing, ProductCard, PriceTag, BuyButton, ServiceItem, BookingButton`.split(', ');

const KNOWN_TYPE_NAMES = new Set<string>(PRIMITIVE_TYPES);
function namesIn(t: TypeNode, out: string[] = []): string[] {
  if (t.kind === 'name') out.push(t.name);
  else if (t.kind === 'generic') namesIn(t.arg, out);
  else if (t.kind === 'optional') namesIn(t.inner, out);
  else if (t.kind === 'union') t.members.forEach((m) => namesIn(m, out));
  else if (t.kind === 'record') Object.values(t.fields).forEach((f) => namesIn(f, out));
  return out;
}

describe('registry', () => {
  it('contains every required system component exactly once', () => {
    const names = COMPONENTS.map((c) => c.name);
    expect(new Set(names).size).toBe(names.length);
    for (const n of REQUIRED) expect(isSystemComponent(n), n).toBe(true);
    expect(isSystemComponent('div')).toBe(false);
    expect(getComponent('Image')!.category).toBe('media');
    expect(listComponents('commerce').map((c) => c.name)).toEqual(['ProductCard', 'PriceTag', 'BuyButton', 'ServiceItem', 'BookingButton']);
  });

  for (const c of COMPONENTS) {
    it(`${c.name} is well-formed`, () => {
      expect(c.name).toMatch(/^[A-Z][A-Za-z0-9]*$/);
      expect(COMPONENT_CATEGORIES).toContain(c.category);
      expect(c.since).toBe('1.0');
      expect(c.summary.length).toBeGreaterThan(10);
      expect(c.a11y.notes.length).toBeGreaterThan(0);
      if (c.a11y.role) expect(A11Y_ROLES).toContain(c.a11y.role);
      for (const k of ['web', 'ios', 'android'] as const) expect(c.platforms[k].length).toBeGreaterThan(0);
      const propNames = c.props.map((p) => p.name);
      expect(new Set(propNames).size, 'duplicate prop').toBe(propNames.length);
      for (const p of c.props) {
        expect(p.name).toMatch(/^[a-z][A-Za-z0-9]*$/);
        const t = parseType(p.type);
        for (const n of namesIn(t)) expect(KNOWN_TYPE_NAMES.has(n), `${c.name}.${p.name}: unknown type ${n}`).toBe(true);
        const members = literalMembers(t);
        if (p.enum) expect([...p.enum].sort()).toEqual([...members].sort());
        else expect(members, `${c.name}.${p.name}: literal members need enum`).toEqual([]);
        if (p.default !== undefined && p.enum && /^[a-z]/.test(p.default)) expect(p.enum).toContain(p.default);
        if (p.required) expect(p.default, `${c.name}.${p.name}: required props have no default`).toBeUndefined();
        if (p.token) expect(TOKEN_CATEGORIES).toContain(p.token);
        if (p.range) expect(p.range[0]).toBeLessThanOrEqual(p.range[1]);
      }
      for (const r of c.a11y.requiredProps ?? []) expect(propNames, `${c.name}: a11y prop ${r}`).toContain(r);
      if (c.a11y.unless) expect(propNames).toContain(c.a11y.unless.prop);
      const evNames = c.events.map((e) => e.name);
      expect(new Set(evNames).size).toBe(evNames.length);
      for (const e of c.events) {
        expect(e.name).toMatch(/^[a-z][A-Za-z0-9]*$/);
        if (e.payload) expect(parseType(e.payload).kind).toBe('record');
      }
      if (typeof c.children === 'object') for (const o of c.children.only) expect(isSystemComponent(o), o).toBe(true);
      for (const s of c.slots ?? []) if (typeof s.children === 'object') for (const o of s.children.only) expect(isSystemComponent(o)).toBe(true);
    });
  }

  it('common props are identical wherever they appear', () => {
    for (const c of COMPONENTS) {
      for (const p of c.props) {
        const common = (COMMON_PROPS as Record<string, unknown>)[p.name];
        const layoutCommon = ['padding', 'paddingX', 'paddingY', 'width', 'height', 'minHeight', 'maxWidth', 'background', 'backgroundImage', 'radius', 'shadow', 'border', 'borderColor', 'opacity', 'gap', 'align', 'justify', 'wrap'];
        if (layoutCommon.includes(p.name)) expect(p, `${c.name}.${p.name}`).toEqual(common);
      }
    }
  });

  it('every layout container has the full box model and flow props', () => {
    const box = ['padding', 'paddingX', 'paddingY', 'width', 'height', 'minHeight', 'maxWidth', 'background', 'backgroundImage', 'radius', 'shadow', 'border', 'borderColor', 'opacity'];
    for (const n of ['Section', 'Box', 'Stack', 'Row', 'Grid', 'Layer', 'Scroll', 'Card']) {
      const names = getComponent(n)!.props.map((p) => p.name);
      for (const b of [...box, 'gap', 'align', 'justify']) expect(names, `${n}.${b}`).toContain(b);
    }
  });

  it('matches the brief example usages', () => {
    expect(getComponent('Section')!.props.find((p) => p.name === 'fill')!.enum).toContain('viewport');
    expect(getComponent('Avatar')!.props.find((p) => p.name === 'size')!.enum).toContain('xl');
    expect(getComponent('Text')!.props.find((p) => p.name === 'variant')!.enum).toContain('lead');
    expect(getComponent('ShareButton')!.props.find((p) => p.name === 'target')!.enum).toContain('site');
    expect(getComponent('Badge')!.props.find((p) => p.name === 'tone')!.enum).toContain('success');
    expect(getComponent('Button')!.events.map((e) => e.name)).toContain('tap');
    expect(getComponent('Grid')!.props.find((p) => p.name === 'columns')!.type).toBe('int');
    expect(getComponent('Heading')!.props.find((p) => p.name === 'level')!.range).toEqual([1, 6]);
  });
});
