import { Suspense } from 'react';
import { LearnerShell } from '@/features/learner/learner-shell';
import { NoteShare } from '@/features/learner/note-share';
import styles from '@/features/learner/note-share.module.css';

// The /notes/[noteId] route (docs/TECHNICAL_DESIGN.md §14, §19,
// P4-web-share-route). This page is a thin server component with no fetch: the
// share view is a client component that reads the note endpoint after mount,
// so nothing requests the note during prerender (docs/GOTCHAS.md §3.5).
// The note id is a bearer capability (P4-notes-capability).

interface NotePageProps {
  params: Promise<{ noteId: string }>;
}

async function NoteRoute({ params }: NotePageProps) {
  const { noteId } = await params;
  return <NoteShare noteId={noteId} />;
}

export default function NotePage(props: NotePageProps) {
  return (
    <LearnerShell heading={<h1>Spatial Classroom Engine — shared note</h1>}>
      <Suspense fallback={<p className={styles.loading}>Loading the shared note…</p>}>
        <NoteRoute {...props} />
      </Suspense>
    </LearnerShell>
  );
}
