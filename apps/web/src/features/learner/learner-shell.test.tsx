import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { LearnerShell } from './learner-shell';

// The shared learner shell (docs/TECHNICAL_DESIGN.md §19, P4V-tokens,
// P4V-a11y). It renders the one main.learner-shell wrapper, a heading area
// around the page's own h1 and the page content, and every learner page
// supplies its exact existing h1 text.

describe('LearnerShell', () => {
  it('renders a single learner-shell main with the h1 heading area and its children', () => {
    const { container } = render(
      <LearnerShell heading={<h1>Spatial Classroom Engine — shared note</h1>}>
        <p>Child content</p>
      </LearnerShell>,
    );

    const main = container.querySelector('main');
    expect(main).not.toBeNull();
    expect(main?.className).toBe('learner-shell');
    expect(container.querySelectorAll('main')).toHaveLength(1);

    const heading = screen.getByRole('heading', {
      level: 1,
      name: 'Spatial Classroom Engine — shared note',
    });
    expect(heading.tagName).toBe('H1');
    expect(main?.querySelector('header')?.contains(heading)).toBe(true);

    const child = screen.getByText('Child content');
    expect(child.tagName).toBe('P');
    expect(main?.contains(child)).toBe(true);
  });

  it('keeps page content outside the heading header so headings stay in order', () => {
    const { container } = render(
      <LearnerShell heading={<h1>Page title</h1>}>
        <section>
          <h2>Section</h2>
        </section>
      </LearnerShell>,
    );

    expect(
      Array.from(container.querySelectorAll('h1, h2')).map((heading) => heading.tagName),
    ).toEqual(['H1', 'H2']);
    expect(container.querySelector('header h1')).not.toBeNull();
    expect(container.querySelector('header h2')).toBeNull();
  });

  it('never invents a heading when the heading slot is empty', () => {
    const { container } = render(
      <LearnerShell heading={null}>
        <p>Body only</p>
      </LearnerShell>,
    );

    expect(container.querySelector('main.learner-shell')).not.toBeNull();
    expect(container.querySelector('h1')).toBeNull();
  });
});

const LEARNER_PAGES = [
  { path: 'src/app/start/page.tsx', title: 'Spatial Classroom Engine — start a lesson' },
  {
    path: 'src/app/sessions/[sessionId]/page.tsx',
    title: 'Spatial Classroom Engine — ask about the lesson',
  },
  { path: 'src/app/notes/[noteId]/page.tsx', title: 'Spatial Classroom Engine — shared note' },
] as const;

function shellWrapViolations(source: string, title: string): string[] {
  const violations: string[] = [];
  if (!source.includes("from '@/features/learner/learner-shell'")) {
    violations.push('missing LearnerShell import');
  }
  if (!source.includes('<LearnerShell')) {
    violations.push('missing LearnerShell element');
  }
  if (!source.includes(`<h1>${title}</h1>`)) {
    violations.push('missing exact h1');
  }
  if (source.includes('<main')) {
    violations.push('keeps a bare main element');
  }
  if (source.includes('style={{')) {
    violations.push('inline main style remains');
  }
  return violations;
}

describe('learner page shell wrapping', () => {
  it('flags a page that keeps an inline-styled main without the shell', () => {
    const planted = '<main style={{ padding: 48 }}><h1>Title</h1></main>';
    expect(shellWrapViolations(planted, 'Title')).toEqual([
      'missing LearnerShell import',
      'missing LearnerShell element',
      'keeps a bare main element',
      'inline main style remains',
    ]);
  });

  it('wraps all three learner pages in LearnerShell with their exact existing h1 text', () => {
    for (const page of LEARNER_PAGES) {
      const source = readFileSync(join(process.cwd(), page.path), 'utf8');
      expect(source.length, `${page.path} read as empty`).toBeGreaterThan(0);
      expect(shellWrapViolations(source, page.title), page.path).toEqual([]);
    }
  });
});
