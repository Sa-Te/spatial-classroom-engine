import type { ZodType } from 'zod';
import { describe, expect, it } from 'vitest';
import { REGISTER_AGE_BAND, TeacherViewSchema } from './teacher.js';

// A view in the shape of docs/TECHNICAL_DESIGN.md §13's `teachers` row, with
// concrete values. Declared here rather than read back from the schema so a
// missing field is visible in the fixture.
const teacherViewExample = {
  id: 'teacher.maya',
  displayName: 'Maya',
  archetype: 'warm Socratic explainer',
  voiceId: 'voice.maya',
  registerByAge: { '16+': 'Warm, questioning register for the 16+ audience.' },
  style: 'Socratic, concrete questions',
  avatarRef: 'avatars/teacher-maya.glb',
};

function issuePaths(schema: ZodType, payload: unknown): string[] {
  const result = schema.safeParse(payload);
  return result.success ? [] : result.error.issues.map((issue) => issue.path.join('.'));
}

function unrecognizedKeys(schema: ZodType, payload: unknown): string[] {
  const result = schema.safeParse(payload);
  return result.success
    ? []
    : result.error.issues.flatMap((issue) =>
        issue.code === 'unrecognized_keys' ? issue.keys : [],
      );
}

describe('TeacherViewSchema', () => {
  it('parses a §13 teacher view for the closed 16+ band unchanged', () => {
    const parsed = TeacherViewSchema.parse(teacherViewExample);

    expect(parsed).toEqual(teacherViewExample);
    expect(Object.keys(parsed.registerByAge)).toEqual([REGISTER_AGE_BAND]);
  });

  it('rejects an unknown outer key, because the persona view is strict', () => {
    const teacher = { ...teacherViewExample, tone: 'unplanned' };

    expect(TeacherViewSchema.safeParse(teacher).success).toBe(false);
    expect(unrecognizedKeys(TeacherViewSchema, teacher)).toContain('tone');
  });

  it('rejects a view missing any required persona field', () => {
    const requiredFields = [
      'id',
      'displayName',
      'archetype',
      'voiceId',
      'registerByAge',
      'style',
      'avatarRef',
    ] as const;

    for (const field of requiredFields) {
      const teacher: Record<string, unknown> = { ...teacherViewExample };
      delete teacher[field];

      expect(TeacherViewSchema.safeParse(teacher).success, `missing ${field}`).toBe(false);
      expect(issuePaths(TeacherViewSchema, teacher), `missing ${field}`).toContain(field);
    }
  });

  it('rejects an empty required string, because a blank value is not a field', () => {
    const teacher = { ...teacherViewExample, displayName: '' };

    expect(TeacherViewSchema.safeParse(teacher).success).toBe(false);
    expect(issuePaths(TeacherViewSchema, teacher)).toContain('displayName');
  });

  it('rejects a register keyed by a band outside the closed 16+ set', () => {
    const teacher = { ...teacherViewExample, registerByAge: { '18+': 'Adult register.' } };

    expect(TeacherViewSchema.safeParse(teacher).success).toBe(false);
    expect(issuePaths(TeacherViewSchema, teacher)).toContain('registerByAge');
  });

  it('rejects a register missing the closed 16+ band', () => {
    const teacher = { ...teacherViewExample, registerByAge: {} };

    expect(TeacherViewSchema.safeParse(teacher).success).toBe(false);
    expect(issuePaths(TeacherViewSchema, teacher)).toContain('registerByAge.16+');
  });

  it('rejects an extra key beside the 16+ band, because registerByAge is strict', () => {
    const teacher = {
      ...teacherViewExample,
      registerByAge: {
        '16+': 'Warm, questioning register for the 16+ audience.',
        '18+': 'Adult register.',
      },
    };

    expect(TeacherViewSchema.safeParse(teacher).success).toBe(false);
    expect(unrecognizedKeys(TeacherViewSchema, teacher)).toContain('18+');
  });
});
