'use client';

import type { NoteView } from '@sce/contracts';
import { useEffect, useState } from 'react';
import { NoteDocument } from './notes-view';
import { getNote } from './learner-api';
import styles from './note-share.module.css';

// The shared note read (docs/TECHNICAL_DESIGN.md §14, §19, P4-web-share-route).
// The note id is a bearer capability (P4-notes-capability): no access control
// and no session check exist on this read. The GET runs after mount only, so
// nothing fetches during prerender (docs/GOTCHAS.md §3.5).

interface ShareError {
  readonly code: string | null;
  readonly message: string;
}

export interface NoteShareProps {
  readonly noteId: string;
}

export function NoteShare({ noteId }: NoteShareProps) {
  const [note, setNote] = useState<NoteView | null>(null);
  const [error, setError] = useState<ShareError | null>(null);

  useEffect(() => {
    let cancelled = false;
    async function load(): Promise<void> {
      const outcome = await getNote(noteId);
      if (cancelled) {
        return;
      }
      if (outcome.ok) {
        setNote(outcome.note);
      } else {
        setError({ code: outcome.code, message: outcome.message });
      }
    }
    void load();
    return () => {
      cancelled = true;
    };
  }, [noteId]);

  return (
    <section aria-label="Shared note" className={styles.share}>
      <h2>Shared note</h2>
      {error !== null ? (
        <p role="alert" className={styles.alert}>
          {error.code === null ? error.message : `${error.code}: ${error.message}`}
        </p>
      ) : note === null ? (
        <p className={styles.loading}>Loading the shared note…</p>
      ) : (
        <NoteDocument note={note} />
      )}
    </section>
  );
}
