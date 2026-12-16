import { describe, expect, it } from 'vitest';
import { issuePaths, unrecognizedKeys } from '../test-helpers.js';
import { TutorAnswerSchema, TutorQuestionSchema } from './tutor.js';

const tutorQuestionExample = {
  text: 'Why is it warmer in summer?',
  atMs: 12000,
};

const tutorAnswerExample = {
  id: '6f1c0f7a-4e7b-4f3f-9f1a-2b3c4d5e6f70',
  answer: 'Summer is warmer because the same sunlight is spread over less ground.',
  groundedClaimIds: ['claim-1'],
  resume: { atMs: 12400 },
};

describe('TutorQuestionSchema', () => {
  it('parses a learner question with its integer millisecond offset unchanged', () => {
    const parsed = TutorQuestionSchema.parse(tutorQuestionExample);

    expect(parsed).toEqual(tutorQuestionExample);
  });

  it('accepts a question at the start of the lesson, atMs = 0', () => {
    const parsed = TutorQuestionSchema.parse({ ...tutorQuestionExample, atMs: 0 });

    expect(parsed.atMs).toBe(0);
  });

  it('rejects empty text, because a blank question is not a question', () => {
    const question = { ...tutorQuestionExample, text: '' };

    expect(TutorQuestionSchema.safeParse(question).success).toBe(false);
    expect(issuePaths(TutorQuestionSchema, question)).toContain('text');
  });

  it('rejects a negative atMs', () => {
    const question = { ...tutorQuestionExample, atMs: -1 };

    expect(TutorQuestionSchema.safeParse(question).success).toBe(false);
    expect(issuePaths(TutorQuestionSchema, question)).toContain('atMs');
  });

  it('rejects a fractional atMs, because ms offsets are integers', () => {
    const question = { ...tutorQuestionExample, atMs: 10.5 };

    expect(TutorQuestionSchema.safeParse(question).success).toBe(false);
    expect(issuePaths(TutorQuestionSchema, question)).toContain('atMs');
  });

  it('rejects a missing text field', () => {
    const question: Record<string, unknown> = { ...tutorQuestionExample };
    delete question.text;

    expect(TutorQuestionSchema.safeParse(question).success).toBe(false);
    expect(issuePaths(TutorQuestionSchema, question)).toContain('text');
  });

  it('rejects an unknown key, because the question is strict', () => {
    const question = { ...tutorQuestionExample, transcript: 'extra' };

    expect(TutorQuestionSchema.safeParse(question).success).toBe(false);
    expect(unrecognizedKeys(TutorQuestionSchema, question)).toContain('transcript');
  });
});

describe('TutorAnswerSchema', () => {
  it('parses a grounded answer with its resume offset unchanged', () => {
    const parsed = TutorAnswerSchema.parse(tutorAnswerExample);

    expect(parsed).toEqual(tutorAnswerExample);
  });

  it('has no resume upper bound in the schema, because a schema cannot know lesson duration', () => {
    const parsed = TutorAnswerSchema.parse({
      ...tutorAnswerExample,
      resume: { atMs: 24 * 60 * 60 * 1000 },
    });

    expect(parsed.resume.atMs).toBe(24 * 60 * 60 * 1000);
  });

  it('rejects an empty answer', () => {
    const answer = { ...tutorAnswerExample, answer: '' };

    expect(TutorAnswerSchema.safeParse(answer).success).toBe(false);
    expect(issuePaths(TutorAnswerSchema, answer)).toContain('answer');
  });

  it('rejects an empty groundedClaimIds array, because every answer is grounded', () => {
    const answer = { ...tutorAnswerExample, groundedClaimIds: [] };

    expect(TutorAnswerSchema.safeParse(answer).success).toBe(false);
    expect(issuePaths(TutorAnswerSchema, answer)).toContain('groundedClaimIds');
  });

  it('rejects an empty string inside groundedClaimIds', () => {
    const answer = { ...tutorAnswerExample, groundedClaimIds: ['claim-1', ''] };

    expect(TutorAnswerSchema.safeParse(answer).success).toBe(false);
    expect(issuePaths(TutorAnswerSchema, answer)).toContain('groundedClaimIds.1');
  });

  it('rejects a missing resume, because an answer cannot leave the player nowhere to go', () => {
    const answer: Record<string, unknown> = { ...tutorAnswerExample };
    delete answer.resume;

    expect(TutorAnswerSchema.safeParse(answer).success).toBe(false);
    expect(issuePaths(TutorAnswerSchema, answer)).toContain('resume');
  });

  it('rejects a fractional resume atMs', () => {
    const answer = { ...tutorAnswerExample, resume: { atMs: 12400.5 } };

    expect(TutorAnswerSchema.safeParse(answer).success).toBe(false);
    expect(issuePaths(TutorAnswerSchema, answer)).toContain('resume.atMs');
  });

  it('rejects a negative resume atMs', () => {
    const answer = { ...tutorAnswerExample, resume: { atMs: -1 } };

    expect(TutorAnswerSchema.safeParse(answer).success).toBe(false);
    expect(issuePaths(TutorAnswerSchema, answer)).toContain('resume.atMs');
  });

  it('rejects an unknown key on the answer, because it is strict', () => {
    const answer = { ...tutorAnswerExample, checkedAtMs: 1 };

    expect(TutorAnswerSchema.safeParse(answer).success).toBe(false);
    expect(unrecognizedKeys(TutorAnswerSchema, answer)).toContain('checkedAtMs');
  });

  it('rejects an unknown key inside resume, because resume is strict too', () => {
    const answer = { ...tutorAnswerExample, resume: { atMs: 12400, paused: true } };

    expect(TutorAnswerSchema.safeParse(answer).success).toBe(false);
    expect(issuePaths(TutorAnswerSchema, answer)).toContain('resume');
    expect(unrecognizedKeys(TutorAnswerSchema, answer)).toContain('paused');
  });

  it('rejects an id that is not a uuid, because it names the tutor_answers row', () => {
    const answer = { ...tutorAnswerExample, id: 'answer-1' };

    expect(TutorAnswerSchema.safeParse(answer).success).toBe(false);
    expect(issuePaths(TutorAnswerSchema, answer)).toContain('id');
  });
});
