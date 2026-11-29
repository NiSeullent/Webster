/**
 * Simple (general user) flow: create a site from a template and edit it through plain text fields.
 *
 * Templates are ordinary Webster View sources whose editable texts are marked with a leading comment
 *
 *     // @field <group>.<key> "<Label>" [multiline] [prop=<name>]
 *
 * on an element (its single text child, or the string prop `prop=`), or on a `site { }` member. Groups:
 * `intro` (소개글 — who/what the site is), `composition` (구성글 — section headings and body texts) and
 * `component` (템플릿 구성요소글 — texts of the template's components: cards, buttons, list items). Comments survive
 * printing (ADR-0109), so the fields keep working after the user edits the site in Visual or Code Mode; a field
 * whose element was deleted simply disappears from the form.
 */
import { LineMap, finalizeDiagnostics, parse, setArgument, setSiteField, setText, walk, type AnyNode, type EditResult, type FileNode, type NodeId } from '@webster/wview-lang';
import { stringValue } from './outline.js';
import type { Studio } from './studio.js';

export type SimpleGroup = 'intro' | 'composition' | 'component';

export const SIMPLE_GROUPS: readonly { id: SimpleGroup; label: string; labelKo: string; description: string }[] = [
  { id: 'intro', label: 'Introduction', labelKo: '소개글', description: 'Who you are or what this site is about.' },
  { id: 'composition', label: 'Composition', labelKo: '구성글', description: 'Section headings and body text of the pages.' },
  { id: 'component', label: 'Template components', labelKo: '템플릿 구성요소글', description: 'Texts inside cards, buttons and lists of the template.' },
];

export interface SimpleField {
  key: string;
  group: SimpleGroup;
  label: string;
  multiline: boolean;
  /** Element prop edited instead of the text child. */
  prop?: string;
  /** Site block member name when the field targets `site { }`. */
  siteMember?: string;
  nodeId: NodeId;
  value: string;
  /** The current value is not a constant string (edited in Code Mode); the field is read-only. */
  locked: boolean;
}

const FIELD_RE = /^\/\/\s*@field\s+(intro|composition|component)\.([A-Za-z0-9_]+)\s+"([^"]*)"\s*(.*)$/;

export function simpleFields(ast: FileNode): SimpleField[] {
  const out: SimpleField[] = [];
  const seen = new Set<string>();
  walk(ast, (n: AnyNode) => {
    for (const c of n.leading ?? []) {
      const m = FIELD_RE.exec(c.text.trim());
      if (!m) continue;
      const [, group, key, label, rest] = m;
      const id = `${group}.${key}`;
      if (seen.has(id)) continue;
      const flags = rest!.split(/\s+/).filter(Boolean);
      const prop = flags.find((f) => f.startsWith('prop='))?.slice(5);
      const f: SimpleField = { key: id, group: group as SimpleGroup, label: label!, multiline: flags.includes('multiline'), nodeId: n.id, value: '', locked: false };
      if (n.kind === 'SiteMember') {
        f.siteMember = n.key.name;
        const v = stringValue(n.value);
        f.value = v ?? '';
        f.locked = v === undefined;
      } else if (n.kind === 'Element') {
        if (prop) {
          f.prop = prop;
          const a = (n.args ?? []).find((x) => x.kind === 'Arg' && x.key.name === prop);
          const v = a && a.kind === 'Arg' ? stringValue(a.value) : '';
          f.value = v ?? '';
          f.locked = v === undefined;
        } else {
          // a wrapped field element (Visual Mode "wrap in Card") keeps its comment on the wrapper: descend
          let el = n;
          while ((el.children ?? []).length === 1 && el.children![0]!.kind === 'Element') el = el.children![0] as typeof el;
          f.nodeId = el.id;
          const kids = el.children ?? [];
          const v = kids.length === 0 ? '' : kids.length === 1 && kids[0]!.kind === 'Text' ? stringValue(kids[0]!.expr) : undefined;
          f.value = v ?? '';
          f.locked = v === undefined;
        }
      } else continue;
      seen.add(id);
      out.push(f);
    }
  });
  return out;
}

function lit(s: string): string {
  return JSON.stringify(s).replace(/[{}]/g, (c) => '\\' + c);
}

/** The AST edit that sets one field. */
export function fieldEdit(field: SimpleField, value: string): (ast: FileNode) => EditResult {
  if (field.siteMember) return (ast) => setSiteField(ast, field.siteMember!, lit(value));
  if (field.prop) return (ast) => setArgument(ast, field.nodeId, field.prop!, lit(value));
  return (ast) => setText(ast, field.nodeId, value);
}

