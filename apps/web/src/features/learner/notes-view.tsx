'use client';

import type { NoteView } from '@sce/contracts';
import { useState } from 'react';
import { generateNotes } from './learner-api';
import noteStyles from './note-document.module.css';
import styles from './session.module.css';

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
    <article className={noteStyles.document} aria-label={`Note ${note.id}`}>
      <h3 className={noteStyles.title}>{payload.title}</h3>
      <p className={noteStyles.meta}>Topic: {payload.topic}</p>
      <p className={noteStyles.meta}>Generated: {payload.generatedAt}</p>
      <ul className={noteStyles.list} aria-label="Sections">
        {payload.sections.map((section) => (
          <li key={section.heading} className={noteStyles.item}>
            <h4 className={noteStyles.sectionHeading}>{section.heading}</h4>
            <p className={noteStyles.claimText}>Claims: {section.claimIds.join(', ')}</p>
          </li>
        ))}
      </ul>
      <ul className={noteStyles.list} aria-label="Claims">
        {payload.claims.map((claim) => (
          <li key={claim.claimId} className={noteStyles.item}>
            <p className={noteStyles.claimId}>{claim.claimId}</p>
            <p className={noteStyles.claimText}>{claim.text}</p>
          </li>
        ))}
      </ul>
      <ul className={noteStyles.list} aria-label="Sources">
        {payload.sources.map((source) => (
          <li key={source.id} className={noteStyles.item}>
            <p className={noteStyles.sourceTitle}>{source.title}</p>
            <p className={noteStyles.meta}>{source.publisher}</p>
            {source.licence === undefined ? null : (
              <p className={noteStyles.meta}>Licence: {source.licence}</p>
            )}
            {isHttpUrl(source.url) ? (
              <a className={noteStyles.sourceUrl} href={source.url} rel="noopener noreferrer">
                {source.url}
              </a>
            ) : (
              <p className={noteStyles.sourceText}>{source.url}</p>
            )}
          </li>
        ))}
      </ul>
      <pre className={noteStyles.markdown}>{note.renderedMarkdown}</pre>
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
    <section aria-label="Notes" className={styles.panel}>
      <h2>Notes</h2>
      <button className={styles.submit} type="button" onClick={handleGenerate}>
        Generate notes
      </button>

      {error !== null ? (
        <p className={styles.alert} role="alert">
          {error.code === null ? error.message : `${error.code}: ${error.message}`}
        </p>
      ) : null}

      {notes.map((note) => (
        <div key={note.id} className={styles.noteBlock}>
          <NoteDocument note={note} />
          <a className={styles.link} href={`/notes/${note.id}`}>
            Share this note
          </a>
        </div>
      ))}
    </section>
  );
}
