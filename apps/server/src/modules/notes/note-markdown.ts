import type { NoteArtifact } from '@sce/contracts';

// Derived, never stored in notes.payload (T40): model text is untrusted, so
// every field is escaped here, the only place it reaches a browser parser.

const ESCAPES: Readonly<Record<string, string>> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
  '\\': '&#92;',
  '`': '&#96;',
  '*': '&#42;',
  _: '&#95;',
  '[': '&#91;',
  ']': '&#93;',
  '(': '&#40;',
  ')': '&#41;',
  '#': '&#35;',
  '|': '&#124;',
};

/** Escapes HTML/Markdown control characters and collapses line breaks, so model text cannot form blocks or links. */
function escapeText(value: string): string {
  return value
    .replace(/\r\n|\r|\n/g, ' ')
    .replace(/[&<>"'\\`*_\[\]()#|]/g, (character) => ESCAPES[character] ?? character);
}

/** Only an explicit http(s) target with no delimiter-breaking characters is a link. */
function isSafeHttpUrl(url: string): boolean {
  return /^https?:\/\/[A-Za-z0-9\-._~:/?#@!$&*+,;=%]+$/i.test(url);
}

function sourceLine(source: NoteArtifact['sources'][number]): string {
  if (isSafeHttpUrl(source.url)) {
    return `- [${escapeText(source.title)}](${source.url}) — ${escapeText(source.publisher)}`;
  }
  return `- ${escapeText(source.title)} — ${escapeText(source.url)} — ${escapeText(source.publisher)}`;
}

/** Renders a structured note as deterministic Markdown; pure, no I/O or clock. */
export function renderNoteMarkdown(note: NoteArtifact): string {
  const claimsById = new Map<string, string>();
  for (const claim of note.claims) {
    claimsById.set(claim.claimId, claim.text);
  }

  const blocks: string[] = [
    `# ${escapeText(note.title)}`,
    `Topic: ${escapeText(note.topic)}`,
    `Generated at: ${escapeText(note.generatedAt)}`,
  ];

  for (const section of note.sections) {
    const bullets = section.claimIds.map((claimId) => {
      const claimText = claimsById.get(claimId);
      if (claimText === undefined) {
        return `- ${escapeText(claimId)}`;
      }
      return `- ${escapeText(claimText)} (${escapeText(claimId)})`;
    });
    blocks.push(`## ${escapeText(section.heading)}\n\n${bullets.join('\n')}`);
  }

  const sourceLines = note.sources.map(sourceLine);
  blocks.push(`## Sources\n\n${sourceLines.join('\n')}`);

  return `${blocks.join('\n\n')}\n`;
}
