/**
 * The official template and component-library catalog (what Studio's template picker, `wv init --list`, the
 * server's createSite starters and the marketplace show). Every entry's sources are in ./generated/sources.ts.
 */

/** Site kinds (host.ts `SITE_KINDS`). */
export type SiteKind = 'profile' | 'story' | 'portfolio' | 'business' | 'page';

/** Catalog data slots a template exposes for the business-catalog sync (see ./sync.ts). */
export type CatalogSlot = 'products' | 'services';

export interface TemplateInfo {
  /** Template id: module `@webster/templates/<id>`, starter `<id>` (`wv init --template <id>`, createSite `starter`). */
  readonly id: string;
  /** Name of the `template` declaration to import (`import template <name> from "@webster/templates/<id>"`). */
  readonly template: string;
  readonly title: string;
  readonly description: string;
  /** Category shown in pickers. */
  readonly category: 'personal' | 'creator' | 'story' | 'event' | 'business';
  /** Site kind the template sets (`site { kind }` default). */
  readonly kind: SiteKind;
  /** Theme id from `@webster/design` (THEMES) the template uses. */
  readonly theme: string;
  /** Page ids in order (after expansion, without site overrides). */
  readonly pages: readonly string[];
  /** Page to render as the thumbnail (the first page: designed to fill one vertical canvas). */
  readonly thumbnailPage: string;
  /** Template parameters used by the starter (preview / thumbnail parameters). */
  readonly previewParams: Readonly<Record<string, string | number | boolean>>;
  /** Catalog-synced data slots (`fill products = […]`, `fill services = […]`). */
  readonly catalog: readonly CatalogSlot[];
  /** Forms declared by the template (form ids; submissions arrive in Studio). */
  readonly forms: readonly string[];
  readonly tags: readonly string[];
}

export interface LibraryInfo {
  /** Library id: module `@webster/ui/<id>`. */
  readonly id: string;
  readonly title: string;
  readonly description: string;
  /** Exported components. */
  readonly components: readonly string[];
  /** Exported record types. */
  readonly types: readonly string[];
}

export const TEMPLATE_PATH_PREFIX = '@webster/templates/';
export const LIBRARY_PATH_PREFIX = '@webster/ui/';

