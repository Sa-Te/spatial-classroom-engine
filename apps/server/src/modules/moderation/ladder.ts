import {
  ModerationDecisionSchema,
  type ModerationAction,
  type ModerationDecision,
  type ModerationLevel,
  type ModerationSeverity,
  type ModerationSignal,
} from '@sce/contracts';

// T50 moderation ladder (docs/TECHNICAL_DESIGN.md §14; P4-ladder-*).
//
// Severity mappings are adopted product policy (P4-ladder-policy): one
// module-level data table holds the base transition, and decide only adds the
// sensitivity step and the two kind rules. Where the action is none, the level
// stays at the previous level.

type LadderEntry = {
  readonly level: ModerationLevel;
  readonly action: ModerationAction;
};

// P4-ladder-table: From clear low -> warn/warned, medium -> mute/muted,
// high -> pause/paused; from warned low -> none, medium -> mute/muted, high ->
// pause/paused; from muted low -> none, medium/high -> pause/paused; from
// paused -> none at every severity.
const ESCALATION_TABLE: Readonly<
  Record<ModerationLevel, Readonly<Record<ModerationSeverity, LadderEntry>>>
> = {
  clear: {
    low: { action: 'warn', level: 'warned' },
    medium: { action: 'mute', level: 'muted' },
    high: { action: 'pause', level: 'paused' },
  },
  warned: {
    low: { action: 'none', level: 'warned' },
    medium: { action: 'mute', level: 'muted' },
    high: { action: 'pause', level: 'paused' },
  },
  muted: {
    low: { action: 'none', level: 'muted' },
    medium: { action: 'pause', level: 'paused' },
    high: { action: 'pause', level: 'paused' },
  },
  paused: {
    low: { action: 'none', level: 'paused' },
    medium: { action: 'none', level: 'paused' },
    high: { action: 'none', level: 'paused' },
  },
};

// P4-ladder-sensitivity: any non-empty flags raise the level one extra step,
// capped at paused. No rule reads a specific flag name.
const NEXT_LEVEL: Readonly<Record<ModerationLevel, ModerationLevel>> = {
  clear: 'warned',
  warned: 'muted',
  muted: 'paused',
  paused: 'paused',
};

// P4-ladder-monotone: clear < warned < muted < paused; pause is terminal.
const LEVEL_RANK: Readonly<Record<ModerationLevel, number>> = {
  clear: 0,
  warned: 1,
  muted: 2,
  paused: 3,
};

const LEVEL_ACTION: Readonly<Record<ModerationLevel, ModerationAction>> = {
  clear: 'none',
  warned: 'warn',
  muted: 'mute',
  paused: 'pause',
};

const NO_ACTION: ModerationAction = 'none';
const PAUSED_LEVEL: ModerationLevel = 'paused';
const OFF_TOPIC_LEVEL: ModerationLevel = 'warned';

// Pure and clock-free: no persistence, no route, no I/O (P4-dod-6). decide is
// the only runtime export; the table stays private so policy changes are data
// edits and the contract parser rejects any value outside the closed sets.
export function decide(
  previous: ModerationLevel,
  signal: ModerationSignal,
  sensitivity: { readonly flags: readonly string[] },
): ModerationDecision {
  const base = ESCALATION_TABLE[previous][signal.severity];
  let level = base.level;

  if (sensitivity.flags.length > 0) {
    level = NEXT_LEVEL[level];
  }
  if (signal.kind === 'self_harm') {
    level = PAUSED_LEVEL;
  }
  if (signal.kind === 'off_topic') {
    level = LEVEL_RANK[previous] > LEVEL_RANK[OFF_TOPIC_LEVEL] ? previous : OFF_TOPIC_LEVEL;
  }

  const action =
    level === previous ? NO_ACTION : level === base.level ? base.action : LEVEL_ACTION[level];

  return ModerationDecisionSchema.parse({ level, action, reversible: true });
}
