import { eq } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  EvidencePacketSchema,
  type EvidencePacket,
  type TopicRef,
  type ZodType,
} from '@sce/contracts';

import * as schema from '../../db/schema.js';
import { closeTestDatabase, prepareTestDatabase } from '../../db/test-database.js';
import { MockLlmProvider } from '../../platform/llm/mock.js';
import type { LlmCallResult, LlmRequest } from '../../platform/llm/provider.js';
import * as researchModule from './research.js';
import { ResearchError, runResearch, type ResearchDeps } from './research.js';

// Destructive user of `sce_test` (the third, after schema and session). The file
// consults nobody's leftovers because `prepareTestDatabase()` drops and
// re-migrates the schema once per file, and `fileParallelism: false` keeps the
// other resetters from landing mid-assertion.

const MODEL = 'mock-research-model-v1';
const PROMPT_VERSION = 'research-v1';
const PROVIDER = 'mock';

let db: NodePgDatabase<typeof schema>;

beforeAll(async () => {
  const prepared = await prepareTestDatabase();
  db = prepared.db;
});

afterAll(async () => {
  await closeTestDatabase();
});

/**
 * A real `sessions` row and a real `topics` row, inserted through the schema:
 * `evidence_packets.topic_id` is a foreign key, so `runResearch` cannot be
 * exercised against an invented uuid.
 */
async function insertTopic(rawText: string): Promise<TopicRef> {
  const [session] = await db
    .insert(schema.sessions)
    .values({
      audienceProfile: {
        ageBand: '16+',
        readingLevel: 'intro',
        priorKnowledge: 'none',
        pace: 'standard',
      },
      sensitivity: { flags: [] },
      state: 'queued',
      budgetTokens: 60_000,
    })
    .returning();
  if (session === undefined) throw new Error('insert into sessions returned no row');

  const [topic] = await db
    .insert(schema.topics)
    .values({ sessionId: session.id, rawText, normalisedIntent: rawText, depth: 1 })
    .returning();
  if (topic === undefined) throw new Error('insert into topics returned no row');

  return { id: topic.id, rawText: topic.rawText };
}

/** A complete packet that the real schema accepts, with the fixture's own timestamp. */
const FIXTURE_RESEARCHED_AT = '2024-01-01T00:00:00.000Z';

interface FixtureOverrides {
  readonly websiteRefs?: readonly string[];
  readonly claims?: EvidencePacket['claims'];
}

function packetFixture(topic: TopicRef, overrides: FixtureOverrides = {}): EvidencePacket {
  const websiteRefs = overrides.websiteRefs ?? ['https://example.org/earth-tilt'];
  return {
    schemaVersion: 1,
    id: 'packet-fixture-1',
    topic,
    researchedAt: FIXTURE_RESEARCHED_AT,
    claims: overrides.claims ?? [
      {
        id: 'c1',
        text: "Earth's axis is tilted about 23.4 degrees, which causes the seasons.",
        numericValue: 23.4,
        unit: 'deg',
        websiteRefs: [...websiteRefs],
        confidence: 'verified',
      },
    ],
    sources: [
      {
        id: 's1',
        url: 'https://example.org/earth-tilt',
        title: 'Axial tilt',
        publisher: 'Example Observatory',
        retrievedAt: '2024-01-01T00:00:00.000Z',
        excerpt: "Earth's axis is tilted about 23.4 degrees from the orbital plane.",
      },
    ],
    misconceptions: [],
    unresolved: [],
  };
}

function depsFor(
  fixture: unknown,
  now: () => Date,
  overrides: Partial<Pick<ResearchDeps, 'model' | 'promptVersion'>> = {},
): ResearchDeps {
  return {
    llm: new MockLlmProvider({
      research: { fixture, schemaName: 'EvidencePacketSchema' },
    }),
    db,
    provider: PROVIDER,
    model: overrides.model ?? MODEL,
    promptVersion: overrides.promptVersion ?? PROMPT_VERSION,
    now,
  };
}

/** Captures each request so the prompt rules can be asserted verbatim. */
class CapturingResearchLlm extends MockLlmProvider {
  readonly requests: LlmRequest[] = [];