export const TEMPLATES: readonly TemplateInfo[] = [
  {
    id: 'personal', template: 'Personal', title: 'Personal profile', category: 'personal', kind: 'profile', theme: 'sunset',
    description: 'A warm personal profile: who you are, what you are into, a short timeline and your guestbook.',
    pages: ['home', 'about', 'guestbook'], thumbnailPage: 'home', catalog: [], forms: [],
    previewParams: { name: 'Haneul Seo', role: 'Product designer · 프로덕트 디자이너', location: 'Seoul' },
    tags: ['profile', 'personal', 'guestbook'],
  },
  {
    id: 'linkinbio', template: 'LinkInBio', title: 'Link in bio', category: 'personal', kind: 'profile', theme: 'pop',
    description: 'One bold page: your name, a one-liner, the latest drop and big link buttons.',
    pages: ['home'], thumbnailPage: 'home', catalog: [], forms: [],
    previewParams: { name: 'Mina Draws', tagline: '매일 한 장씩 그립니다 · One drawing a day', emoji: '✏️' },
    tags: ['links', 'profile', 'creator'],
  },
  {
    id: 'gallery', template: 'Gallery', title: 'Portfolio', category: 'creator', kind: 'portfolio', theme: 'paper',
    description: 'A quiet portfolio: statement, selected work, a client quote and a contact form.',
    pages: ['home', 'work', 'about', 'contact'], thumbnailPage: 'home', catalog: [], forms: ['contact'],
    previewParams: { name: 'Studio Yeon', discipline: 'Brand & editorial designer', statement: '작은 브랜드의 첫인상을 만듭니다.' },
    tags: ['portfolio', 'design', 'minimal'],
  },
  {
    id: 'creator', template: 'Creator', title: 'Creator & artist', category: 'creator', kind: 'portfolio', theme: 'neon',
    description: 'For musicians and artists: countdown to the next show, releases, shows, merch and a follow call to action.',
    pages: ['home', 'releases', 'shows', 'merch'], thumbnailPage: 'home', catalog: ['products'], forms: [],
    previewParams: { name: 'NOVA', craft: 'Producer', nextTitle: 'Live at Rolling Hall', nextAt: '2027-01-23T19:30:00+09:00' },
    tags: ['music', 'artist', 'merch'],
  },
  {
    id: 'storybook', template: 'Storybook', title: 'Story', category: 'story', kind: 'story', theme: 'pastel',
    description: 'A multi-page story: a cover, four full-screen scenes and an ending with reactions.',
    pages: ['cover', 'scene1', 'scene2', 'scene3', 'scene4', 'ending'], thumbnailPage: 'cover', catalog: [], forms: [],
    previewParams: { title: '제주 3일 · Three days in Jeju', subtitle: '비가 와도 좋았던 사흘', author: 'Jiwoo' },
    tags: ['story', 'travel', 'diary'],
  },
  {
    id: 'invitation', template: 'Invitation', title: 'Event invitation', category: 'event', kind: 'page', theme: 'ink',
    description: 'An event or invitation with a live countdown, programme, venue, RSVP form and FAQ.',
    pages: ['invite', 'details', 'rsvp', 'faq'], thumbnailPage: 'invite', catalog: [], forms: ['rsvp'],
    previewParams: { title: 'Jiwoo & Minho', dateText: '2027년 4월 17일 토요일 오후 1시', startsAt: '2027-04-17T13:00:00+09:00', venue: '성수 가든홀' },
    tags: ['event', 'wedding', 'rsvp'],
  },
  {
    id: 'cafe', template: 'Cafe', title: 'Restaurant & café', category: 'business', kind: 'business', theme: 'ocean',
    description: "Today's special, the menu, hours and location, table reservations and a contact form.",
    pages: ['home', 'menu', 'visit', 'contact'], thumbnailPage: 'home', catalog: ['services'], forms: ['contact'],
    previewParams: { name: 'Moonbean Coffee', tagline: '바다 앞에서 직접 볶은 커피', todaySpecial: '한라봉 에이드' },
    tags: ['cafe', 'restaurant', 'menu', 'booking'],
  },
  {
    id: 'shop', template: 'Shop', title: 'Online shop', category: 'business', kind: 'business', theme: 'forest',
    description: 'A small online store: featured product, product grid with add-to-cart, checkout, story and contact.',
    pages: ['home', 'shop', 'story', 'contact'], thumbnailPage: 'home', catalog: ['products'], forms: ['contact'],
    previewParams: { name: 'Clay & Co.', tagline: '매일 쓰는 그릇을 손으로 빚습니다' },
    tags: ['shop', 'commerce', 'handmade'],
  },
  {
    id: 'service', template: 'ServiceBusiness', title: 'Service business', category: 'business', kind: 'business', theme: 'noir',
    description: 'Salons, studios, coaches: services with online booking, why us, team, reviews and contact.',
    pages: ['home', 'services', 'about', 'contact'], thumbnailPage: 'home', catalog: ['services'], forms: ['contact'],
    previewParams: { name: 'Studio Cut', tagline: '한 번에 한 분만 · One client at a time' },
    tags: ['booking', 'salon', 'services'],
  },
  {
    id: 'company', template: 'Company', title: 'Company', category: 'business', kind: 'business', theme: 'corporate',
    description: 'A corporate site: mission and key figures, what you do, history, team, careers with applications, contact.',
    pages: ['home', 'about', 'team', 'careers', 'contact'], thumbnailPage: 'home', catalog: [], forms: ['apply', 'contact'],
    previewParams: { name: 'Hanbit Robotics', mission: '사람의 일을 가볍게 하는 로봇' },
    tags: ['company', 'corporate', 'careers'],
  },
];

export const LIBRARIES: readonly LibraryInfo[] = [
  {
    id: 'commerce', title: 'Commerce blocks',
    description: 'Product tiles and grids with add-to-cart, featured product, checkout bar, bookable services, menus and opening hours.',
    components: ['ProductTile', 'ProductGrid', 'FeaturedProduct', 'CheckoutBar', 'ServiceRow', 'ServiceList', 'MenuSection', 'HoursTable'],
    types: ['Product', 'Service', 'MenuItem', 'MenuGroup', 'Hours'],
  },
  {
    id: 'social', title: 'Social blocks',
    description: 'Profile card and actions, link stacks, social icons, reactions/comments/share bar, guestbook and follow cards.',
    components: ['ProfileCard', 'ProfileActions', 'LinkStack', 'SocialRow', 'EngageBar', 'GuestbookCard', 'FollowCard'],
    types: ['LinkItem', 'SocialLink'],
  },
  {
    id: 'content', title: 'Content blocks',
    description: 'Section titles, feature lists, key figures, FAQ, timelines, quotes, team, job openings, contact card and form.',
    components: ['SectionTitle', 'FeatureList', 'FigureGrid', 'FaqList', 'Milestones', 'QuoteCard', 'TeamGrid', 'OpeningList', 'ContactCard', 'ContactForm'],
    types: ['Feature', 'Figure', 'Faq', 'Milestone', 'Member', 'Opening'],
  },
];

export function templateInfo(id: string): TemplateInfo | undefined {
  return TEMPLATES.find((t) => t.id === id);
}
