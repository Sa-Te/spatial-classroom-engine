import { Suspense } from 'react';
import { AskPanel } from '@/features/learner/ask-panel';
import { BuildPanel } from '@/features/learner/build-panel';
import { parseAtMs } from '@/features/learner/learner-api';
import { LearnerShell } from '@/features/learner/learner-shell';
import { ModerationControls } from '@/features/learner/moderation-controls';
import { NotesView } from '@/features/learner/notes-view';
import styles from '@/features/learner/session.module.css';

// The /sessions/[sessionId] route (docs/TECHNICAL_DESIGN.md §14, §19,
// P4-web-ask-route, P4-web-notes-route, P4-mod-controls, P6W-build-panel-mount).
// This page is a thin server component: the learner panels are client
// components, so nothing requests the questions, notes, signals or lesson
// endpoints during prerender (docs/GOTCHAS.md §3.5). The transcript is client
// state only (P4-web-ask-transcript). Pause/Resume callbacks have no player to
// wire on this page (P4-mod-pause-proof); the callbacks are optional and the
// harness proves the clock stop.

interface SessionPageProps {
  params: Promise<{ sessionId: string }>;
  searchParams: Promise<{ atMs?: string | string[] }>;
}

async function SessionRoute({ params, searchParams }: SessionPageProps) {
  const { sessionId } = await params;
  const query = await searchParams;
  const atMs = parseAtMs(query.atMs);
  return (
    <div className={styles.layout}>
      <AskPanel sessionId={sessionId} atMs={atMs} />
      <NotesView sessionId={sessionId} />
      <ModerationControls sessionId={sessionId} />
      <BuildPanel sessionId={sessionId} />
    </div>
  );
}

export default function SessionPage(props: SessionPageProps) {
  return (
    <LearnerShell heading={<h1>Spatial Classroom Engine — ask about the lesson</h1>}>
      <Suspense fallback={<p>Loading the session…</p>}>
        <SessionRoute {...props} />
      </Suspense>
    </LearnerShell>
  );
}
