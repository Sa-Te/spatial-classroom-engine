import type { ReactNode } from 'react';
import './learner.css';

// The shared learner shell (docs/TECHNICAL_DESIGN.md §19, P4V-tokens,
// P4V-goldens). It owns the learner.css import and the one main.learner-shell
// wrapper; the /player route never renders it, so the scoped element rules
// cannot reach the signed player goldens.

export interface LearnerShellProps {
  heading: ReactNode;
  children: ReactNode;
}

export function LearnerShell({ heading, children }: LearnerShellProps) {
  return (
    <main className="learner-shell">
      <header className="learner-shell__heading">{heading}</header>
      <div className="learner-shell__body">{children}</div>
    </main>
  );
}
