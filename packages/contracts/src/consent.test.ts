import type { ZodType } from 'zod';
import { describe, expect, it } from 'vitest';
import { AgeGateAcceptanceSchema, ConsentViewSchema } from './consent.js';

const consentViewExample = {
  subjectId: '6f1c0f7a-4e7b-4f3f-9f1a-2b3c4d5e6f70',
  purpose: 'age_gate',
  version: '1',
  grantedAt: '2026-12-16T10:00:00.000Z',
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

describe('AgeGateAcceptanceSchema', () => {
  it('accepts exactly the explicit literal true and nothing else', () => {
    const parsed = AgeGateAcceptanceSchema.parse({ ageGateAccepted: true });

    expect(parsed).toEqual({ ageGateAccepted: true });
  });

  it('rejects false, because declining is not accepting', () => {
    expect(AgeGateAcceptanceSchema.safeParse({ ageGateAccepted: false }).success).toBe(false);
  });

  it('rejects the string "true", because the gate is not satisfiable by a truthy value', () => {
    const payload = { ageGateAccepted: 'true' };

    expect(AgeGateAcceptanceSchema.safeParse(payload).success).toBe(false);
    expect(issuePaths(AgeGateAcceptanceSchema, payload)).toContain('ageGateAccepted');
  });

  it('rejects 1, because a number is not the literal boolean true', () => {
    const payload = { ageGateAccepted: 1 };

    expect(AgeGateAcceptanceSchema.safeParse(payload).success).toBe(false);
    expect(issuePaths(AgeGateAcceptanceSchema, payload)).toContain('ageGateAccepted');
  });

  it('rejects a missing ageGateAccepted key', () => {
    const payload = {};

    expect(AgeGateAcceptanceSchema.safeParse(payload).success).toBe(false);
    expect(issuePaths(AgeGateAcceptanceSchema, payload)).toContain('ageGateAccepted');
  });

  it('rejects an extra key beside the acceptance, because the body is strict', () => {
    const payload = { ageGateAccepted: true, extra: 1 };

    expect(AgeGateAcceptanceSchema.safeParse(payload).success).toBe(false);
    expect(unrecognizedKeys(AgeGateAcceptanceSchema, payload)).toContain('extra');
  });
});

describe('ConsentViewSchema', () => {
  it('parses an age_gate consent row unchanged', () => {
    const parsed = ConsentViewSchema.parse(consentViewExample);

    expect(parsed).toEqual(consentViewExample);
  });

  it('rejects a subjectId that is not a uuid', () => {
    const consent = { ...consentViewExample, subjectId: 'learner-1' };

    expect(ConsentViewSchema.safeParse(consent).success).toBe(false);
    expect(issuePaths(ConsentViewSchema, consent)).toContain('subjectId');
  });

  it('rejects a purpose other than age_gate', () => {
    const consent = { ...consentViewExample, purpose: 'marketing' };

    expect(ConsentViewSchema.safeParse(consent).success).toBe(false);
    expect(issuePaths(ConsentViewSchema, consent)).toContain('purpose');
  });

  it('rejects a version other than the literal "1"', () => {
    const consent = { ...consentViewExample, version: '2' };

    expect(ConsentViewSchema.safeParse(consent).success).toBe(false);
    expect(issuePaths(ConsentViewSchema, consent)).toContain('version');
  });

  it('rejects a grantedAt that is not ISO 8601', () => {
    const consent = { ...consentViewExample, grantedAt: '16 December 2026' };

    expect(ConsentViewSchema.safeParse(consent).success).toBe(false);
    expect(issuePaths(ConsentViewSchema, consent)).toContain('grantedAt');
  });

  it('rejects an unknown key, because the consent view is strict', () => {
    const consent = { ...consentViewExample, withdrawnAt: null };

    expect(ConsentViewSchema.safeParse(consent).success).toBe(false);
    expect(unrecognizedKeys(ConsentViewSchema, consent)).toContain('withdrawnAt');
  });
});
