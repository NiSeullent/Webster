import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const here = dirname(fileURLToPath(import.meta.url));
export const repoRoot = join(here, '..', '..', '..');
export const wirFixtures = join(repoRoot, 'packages', 'wir', 'fixtures');

export function readFixtureSources(name: string): Record<string, string> {
  const dir = join(wirFixtures, 'sources', name);
  const out: Record<string, string> = {};
  for (const f of readdirSync(dir)) out[f] = readFileSync(join(dir, f), 'utf8');
  return out;
}

/** The Sunset design of design.md §4.1. */
export const SUNSET = `webster 1.0

design Sunset extends base {
  color { primary: #FF5A36, onPrimary: #FFFFFF, surface: #FFF8F2, onSurface: #1C1B1A,
          muted: #8A817C, accent: $color.primary }
  space { xs: 4px, sm: 8px, md: 16px, lg: 24px, xl: 40px }
  radius { sm: 6px, md: 14px, full: 999px }
  font { body: "Inter", display: "Fraunces" }
  type { body: { family: $font.body, size: 16px, weight: 400, line: 1.5 },
         h1:   { family: $font.display, size: 40px, weight: 700, line: 1.1 } }
  shadow { card: { x: 0px, y: 4px, blur: 20px, spread: 0px, color: #00000014 } }
  motion { fast: 120ms, base: 220ms, slow: 400ms }
  mode dark { color { surface: #121110, onSurface: #F4EEE9 } }
}
`;

/** language.md Appendix A. */
export const BRIEF_MAIN = `webster 1.0

import { ProjectCard } from "./cards.wcomp"
import design Sunset from "./sunset.wdesign"

site {
  title: "Jane Doe — Product Designer"
  description: "Seoul-based designer"
  kind: portfolio
  design: Sunset
}

type Project = { title: string, year: int, cover: image, link: url? }

const projects: list<Project> = [
  { title: "Wave", year: 2025, cover: asset("wave.jpg"), link: none },
]

state {
  liked: bool = false
  filter: string = "all"
}

page home "Home" {
  Section(fill: viewport, background: $color.surface) {
    Stack(gap: $space.md, align: center, justify: center) {
      Avatar(src: asset("me.jpg"), size: xl, alt: "Jane")
      Heading(level: 1) { "Jane Doe" }
      Text(variant: lead) { "Designing calm software · {len(projects)} projects" }
      Row(gap: $space.sm) {
        FollowButton()
        ShareButton(target: site)
        Button(label: liked ? "Liked" : "Like", on tap: toggle liked)
      }
    }
  }
  Section {
    Grid(columns: 2, gap: $space.sm) {
      for p in projects key p.title {
        ProjectCard(project: p)
      }
    }
    if liked { Badge(tone: success) { "Thanks!" } }
  }
}
`;

export const BRIEF_CARDS = `webster 1.0

type Project = { title: string, year: int, cover: image, link: url? }

component ProjectCard(project: Project, compact: bool = false) {
  event select(title: string)

  Card(radius: $radius.md, shadow: $shadow.card, label: project.title, on tap: emit select(project.title)) {
    Image(src: project.cover, alt: project.title, ratio: 1.5)
    Heading(level: 3) { project.title }
    if !compact { Text(variant: caption) { "{project.year}" } }
    if project.link != none { Link(href: project.link ?? "https://webster.example") { "Open" } }
  }
}
`;

export const BRIEF_PROJECT = {
  'main.wview': BRIEF_MAIN,
  'cards.wcomp': BRIEF_CARDS,
  'sunset.wdesign': SUNSET,
};