  override async complete<T>(
    request: LlmRequest,
    schema: ZodType<T>,
    signal?: AbortSignal,
  ): Promise<LlmCallResult<T>> {
    this.requests.push(request);
    return super.complete(request, schema, signal);
  }
}

/** Delegates to the mock and reports a non-zero price, so provenance must carry it. */
class PricedResearchLlm extends MockLlmProvider {
  override async complete<T>(
    request: LlmRequest,
    schema: ZodType<T>,
    signal?: AbortSignal,
  ): Promise<LlmCallResult<T>> {
    const result = await super.complete(request, schema, signal);
    return {
      value: result.value,
      usage: { inputTokens: 120, outputTokens: 30, estimatedCost: '0.000072' },
    };
  }
}

async function packetCountFor(topicId: string): Promise<number> {
  const rows = await db
    .select({ id: schema.evidencePackets.id })
    .from(schema.evidencePackets)
    .where(eq(schema.evidencePackets.topicId, topicId));
  return rows.length;
}

describe('runResearch', () => {
  it('persists the schema-parsed packet with the injected researchedAt and the requested topic', async () => {
    const topic = await insertTopic('Why does Earth have seasons?');
    const fixture = packetFixture(topic);
    const injectedInstant = '2026-12-05T10:00:00.000Z';

    const result = await runResearch(
      topic,
      depsFor(fixture, () => new Date(injectedInstant)),
    );

    // The shared provenance shape the ledger reads: one provider call per run,
    // so `units` is 1. `toEqual` rejects an extra field, so the shape is pinned.
    expect(result.provenance).toEqual({
      provider: PROVIDER,
      model: MODEL,
      promptVersion: PROMPT_VERSION,
      units: 1,
      estimatedCost: '0.000000',
    });

    // The fixture's timestamp is deliberately different, so the injected clock
    // is the only source of the pinned value.
    expect(fixture.researchedAt).not.toBe(injectedInstant);
    expect(result.packet.researchedAt).toBe(injectedInstant);
    expect(result.packet.topic).toEqual(topic);

    const [row] = await db
      .select()
      .from(schema.evidencePackets)
      .where(eq(schema.evidencePackets.topicId, topic.id));

    expect(row?.topicId).toBe(topic.id);
    expect(row?.schemaVersion).toBe(1);
    expect(row?.researchedAt.toISOString()).toBe(injectedInstant);
    // Parsed by the real schema, so an unparsed value could not have been written.
    const stored = EvidencePacketSchema.parse(row?.payload);
    expect(stored.researchedAt).toBe(injectedInstant);
    expect(stored.topic).toEqual(topic);
    expect(stored).toEqual(result.packet);
    expect(row?.payload).toEqual(result.packet);
  });

  it("carries the provider usage's estimatedCost into provenance", async () => {
    const topic = await insertTopic('Why is the sky red at sunset?');
    const fixture = packetFixture(topic);
    const priced = new PricedResearchLlm({
      research: { fixture, schemaName: 'EvidencePacketSchema' },
    });

    const result = await runResearch(topic, {
      ...depsFor(fixture, () => new Date(FIXTURE_RESEARCHED_AT)),
      llm: priced,
    });

    expect(result.provenance.estimatedCost).toBe('0.000072');
  });

  it('appends a second packet and leaves the first byte-identical', async () => {
    const topic = await insertTopic('Why is it hotter in July?');
    const fixture = packetFixture(topic);
    const firstInstant = '2026-12-05T10:00:00.000Z';
    const secondInstant = '2026-12-05T11:30:00.000Z';

    await runResearch(
      topic,
      depsFor(fixture, () => new Date(firstInstant)),
    );

    const [firstRow] = await db
      .select()
      .from(schema.evidencePackets)
      .where(eq(schema.evidencePackets.topicId, topic.id));
    const beforeSecondRun = firstRow?.payload;

    await runResearch(
      topic,
      depsFor(fixture, () => new Date(secondInstant)),
    );

    const afterSecondRun = await db
      .select()
      .from(schema.evidencePackets)
      .where(eq(schema.evidencePackets.topicId, topic.id));

    expect(afterSecondRun).toHaveLength(2);
    const firstRowAfter = afterSecondRun.find((row) => row.id === firstRow?.id);
    // The immutability proof: the first row's payload, re-read after the second
    // write, is deep-equal to what it was before. Append-only is the module
    // surface (no update, no delete); a database guard is a P6 candidate.
    expect(firstRowAfter?.payload).toEqual(beforeSecondRun);
    expect(EvidencePacketSchema.parse(firstRowAfter?.payload).researchedAt).toBe(firstInstant);

    const appended = afterSecondRun.find((row) => row.id !== firstRow?.id);
    expect(EvidencePacketSchema.parse(appended?.payload).researchedAt).toBe(secondInstant);
  });

  it('states the non-empty claim and websiteRefs rules in the research prompt', async () => {
    const topic = await insertTopic('Why does Earth have seasons?');
    const fixture = packetFixture(topic);
    const capturing = new CapturingResearchLlm({
      research: { fixture, schemaName: 'EvidencePacketSchema' },
    });

    await runResearch(topic, {
      ...depsFor(fixture, () => new Date(FIXTURE_RESEARCHED_AT)),
      llm: capturing,
    });

    expect(capturing.requests).toHaveLength(1);
    const request = capturing.requests[0];
    if (request === undefined) throw new Error('research made no provider call');
    const rules = [
      'The packet must carry at least one claim.',
      'Every claim must have a non-empty websiteRefs list with at least one URL.',
    ];
    for (const rule of rules) {
      expect(request.user, rule).toContain(rule);
    }
  });

  it('refuses a claim with empty websiteRefs as EVIDENCE_INVALID and writes no row', async () => {
    const topic = await insertTopic('What keeps the Moon in orbit?');
    const fixture = packetFixture(topic, { websiteRefs: [] });
    const countBefore = await packetCountFor(topic.id);

    const attempt = runResearch(
      topic,
      depsFor(fixture, () => new Date()),
    );

    // The mock's PROVIDER_SCHEMA_MISMATCH is translated to the domain code; a
    // provider code leaking here would let an ungrounded claim look like an
    // infrastructure fault.
    await expect(attempt).rejects.toBeInstanceOf(ResearchError);
    await expect(attempt).rejects.toMatchObject({
      code: 'EVIDENCE_INVALID',
      topic: { id: topic.id, rawText: topic.rawText },
    });

    expect(await packetCountFor(topic.id)).toBe(countBefore);
  });

  it('refuses a packet with no claims rather than persisting an empty truth', async () => {
    const topic = await insertTopic('How fast does light travel?');
    const fixture = packetFixture(topic, { claims: [] });
    const countBefore = await packetCountFor(topic.id);

    const attempt = runResearch(
      topic,
      depsFor(fixture, () => new Date()),
    );

    await expect(attempt).rejects.toBeInstanceOf(ResearchError);
    await expect(attempt).rejects.toMatchObject({ code: 'EVIDENCE_INVALID', topic });
    expect(await packetCountFor(topic.id)).toBe(countBefore);
  });

  it('rethrows a provider failure that is not a schema mismatch unchanged', async () => {
    const topic = await insertTopic('Why do tides happen twice a day?');
    // No fixture for 'research' at all: the mock refuses with PROVIDER_NO_FIXTURE
    // before any parse. Translating that would hide a wiring fault as bad data.
    const deps: ResearchDeps = {
      llm: new MockLlmProvider({}),
      db,
      provider: PROVIDER,
      model: MODEL,
      promptVersion: PROMPT_VERSION,
      now: () => new Date(),
    };
    const countBefore = await packetCountFor(topic.id);

    const attempt = runResearch(topic, deps);

    await expect(attempt).rejects.not.toBeInstanceOf(ResearchError);
    await expect(attempt).rejects.toMatchObject({ code: 'PROVIDER_NO_FIXTURE' });
    expect(await packetCountFor(topic.id)).toBe(countBefore);
  });

  it('writes no cost_entries row; the ledger belongs to T26', async () => {
    const topic = await insertTopic('What is a light year?');
    await runResearch(
      topic,
      depsFor(packetFixture(topic), () => new Date()),
    );

    const ledger = await db.select({ id: schema.costEntries.id }).from(schema.costEntries);
    expect(ledger).toHaveLength(0);
  });

  it('exports exactly the refusal type and the one writer, so no update or delete path can appear', () => {
    expect(Object.keys(researchModule).sort()).toEqual(['ResearchError', 'runResearch']);
  });
});
