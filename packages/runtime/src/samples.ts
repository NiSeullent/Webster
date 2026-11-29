/**
 * A WIR document that uses every system component once with valid props, children and slots. Used by the renderer
 * coverage tests (web, native) and the cross-renderer parity test, and handy for Studio's component gallery.
 */
import type { WirDocument, WirElementNode, WirExpr, WirNode } from '@webster/wir';
import { COMPONENTS, type ComponentSpec } from '@webster/components';
import { BASE_LIGHT } from './design.js';

const s = (v: string): WirExpr => ({ k: 'lit', t: 'string', v });
const i = (v: number): WirExpr => ({ k: 'lit', t: 'int', v });
const f = (v: number): WirExpr => ({ k: 'lit', t: 'float', v });
const b = (v: boolean): WirExpr => ({ k: 'lit', t: 'bool', v });
const e = (v: string): WirExpr => ({ k: 'lit', t: 'enum', v });
const asset = (id: string): WirExpr => ({ k: 'asset', id });
const text = (v: string): WirNode => ({ n: 'text', value: s(v) });
const el = (type: string, props: Record<string, WirExpr> = {}, children?: WirNode[], slots?: Record<string, WirNode[]>): WirElementNode => ({
  n: 'el',
  type,
  props,
  ...(children ? { children } : {}),
  ...(slots ? { slots } : {}),
});

/** Explicit sample props per component (required props plus representative optional ones). */
const PROPS: Record<string, Record<string, WirExpr>> = {
  Section: { fill: e('content') },
  Box: { direction: e('row'), gap: { k: 'tok', cat: 'space', name: 'sm' } },
  Grid: { columns: i(2) },
  Spacer: { size: { k: 'lit', t: 'length', v: 8, unit: 'px' } },
  Card: { variant: e('elevated'), padding: { k: 'lit', t: 'length', v: 16, unit: 'px' } },
  Text: { variant: e('lead') },
  Heading: { level: i(1) },
  Stat: { value: s('1.2만'), label: s('팔로워'), delta: s('+12%'), tone: e('success') },
  ListItem: { icon: s('star'), trailing: s('2025') },
  TimelineItem: { title: s('WEBSTER'), date: s('2023 — 2025') },
  Badge: { tone: e('success') },
  Tag: { icon: s('tag') },
  Icon: { name: s('heart'), label: s('Love') },
  Image: { src: asset('a0'), alt: s('Sample image'), ratio: f(1.5) },
  Video: { src: asset('a1'), alt: s('Sample video'), poster: asset('a0') },
  Audio: { src: asset('a2'), title: s('Track'), artist: s('Artist') },
  Gallery: { layout: e('carousel') },
  Avatar: { src: asset('a0'), alt: s('Jane Doe'), size: e('lg') },
  QRCode: { value: s('https://webster.test/s/sit_01J9Z8Q4N6V7W8X9Y0Z1A2B3C4'), label: s('Profile link') },
  Link: { href: { k: 'lit', t: 'url', v: 'https://example.com/' } },
  Button: { label: s('Press'), icon: s('heart') },
  IconButton: { icon: s('share'), label: s('Share') },
  Tab: { label: s('Tab') },
  AccordionItem: { title: s('Question') },
  Sheet: { title: s('Details') },
  NextHint: {},
  Form: { id: s('sample'), submitLabel: s('Send') },
  TextField: { label: s('Name'), name: s('name'), placeholder: s('Your name') },
  TextArea: { label: s('Message'), name: s('message') },
  Toggle: { label: s('Notify'), name: s('notify') },
  Checkbox: { label: s('Agree'), name: s('agree') },
  Select: { label: s('Size'), name: s('size') },
  Option: { value: s('m'), label: s('Medium') },
  Slider: { label: s('Volume'), name: s('volume') },
  ShareButton: { target: e('site'), label: s('Share') },
  GuestbookWidget: { title: s('Guestbook') },
  SocialLinks: {
    links: {
      k: 'list',
      items: [
        { k: 'rec', fields: { kind: s('instagram'), url: { k: 'lit', t: 'url', v: 'https://instagram.com/jane' }, label: s('Instagram') } },
        { k: 'rec', fields: { kind: s('mail'), url: { k: 'lit', t: 'url', v: 'mailto:jane@example.com' }, label: { k: 'lit', t: 'none', v: null } } },
      ],
    },
  },
  ProfileHeader: { name: s('Jane Doe'), handle: s('jane'), avatar: asset('a0'), bio: s('Designer') },
  StoryRing: { alt: s('Jane'), src: asset('a0') },
  ProductCard: { productId: s('prd_01J9Z8Q4N6V7W8X9Y0Z1A2B3C4'), title: s('Americano'), price: i(4500), image: asset('a0'), compareAt: i(5000), badge: s('NEW') },
  PriceTag: { amount: i(4500), compareAt: i(5000) },
  BuyButton: { productId: s('prd_01J9Z8Q4N6V7W8X9Y0Z1A2B3C4') },
  ServiceItem: { serviceId: s('svc_01J9Z8Q4N6V7W8X9Y0Z1A2B3C4'), title: s('Haircut'), duration: { k: 'lit', t: 'duration', v: 3_600_000 }, price: i(30000) },
  BookingButton: { serviceId: s('svc_01J9Z8Q4N6V7W8X9Y0Z1A2B3C4') },
  Countdown: { to: s('2030-01-01T00:00:00Z'), label: s('Opening'), endText: s('Open!') },
  Progress: { value: f(0.4), label: s('Upload'), showValue: b(true) },
  Skeleton: { lines: i(2) },
  EmptyState: { title: s('Nothing yet'), message: s('Come back later'), icon: s('sparkles') },
  RichText: {},
};

