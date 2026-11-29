/**
 * Three multi-page sites published through the real API in the full-stack E2E suite (edit → compile → publish).
 * Page 1 of each is taller than any viewport (internal scroll before paging).
 */
function notes(prefix: string, n: number): string {
  const rows: string[] = [];
  for (let i = 1; i <= n; i++) {
    rows.push(`  { id: ${i}, title: "${prefix} ${i}", body: "Notes from the road, part ${i}. The light changes every few minutes near the water, and the town slows down as the tide comes in." },`);
  }
  return rows.join('\n');
}

function site(opts: { title: string; description: string; theme: string; design: string; first: string; pages: Array<{ id: string; title: string; heading: string; count: number }> }): string {
  const [p0, ...rest] = opts.pages;
  return `webster 1.0

import design ${opts.design} from "@webster/design/themes/${opts.theme}"

site {
  title: "${opts.title}"
  description: "${opts.description}"
  kind: page
  lang: "en"
  design: ${opts.design}
}

type Note = { id: int, title: string, body: string }

const notes: list<Note> = [
${notes(opts.first, 14)}
]

page ${p0!.id} "${p0!.title}" {
  Section(fill: viewport, padding: $space.lg) {
    Stack(gap: $space.md) {
      Heading(level: 1) { "${p0!.heading}" }
      Text(variant: lead) { "${opts.description}" }
      for n in notes key n.id {
        Card {
          Heading(level: 2) { n.title }
          Text { n.body }
        }
      }
      ShareButton(target: site)
    }
  }
}
${rest
  .map(
    (p) => `
page ${p.id} "${p.title}" {
  Section(fill: viewport, padding: $space.lg) {
    Stack(gap: $space.md) {
      Heading(level: 1) { "${p.heading}" }
      for n in notes key n.id {
        if n.id <= ${p.count} {
          Text { n.body }
        }
      }
    }
  }
}
`,
  )
  .join('')}`;
}

export const SITES = [
  {
    slug: 'sunset-journal',
    files: {
      'main.wview': site({
        title: 'Sunset Journal',
        description: 'Travel notes from the coast',
        theme: 'sunset',
        design: 'Sunset',
        first: 'Day',
        pages: [
          { id: 'home', title: 'Home', heading: 'Sunset Journal', count: 0 },
          { id: 'photos', title: 'Photos', heading: 'Photos from the pier', count: 6 },
          { id: 'contact', title: 'Contact', heading: 'Say hello', count: 1 },
        ],
      }),
    },
  },
  {
    slug: 'neon-nights',
    files: {
      'main.wview': site({
        title: 'Neon Nights',
        description: 'A club night in three rooms',
        theme: 'neon',
        design: 'Neon',
        first: 'Set',
        pages: [
          { id: 'intro', title: 'Intro', heading: 'Neon Nights', count: 0 },
          { id: 'lineup', title: 'Line-up', heading: 'Line-up', count: 4 },
        ],
      }),
    },
  },
  {
    slug: 'forest-notes',
    files: {
      'main.wview': site({
        title: 'Forest Notes',
        description: 'Field notes from the north woods',
        theme: 'forest',
        design: 'Forest',
        first: 'Trail',
        pages: [
          { id: 'start', title: 'Start', heading: 'Forest Notes', count: 0 },
          { id: 'trails', title: 'Trails', heading: 'Trails', count: 3 },
        ],
      }),
    },
  },
] as const;
