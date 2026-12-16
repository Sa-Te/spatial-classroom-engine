import { describe, expect, it } from 'vitest';
import { issuePaths, unrecognizedKeys } from '../test-helpers.js';
import { SourceSchema } from './evidence.js';
import { NoteArtifactSchema } from './note.js';

const sourceExample = {
  id: 'source-1',
  url: 'https://example.org/seasons',
  title: 'Seasons and Earth’s tilt',
  publisher: 'Example Observatory',
  retrievedAt: '2026-12-15T09:00:00.000Z',
  excerpt: 'Earth’s axis is tilted 23.5 degrees from the orbital plane.',
  licence: 'CC BY 4.0',
};

const noteArtifactExample = {
  schemaVersion: 1,
  lessonId: '0f8fad5b-d9cb-469f-a165-70867728950e',
  lessonVersion: 1,
  evidencePacketId: '7c9e6679-7425-40de-944b-e07fc1f90ae7',
  generatedAt: '2026-12-16T10:00:00.000Z',
  title: 'Why the seasons happen',
  topic: 'Why do the seasons happen?',
  sections: [{ heading: 'Tilt, not distance', claimIds: ['claim-1'] }],
  claims: [{ claimId: 'claim-1', text: 'Seasons are caused by Earth’s axial tilt.' }],
  sources: [sourceExample],
};

