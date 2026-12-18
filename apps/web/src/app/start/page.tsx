import { LearnerEntry } from '@/features/learner/learner-entry';
import styles from '@/features/learner/learner-entry.module.css';
import { LearnerShell } from '@/features/learner/learner-shell';

// The /start route (docs/TECHNICAL_DESIGN.md §14, P4-entry-route). This page is
// a server component with no fetch: the form is LearnerEntry, a client component
// (its directive is in features/learner/learner-entry.tsx), so nothing requests
// the API during prerender (docs/GOTCHAS.md §3.5).

export default function StartPage() {
  return (
    <LearnerShell heading={<h1>Spatial Classroom Engine — start a lesson</h1>}>
      <p className={styles.intro}>
        Pick a topic and an audience; the 16+ gate is required to begin.
      </p>
      <LearnerEntry />
    </LearnerShell>
  );
}
