# Evaluation harness

Black-box Python harness for Spatial Classroom Engine (ADR 0009). It calls a
running server over HTTP; it never imports TypeScript packages and never shells
out to pnpm. Pure-package unit tests stay in vitest.

## Tooling

Python 3.12 pinned by `.python-version`; `uv` with a committed `uv.lock`;
`pytest` as the only dev dependency; runtime dependencies are `httpx` plus
`psycopg[binary]`. `psycopg[binary]` is the recorded `P5-tier3-db` exception to
the httpx-plus-pytest rule, added only for the narrow Tier 3 SQL helpers.

```bash
cd evals
uv sync --frozen
uv run pytest
```

## CLI

```bash
cd evals
uv run python -m sce_evals.cli --tier health
```

- `--tier` is a required comma-separated list of registry names. Registered
  tiers are `health`, `0` (contract), `1` (determinism), `2` (physics), `3`
  (grounding) and `instrument` (labelled-fixture self-test, registered at T67).
- The reserved alias `all` expands to every registered tier in registry order
  (`health, 0, 1, 2, 3, instrument`). An `all` over an empty registry exits 2
  rather than passing silently.
- `--base-url` defaults to `SCE_EVAL_BASE_URL`, then `http://127.0.0.1:8081`.
  The CLI reads two environment variables: `SCE_EVAL_BASE_URL` and
  `SCE_EVAL_DATABASE_URL`. The harness never reads a `.env` file (see
  `.env.example`) and never prints environment values.
- Tiers 0, 1, 2 and 3 create sessions. The CLI requires
  `SCE_EVAL_DATABASE_URL` to end in `/sce_eval` before it constructs the HTTP
  client; absent or different, it exits 2 with a message naming the variable
  and the expected database suffix, and makes zero HTTP calls. That guard is a
  tripwire against running stateful tiers against a server on `sce_dev`, not a
  proof of isolation.
- Output is one JSON object per check on stdout:
  `{"check":"health","detail":"HTTP 200 status ok","status":"pass"}`
  followed by one summary line:
  `{"checks":1,"failed":0,"passed":1,"summary":true,"tiers":["health"]}`.
  Errors go to stderr.

Exit codes:

| Code | Meaning |
| --- | --- |
| 0 | Every requested check passed. |
| 1 | At least one check failed. |
| 2 | Invalid request: unknown tier name, malformed tier list, bad argument, or stateful tiers without `SCE_EVAL_DATABASE_URL` ending in `/sce_eval`. |
| 3 | Server unreachable: the HTTP transport raised. |

The `health` check issues `GET {base}/health/live` and passes on HTTP 200 with a
JSON body whose `status` is `"ok"`. `/health/live` is chosen over
`/health/ready` because it needs no database.

## Tiers 0-3

These tiers measure structure, determinism, geometry, citation gates and cost
ledger rows only; they make no content-quality claim (`P5-scope`). Semantic
Tiers 4-7 are deferred.

- Tier 0 (`0`, contract) walks the route-level fixture table: missing
  `ageGateAccepted` on POST /sessions, an unknown body key on POST /sessions,
  a non-uuid session path, an unknown session uuid, GET lesson on a
  never-built session, an unknown key on POST /signals, empty text on POST
  /questions, and GET /notes/<unknown uuid>, plus the positive POST /sessions
  shape (exactly six `SessionView` keys) and GET /api/v1/teachers (three ids).
  It creates one session so the never-built lesson case is real. Unknown
  primitive, missing-anchor and parameter-bounds checks stay vitest's
  (`P5-tier0-scope`).
- Tier 1 (`1`, determinism) creates two sessions with the same topic and
  audience, builds both, asserts the exact seven-state SSE sequence
  `queued, researching, planning, composing, directing, validating, ready`,
  GETs both lessons, and compares the canonicalised payloads byte-for-byte.
  Every UUID-shaped string and ISO timestamp is replaced by a positional
  placeholder in encounter order before comparison (`P5-tier1-canonical`).
  `LessonView` has no `lessonDurationMs` field, so the derived value is the
  longest utterance end (`startMs + durationMs`) across the lesson's scenes;
  scene count is `len(scenes)` and cue count is the sum of `cueSheet.cues`.
- Tier 2 (`2`, physics) reads a built lesson and asserts every
  `light.keyFromSun` elevation is in [1, 90], re-derives
  `shadowLengthM = 1 / tan(radians(clamp(elevation, 1, 90)))` at 1 m as an
  independent oracle (monotonically decreasing with elevation and exactly 0 at
  90), checks `min <= default <= max` for every manipulable, every camera
  framing in the closed five, and every teacher cue anchor declared in its
  scene. `fixtures/tier012/physics_expected.json` supplies the expected
  elevation sequence.

## HTTP client

`sce_evals/http_client.py` owns the one `httpx` client: explicit connect timeout
of 10 s and read timeout of 30 s, no retries, and a typed
`EvalsTransportError` on transport failure. The CLI maps that error to exit 3.
`get_json`, `post_json` and `stream_events` share that client; `stream_events`
parses `data:` SSE frames in order. The client never prints headers or
environment values.

## Tests

HTTP tests use `httpx.MockTransport`; the suite needs no network, no database
and no running server. `tests/test_tier3.py` exercises Tier 3 offline with
`httpx.MockTransport` and a fake db object implementing `count`, `ledger_rows`,
`read_packet` and `tamper_packet`, plus guard and negative-control cases;
`tests/test_tiers012.py` exercises tiers 0-2 against a stateful `MockTransport`;
`tests/test_judge_instrument.py` exercises the instrument self-test offline with
21 tests and no server or database;
`tests/test_cli.py` also starts a loopback stub server
on `127.0.0.1` for the failure-proof tests. `test_cli.py` scans the harness
source for forbidden TypeScript imports, subprocess/package-manager shell-outs,
environment reads other than `SCE_EVAL_BASE_URL` and `SCE_EVAL_DATABASE_URL`,
secret-looking literals, and credential file reads; planted positive controls
prove the scanner is not vacuous.

## Fixtures

`fixtures/tier012/` holds the structural fixtures for tiers 0-2: contract cases,
the physics expected elevation sequence, and a valid lesson shape used by the
MockTransport tests. `fixtures/tier3/grounding_expected.json` holds Tier 3's
question, expected refusal codes and statuses, expected positive counts,
expected provider and estimated cost, and expected new-row count for refusals.
They are derived from the code and owned by the tests.
`fixtures/labelled/rubric_labels.json` holds the 10 grounding plus 10
level_appropriateness labelled examples owned by named human calibration owner
TJ and approved 2026-12-19 under `fixtures/README.md`'s rule. See
`fixtures/README.md` for the ground-truth ownership rule.