describe('NoteArtifactSchema', () => {
  it('parses a grounded note payload unchanged, with sources in SourceSchema shape', () => {
    const parsed = NoteArtifactSchema.parse(noteArtifactExample);

    expect(parsed).toEqual(noteArtifactExample);
    expect(SourceSchema.parse(sourceExample)).toEqual(sourceExample);
  });

  it('rejects empty sections, because a note with nothing to read is not a note', () => {
    const note = { ...noteArtifactExample, sections: [] };

    expect(NoteArtifactSchema.safeParse(note).success).toBe(false);
    expect(issuePaths(NoteArtifactSchema, note)).toContain('sections');
  });

  it('rejects a section with an empty heading', () => {
    const note = {
      ...noteArtifactExample,
      sections: [{ heading: '', claimIds: ['claim-1'] }],
    };

    expect(NoteArtifactSchema.safeParse(note).success).toBe(false);
    expect(issuePaths(NoteArtifactSchema, note)).toContain('sections.0.heading');
  });

  it('rejects a section with an empty claimIds array, because a section cites something', () => {
    const note = {
      ...noteArtifactExample,
      sections: [{ heading: 'Tilt, not distance', claimIds: [] }],
    };

    expect(NoteArtifactSchema.safeParse(note).success).toBe(false);
    expect(issuePaths(NoteArtifactSchema, note)).toContain('sections.0.claimIds');
  });

  it('rejects an empty string inside a section claimIds array', () => {
    const note = {
      ...noteArtifactExample,
      sections: [{ heading: 'Tilt, not distance', claimIds: [''] }],
    };

    expect(NoteArtifactSchema.safeParse(note).success).toBe(false);
    expect(issuePaths(NoteArtifactSchema, note)).toContain('sections.0.claimIds.0');
  });

  it('rejects a claim with an empty claimId', () => {
    const note = {
      ...noteArtifactExample,
      claims: [{ claimId: '', text: 'Seasons are caused by Earth’s axial tilt.' }],
    };

    expect(NoteArtifactSchema.safeParse(note).success).toBe(false);
    expect(issuePaths(NoteArtifactSchema, note)).toContain('claims.0.claimId');
  });

  it('rejects a claim with empty text', () => {
    const note = {
      ...noteArtifactExample,
      claims: [{ claimId: 'claim-1', text: '' }],
    };

    expect(NoteArtifactSchema.safeParse(note).success).toBe(false);
    expect(issuePaths(NoteArtifactSchema, note)).toContain('claims.0.text');
  });

  it('rejects empty claims array', () => {
    const note = { ...noteArtifactExample, claims: [] };

    expect(NoteArtifactSchema.safeParse(note).success).toBe(false);
    expect(issuePaths(NoteArtifactSchema, note)).toContain('claims');
  });

  it('rejects an empty sources array, because every displayed claim traces to a source', () => {
    const note = { ...noteArtifactExample, sources: [] };

    expect(NoteArtifactSchema.safeParse(note).success).toBe(false);
    expect(issuePaths(NoteArtifactSchema, note)).toContain('sources');
  });

  it('rejects a note with the sources field missing', () => {
    const note: Record<string, unknown> = { ...noteArtifactExample };
    delete note.sources;

    expect(NoteArtifactSchema.safeParse(note).success).toBe(false);
    expect(issuePaths(NoteArtifactSchema, note)).toContain('sources');
  });

  it('rejects a source that violates SourceSchema, e.g. a non-URL url', () => {
    const note = {
      ...noteArtifactExample,
      sources: [{ ...sourceExample, url: 'not a url' }],
    };

    expect(NoteArtifactSchema.safeParse(note).success).toBe(false);
    expect(issuePaths(NoteArtifactSchema, note)).toContain('sources.0.url');
  });

  it('rejects a lessonId that is not a uuid', () => {
    const note = { ...noteArtifactExample, lessonId: 'lesson-1' };

    expect(NoteArtifactSchema.safeParse(note).success).toBe(false);
    expect(issuePaths(NoteArtifactSchema, note)).toContain('lessonId');
  });

  it('rejects an evidencePacketId that is not a uuid', () => {
    const note = { ...noteArtifactExample, evidencePacketId: 'packet-1' };

    expect(NoteArtifactSchema.safeParse(note).success).toBe(false);
    expect(issuePaths(NoteArtifactSchema, note)).toContain('evidencePacketId');
  });

  it('rejects lessonVersion 0, because lesson versions start at 1', () => {
    const note = { ...noteArtifactExample, lessonVersion: 0 };

    expect(NoteArtifactSchema.safeParse(note).success).toBe(false);
    expect(issuePaths(NoteArtifactSchema, note)).toContain('lessonVersion');
  });

  it('rejects a fractional lessonVersion', () => {
    const note = { ...noteArtifactExample, lessonVersion: 1.5 };

    expect(NoteArtifactSchema.safeParse(note).success).toBe(false);
    expect(issuePaths(NoteArtifactSchema, note)).toContain('lessonVersion');
  });

  it('rejects a generatedAt that is not ISO 8601', () => {
    const note = { ...noteArtifactExample, generatedAt: '16 December 2026' };

    expect(NoteArtifactSchema.safeParse(note).success).toBe(false);
    expect(issuePaths(NoteArtifactSchema, note)).toContain('generatedAt');
  });

  it('rejects an empty title', () => {
    const note = { ...noteArtifactExample, title: '' };

    expect(NoteArtifactSchema.safeParse(note).success).toBe(false);
    expect(issuePaths(NoteArtifactSchema, note)).toContain('title');
  });

  it('rejects an empty topic', () => {
    const note = { ...noteArtifactExample, topic: '' };

    expect(NoteArtifactSchema.safeParse(note).success).toBe(false);
    expect(issuePaths(NoteArtifactSchema, note)).toContain('topic');
  });

  it('rejects a schemaVersion other than the literal 1', () => {
    const note = { ...noteArtifactExample, schemaVersion: 2 };

    expect(NoteArtifactSchema.safeParse(note).success).toBe(false);
    expect(issuePaths(NoteArtifactSchema, note)).toContain('schemaVersion');
  });

  it('rejects rendered markdown on the payload, at top level', () => {
    const withMarkdown = { ...noteArtifactExample, markdown: '# Why the seasons happen' };

    expect(NoteArtifactSchema.safeParse(withMarkdown).success).toBe(false);
    expect(unrecognizedKeys(NoteArtifactSchema, withMarkdown)).toContain('markdown');

    const withRendered = { ...noteArtifactExample, renderedMarkdown: '# Why the seasons happen' };

    expect(NoteArtifactSchema.safeParse(withRendered).success).toBe(false);
    expect(unrecognizedKeys(NoteArtifactSchema, withRendered)).toContain('renderedMarkdown');
  });

  it('rejects an unknown key inside a section, because nested objects are strict', () => {
    const note = {
      ...noteArtifactExample,
      sections: [{ heading: 'Tilt, not distance', claimIds: ['claim-1'], body: 'prose' }],
    };

    expect(NoteArtifactSchema.safeParse(note).success).toBe(false);
    expect(issuePaths(NoteArtifactSchema, note)).toContain('sections.0');
    expect(unrecognizedKeys(NoteArtifactSchema, note)).toContain('body');
  });

  it('rejects an unknown key inside a claim, because nested objects are strict', () => {
    const note = {
      ...noteArtifactExample,
      claims: [{ claimId: 'claim-1', text: 'Seasons are caused by tilt.', markdown: '**tilt**' }],
    };

    expect(NoteArtifactSchema.safeParse(note).success).toBe(false);
    expect(issuePaths(NoteArtifactSchema, note)).toContain('claims.0');
    expect(unrecognizedKeys(NoteArtifactSchema, note)).toContain('markdown');
  });

  it('rejects an unknown key inside a source, because SourceSchema is strict', () => {
    const note = {
      ...noteArtifactExample,
      sources: [{ ...sourceExample, thumbnailUrl: 'https://example.org/t.png' }],
    };

    expect(NoteArtifactSchema.safeParse(note).success).toBe(false);
    expect(issuePaths(NoteArtifactSchema, note)).toContain('sources.0');
    expect(unrecognizedKeys(NoteArtifactSchema, note)).toContain('thumbnailUrl');
  });

  it('reuses SourceSchema from evidence.ts rather than restating the source shape', () => {
    // The array element is the exact exported schema object, not a copy: a
    // restated source shape would produce a different object and fail this.
    const sources = NoteArtifactSchema.shape.sources;

    expect(sources.element).toBe(SourceSchema);
  });
});
