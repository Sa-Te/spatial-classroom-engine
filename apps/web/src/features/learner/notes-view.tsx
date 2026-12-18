'use client';

import type { NoteView } from '@sce/contracts';
import { useState } from 'react';
import { generateNotes } from './learner-api';

// The notes view (docs/TECHNICAL_DESIGN.md §14, §19, P4-web-notes-*).
// Notes render from the validated structured payload as semantic DOM only: the
// stored renderedMarkdown goes into a pre verbatim and is never parsed as HTML.
// A source becomes an anchor only when its URL parses as http or https.

interface NotesError {
  readonly code: string | null;
  readonly message: string;
}

/** Only http and https URLs become anchors; javascript:, data: and the rest stay text. */
function isHttpUrl(rawUrl: string): boolean {
  try {
    const { protocol } = new URL(rawUrl);
    return protocol === 'http:' || protocol === 'https:';
  } catch {
    return false;
  }
}

export interface NoteDocumentProps {
  readonly note: NoteView;
}

/** The read-only structured render shared by the notes view and the share page. */
export function NoteDocument({ note }: NoteDocumentProps) {
  const { payload } = note;
  return (
    <article aria-label={`Note ${note.id}`}>
      <h3>{payload.title}</h3>
      <p>Topic: {payload.topic}</p>
      <p>Generated: {payload.generatedAt}</p>
      <ul aria-label="Sections">
        {payload.sections.map((section) => (
          <li key={section.heading}>
            <h4>{section.heading}</h4>
            <p>Claims: {section.claimIds.join(', ')}</p>
          </li>
        ))}
      </ul>
      <ul aria-label="Claims">
        {payload.claims.map((claim) => (
          <li key={claim.claimId}>
            <p>{claim.claimId}</p>
            <p>{claim.text}</p>
          </li>
        ))}
      </ul>
      <ul aria-label="Sources">
        {payload.sources.map((source) => (
          <li key={source.id}>
            <p>{source.title}</p>
            <p>{source.publisher}</p>
            {source.licence === undefined ? null : <p>Licence: {source.licence}</p>}
            {isHttpUrl(source.url) ? (
              <a href={source.url} rel="noopener noreferrer">
                {source.url}
              </a>
            ) : (
              <p>{source.url}</p>
            )}
          </li>
        ))}
      </ul>
      <pre>{note.renderedMarkdown}</pre>
    </article>
  );
}

export interface NotesViewProps {
  readonly sessionId: string;
}

export function NotesView({ sessionId }: NotesViewProps) {
  const [notes, setNotes] = useState<readonly NoteView[]>([]);
  const [error, setError] = useState<NotesError | null>(null);

  async function handleGenerate(): Promise<void> {
    const outcome = await generateNotes(sessionId);
    if (!outcome.ok) {
      setError({ code: outcome.code, message: outcome.message });
      return;
    }
    setError(null);
    setNotes((current) => [...current, outcome.note]);
  }

  return (
    <section aria-label="Notes">
      <h2>Notes</h2>
      <button type="button" onClick={handleGenerate}>
        Generate notes
      </button>

      {error !== null ? (
        <p role="alert">
          {error.code === null ? error.message : `${error.code}: ${error.message}`}
        </p>
      ) : null}

      {notes.map((note) => (
        <div key={note.id}>
          <NoteDocument note={note} />
          <a href={`/notes/${note.id}`}>Share this note</a>
        </div>
      ))}
    </section>
  );
}
