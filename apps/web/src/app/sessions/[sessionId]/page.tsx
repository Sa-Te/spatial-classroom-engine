import { Suspense } from 'react';
import { AskPanel } from '@/features/learner/ask-panel';
import { parseAtMs } from '@/features/learner/learner-api';

// The /sessions/[sessionId] route (docs/TECHNICAL_DESIGN.md §14, §19,
// P4-web-ask-route). This page is a thin server component: the panel is a
// client component, so nothing requests the questions endpoint during
// prerender (docs/GOTCHAS.md §3.5). The transcript is client state only
// (P4-web-ask-transcript).

interface SessionPageProps {
  params: Promise<{ sessionId: string }>;
  searchParams: Promise<{ atMs?: string | string[] }>;
}

async function SessionRoute({ params, searchParams }: SessionPageProps) {
  const { sessionId } = await params;
  const query = await searchParams;
  const atMs = parseAtMs(query.atMs);
  return <AskPanel sessionId={sessionId} atMs={atMs} />;
}

export default function SessionPage(props: SessionPageProps) {
  return (
    <main style={{ fontFamily: 'system-ui', padding: 48, maxWidth: 720 }}>
      <h1>Spatial Classroom Engine — ask about the lesson</h1>
      <Suspense fallback={<p>Loading the session…</p>}>
        <SessionRoute {...props} />
      </Suspense>
    </main>
  );
}