/** Set a Simple field as a Studio transaction (origin `simple`). */
export function setSimpleField(studio: Studio, path: string, key: string, value: string): EditResult {
  const f = studio.file(path);
  if (!f) throw new Error(`no file ${path}`);
  const field = simpleFields(f.ast).find((x) => x.key === key);
  if (!field) return { ok: false, ast: f.ast, source: f.source, diagnostics: [], error: `no field ${key}` };
  if (field.locked) return { ok: false, ast: f.ast, source: f.source, diagnostics: [], error: 'this text is computed in code; edit it in Code Mode' };
  if (field.value === value) return { ok: true, ast: f.ast, source: f.source, diagnostics: [] };
  return studio.edit(path, `Edit “${field.label}”`, fieldEdit(field, value), 'simple', { select: false });
}

// ---------------------------------------------------------------------------------------------------------------
// Templates
// ---------------------------------------------------------------------------------------------------------------

export interface SimpleTemplate {
  id: string;
  title: string;
  description: string;
  kind: 'profile' | 'story' | 'portfolio' | 'business' | 'page';
  theme: string;
  /** main.wview */
  source: string;
}

const PROFILE = `webster 1.0

import design Sunset from "@webster/design/themes/sunset"

site {
  // @field intro.title "Site title"
  title: "My profile"
  // @field intro.description "One-line description"
  description: "Hello from WEBSTER"
  kind: profile
  design: Sunset
}

page home "Home" {
  Section(fill: viewport, padding: $space.lg) {
    Stack(gap: $space.md, align: center, justify: center) {
      // @field intro.name "Your name"
      Heading(level: 1) { "Your name" }
      // @field intro.bio "Introduction" multiline
      Text(variant: lead) { "A short introduction about you." }
      Row(gap: $space.sm) {
        FollowButton()
        ShareButton(target: site)
      }
    }
  }
}

page about "About" {
  Section(padding: $space.lg) {
    Stack(gap: $space.md) {
      // @field composition.heading "Section heading"
      Heading(level: 2) { "About me" }
      // @field composition.body "Section text" multiline
      Text { "What I do, what I like and where to find me." }
      Card {
        // @field component.card_title "Card title"
        Heading(level: 3) { "Currently" }
        // @field component.card_text "Card text"
        Text { "Working on something new." }
      }
      // @field component.cta "Button label" prop=label
      Button(label: "Back to top", on tap: navigate home)
    }
  }
}
`;

const PORTFOLIO = `webster 1.0

import design Paper from "@webster/design/themes/paper"

site {
  // @field intro.title "Site title"
  title: "My portfolio"
  // @field intro.description "One-line description"
  description: "Selected work"
  kind: portfolio
  design: Paper
}

page home "Home" {
  Section(fill: viewport, padding: $space.lg) {
    Stack(gap: $space.md, justify: center) {
      // @field intro.headline "Headline"
      Heading(level: 1) { "Selected work" }
      // @field intro.bio "Introduction" multiline
      Text(variant: lead) { "Designer and maker. Here are a few projects I am proud of." }
      ShareButton(target: site)
    }
  }
}

page work "Work" {
  Section(padding: $space.lg) {
    Stack(gap: $space.md) {
      // @field composition.heading "Section heading"
      Heading(level: 2) { "Projects" }
      // @field composition.body "Section text" multiline
      Text { "A mix of client work and personal experiments." }
      Card {
        // @field component.project1_title "Project 1 title"
        Heading(level: 3) { "Wave" }
        // @field component.project1_text "Project 1 description"
        Text { "A calm weather app." }
      }
      Card {
        // @field component.project2_title "Project 2 title"
        Heading(level: 3) { "Tide" }
        // @field component.project2_text "Project 2 description"
        Text { "Notes that flow." }
      }
    }
  }
}
`;

const BUSINESS = `webster 1.0

import design Corporate from "@webster/design/themes/corporate"

site {
  // @field intro.title "Business name"
  title: "My business"
  // @field intro.description "One-line description"
  description: "Open every day"
  kind: business
  design: Corporate
}

page home "Home" {
  Section(fill: viewport, padding: $space.lg) {
    Stack(gap: $space.md, justify: center) {
      // @field intro.headline "Headline"
      Heading(level: 1) { "Welcome" }
      // @field intro.bio "Introduction" multiline
      Text(variant: lead) { "We are open every day from 9 to 18." }
      // @field component.cta "Button label" prop=label
      Button(label: "Contact us", variant: primary, on tap: navigate contact)
    }
  }
}

page services "Services" {
  Section(padding: $space.lg) {
    Stack(gap: $space.md) {
      // @field composition.heading "Section heading"
      Heading(level: 2) { "What we offer" }
      // @field composition.body "Section text" multiline
      Text { "Friendly service, fair prices." }
      Card {
        // @field component.service1_title "Service 1"
        Heading(level: 3) { "Consulting" }
        // @field component.service1_text "Service 1 description"
        Text { "One hour with an expert." }
      }
      Card {
        // @field component.service2_title "Service 2"
        Heading(level: 3) { "Support" }
        // @field component.service2_text "Service 2 description"
        Text { "We help when something breaks." }
      }
    }
  }
}

page contact "Contact" {
  state {
    visitor: string = ""
    note: string = ""
  }
  Section(fill: viewport, padding: $space.lg) {
    // @field composition.contact_heading "Contact heading"
    Heading(level: 2) { "Contact" }
    Form(
      id: "contact",
      submitLabel: "Send",
      on submit: {
        invoke webster.form.submit(formId: "contact", fields: $event.values)
        if $result.ok {
          toast "Sent" tone success
        } else {
          toast $result.message ?? "Could not send" tone danger
        }
      },
    ) {
      TextField(label: "Name", name: "name", value: bind visitor)
      TextArea(label: "Message", name: "message", value: bind note)
    }
  }
}
`;

