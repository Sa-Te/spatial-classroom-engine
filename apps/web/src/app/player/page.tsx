import { Suspense } from 'react';
import { PlayerSurface } from '@/features/player/player-surface';
import styles from './player.module.css';

// The /player route mounts the T16 reference lesson from local fixture files
// (docs/TECHNICAL_DESIGN.md §19). It reads no database and makes no network
// request; `?at=<ms>` freezes the world at that instant on a ManualClock, and
// no query keeps live playback as the default (`P3-instant-mode`).

export const instant = false;

interface PlayerPageProps {
  searchParams: Promise<{ at?: string | string[] }>;
}

async function PlayerRoute({ searchParams }: PlayerPageProps) {
  const params = await searchParams;
  const rawAt = Array.isArray(params.at) ? params.at[0] : params.at;

  // The server page passes the raw query value; the client surface parses it,
  // so no export of the `'use client'` module is called from the server.
  return <PlayerSurface at={rawAt} />;
}

export default function PlayerPage({ searchParams }: PlayerPageProps) {
  return (
    <main className={styles.page}>
      <header className={styles.header}>
        <h1>Spatial Classroom Engine — player</h1>
      </header>
      <Suspense fallback={<p className={styles.fallback}>Loading the reference lesson…</p>}>
        <PlayerRoute searchParams={searchParams} />
      </Suspense>
    </main>
  );
}
