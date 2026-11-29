/**
 * The WEBSTER "W" mark as a graphic, not a text glyph. A text "W" inside the brand link made its visible text
 * ("W" + "WEBSTER", or just "W" where the word is hidden on the icon rail) disagree with the link's accessible name
 * (axe `label-content-name-mismatch`, WCAG 2.5.3; ADR-0838). The surrounding element sizes and colors it.
 */
export function BrandMark({ className }: { className?: string }) {
  return (
    <span className={className} aria-hidden="true">
      <svg viewBox="0 0 24 24" width="62%" height="62%" fill="none" stroke="currentColor" strokeWidth={3} strokeLinecap="round" strokeLinejoin="round" focusable="false">
        <path d="M3 5.5 7.2 18.5 12 8.5l4.8 10L21 5.5" />
      </svg>
    </span>
  );
}
