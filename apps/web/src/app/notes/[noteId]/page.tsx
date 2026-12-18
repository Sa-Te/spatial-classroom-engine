import { Suspense } from 'react';
import { NoteShare } from '@/features/learner/note-share';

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
    <main style={{ fontFamily: 'system-ui', padding: 48, maxWidth: 720 }}>
      <h1>Spatial Classroom Engine — shared note</h1>
      <Suspense fallback={<p>Loading the shared note…</p>}>
        <NoteRoute {...props} />
      </Suspense>
    </main>
  );
}