const STORY = `webster 1.0

import design Pastel from "@webster/design/themes/pastel"

site {
  // @field intro.title "Story title"
  title: "My story"
  kind: story
  design: Pastel
}

page one "1" {
  Section(fill: viewport, padding: $space.lg) {
    Stack(gap: $space.md, align: center, justify: center) {
      // @field intro.headline "Opening line"
      Heading(level: 1) { "Today" }
      // @field intro.bio "Introduction" multiline
      Text(variant: lead) { "A small story in three pages." }
    }
  }
}

page two "2" {
  Section(fill: viewport, padding: $space.lg) {
    Stack(gap: $space.md, justify: center) {
      // @field composition.heading "Middle heading"
      Heading(level: 2) { "The moment" }
      // @field composition.body "Middle text" multiline
      Text { "Something happened that I want to share." }
    }
  }
}

page three "3" {
  Section(fill: viewport, padding: $space.lg) {
    Stack(gap: $space.md, align: center, justify: center) {
      // @field component.ending "Ending line"
      Heading(level: 2) { "Thanks for watching" }
      ReactionBar()
    }
  }
}
`;

const PAGE = `webster 1.0

import design Ocean from "@webster/design/themes/ocean"

site {
  // @field intro.title "Site title"
  title: "My page"
  // @field intro.description "One-line description"
  description: "A page on WEBSTER"
  kind: page
  design: Ocean
}

page home "Home" {
  Section(fill: viewport, padding: $space.lg) {
    Stack(gap: $space.md, justify: center) {
      // @field intro.headline "Headline"
      Heading(level: 1) { "Hello" }
      // @field intro.bio "Introduction" multiline
      Text(variant: lead) { "Tell people what this page is about." }
    }
  }
  Section(padding: $space.lg) {
    Stack(gap: $space.md) {
      // @field composition.heading "Section heading"
      Heading(level: 2) { "Details" }
      // @field composition.body "Section text" multiline
      Text { "Add more information here." }
      // @field component.cta "Button label" prop=label
      Button(label: "Share", on tap: share site)
    }
  }
}
`;

export const SIMPLE_TEMPLATES: readonly SimpleTemplate[] = [
  { id: 'profile', title: 'Profile', description: 'Introduce yourself with a name, a short bio and an about page.', kind: 'profile', theme: 'sunset', source: PROFILE },
  { id: 'portfolio', title: 'Portfolio', description: 'Show selected projects as cards.', kind: 'portfolio', theme: 'paper', source: PORTFOLIO },
  { id: 'business', title: 'Business', description: 'A business card site with services and a contact form.', kind: 'business', theme: 'corporate', source: BUSINESS },
  { id: 'story', title: 'Story', description: 'A three-page story (ephemeral, 24 hours).', kind: 'story', theme: 'pastel', source: STORY },
  { id: 'page', title: 'Page', description: 'A simple one-page site.', kind: 'page', theme: 'ocean', source: PAGE },
];

export function getTemplate(id: string): SimpleTemplate | undefined {
  return SIMPLE_TEMPLATES.find((t) => t.id === id);
}

/** Fields of a template (for the creation form). */
export function templateFields(id: string): SimpleField[] {
  const t = getTemplate(id);
  if (!t) return [];
  return simpleFields(parse('main.wview', t.source).ast);
}

/**
 * Generate the site source of a template with the given field values (only fields present in `values` change).
 * Throws when a value cannot be written.
 */
export function buildFromTemplate(id: string, values: Readonly<Record<string, string>>): string {
  const t = getTemplate(id);
  if (!t) throw new Error(`unknown template ${id}`);
  let ast = parse('main.wview', t.source).ast;
  let source = t.source;
  for (const [key, value] of Object.entries(values)) {
    const field = simpleFields(ast).find((f) => f.key === key);
    if (!field || field.value === value) continue;
    const r = fieldEdit(field, value)(ast);
    if (!r.ok) throw new Error(r.error ?? `cannot set ${key}`);
    ast = r.ast;
    source = r.source;
  }
  // sanity: the result must still parse
  const lm = new LineMap(source);
  const d = finalizeDiagnostics(parse('main.wview', source).diagnostics, () => lm);
  if (d.some((x) => x.severity === 'error')) throw new Error('generated source does not parse');
  return source;
}