function sample(spec: ComponentSpec): WirElementNode {
  const props = Object.fromEntries(Object.entries(PROPS[spec.name] ?? {}).filter(([, v]) => v !== undefined));
  let children: WirNode[] | undefined;
  const ch = spec.children;
  if (ch === 'text') children = [text(spec.name === 'RichText' ? '## Title\n\n**Bold** and [a link](https://example.com)\n\n- one\n- two' : `${spec.name} text`)];
  else if (ch === 'any') children = [el('Text', {}, [text(`${spec.name} content`)])];
  else if (typeof ch === 'object') {
    const only = ch.only;
    if (only.includes('ListItem')) children = [el('ListItem', PROPS.ListItem, [text('Item one')]), el('ListItem', {}, [text('Item two')])];
    else if (only.includes('TimelineItem')) children = [el('TimelineItem', PROPS.TimelineItem, [text('Founded')])];
    else if (only.includes('Tab')) children = [el('Tab', { label: s('First') }, [el('Text', {}, [text('First panel')])]), el('Tab', { label: s('Second') }, [el('Text', {}, [text('Second panel')])])];
    else if (only.includes('AccordionItem')) children = [el('AccordionItem', { title: s('Q1') }, [el('Text', {}, [text('A1')])]), el('AccordionItem', { title: s('Q2') }, [el('Text', {}, [text('A2')])])];
    else if (only.includes('Option')) children = [el('Option', { value: s('s'), label: s('Small') }), el('Option', PROPS.Option)];
    else if (only.includes('Image')) children = [el('Image', { src: asset('a0'), alt: s('One') }), el('Image', { src: asset('a0'), alt: s('Two') })];
  }
  let slots: Record<string, WirNode[]> | undefined;
  if (spec.name === 'Card') slots = { media: [el('Image', { src: asset('a0'), alt: s('Cover') })] };
  if (spec.name === 'Sheet') slots = { trigger: [el('Button', { label: s('Open sheet') })] };
  if (spec.name === 'ProfileHeader') slots = { actions: [el('FollowButton')] };
  return el(spec.name, props, children, slots);
}

/** A valid WIR document rendering every system component (one page, one Section per component). */
export function componentSampleDoc(): WirDocument {
  const tokens: Record<string, unknown> = { ...BASE_LIGHT };
  const body: WirNode[] = COMPONENTS.filter((c) => c.name !== 'Option' && c.name !== 'Tab' && c.name !== 'AccordionItem' && c.name !== 'ListItem' && c.name !== 'TimelineItem').map((c) =>
    c.name === 'Section' ? sample(c) : el('Section', {}, [sample(c)]),
  );
  return {
    wir: '1.0',
    lang: '1.0',
    site: { title: 'Component gallery', kind: 'page', lang: 'ko-KR' },
    design: { name: 'base', chain: ['base'], baseVersion: '1.0', supports: { dark: false }, colorMode: 'auto', fonts: [], tokens: tokens as WirDocument['design']['tokens'], modes: {} },
    types: {},
    consts: [],
    state: [],
    actions: [],
    components: {},
    pages: [{ id: 'gallery', title: 'Gallery', slug: 'gallery', state: [], actions: [], body }],
    assets: [
      { id: 'a0', path: 'sample.jpg', kind: 'image', width: 1200, height: 800, mime: 'image/jpeg', dominant: '#C8A27AFF' },
      { id: 'a1', path: 'clip.mp4', kind: 'video', width: 1280, height: 720, mime: 'video/mp4' },
      { id: 'a2', path: 'track.mp3', kind: 'audio', mime: 'audio/mpeg' },
    ],
  };
}
