import { Suspense } from 'react';
import { parseAtMs } from '@/features/learner/learner-api';
import { LearnerShell } from '@/features/learner/learner-shell';
import { SessionWrapper } from '@/features/learner/session-wrapper';
import styles from '@/features/learner/session.module.css';

// The /sessions/[sessionId] route (docs/TECHNICAL_DESIGN.md §14, §19,
// P4-web-ask-route, P4-web-notes-route, P4-mod-controls, P6W-build-panel-mount,
// T85). This page is a thin server component: the four lesson states, the
// stored player, the live atMs and the moderation clock live in the client
// SessionWrapper, so nothing requests any endpoint during prerender
// (docs/GOTCHAS.md §3.5). The ?atMs= query is parsed here and passed as the
// player's global resume instant (P6W-resume-identity).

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
      <SessionWrapper sessionId={sessionId} atMs={atMs} />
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
