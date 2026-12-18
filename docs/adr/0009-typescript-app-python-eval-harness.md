# 0009 — TypeScript application, Python evaluation harness

- **Status:** Accepted
- **Date:** 2026-11-27
- **Supersedes:** —

## Context

`docs/TECHNICAL_DESIGN.md` §22 lists this decision as “TypeScript application, Python evaluation harness”, and P5 signed the evaluation phase on 2026-12-18 (`docs/ROADMAP.md` P5 “Frozen decisions (human, 2026-12-18)”). The application is TypeScript: the workspace packages and both apps are TypeScript, and `pnpm check`, `pnpm test`, and `pnpm build` are the accepted gates. Evaluation is a separate toolchain with different constraints: fixture-heavy test data, a Python evaluation and data ecosystem, and independence from the application runtime so an application change cannot silently change what the harness measures. The harness is not yet implemented: T62 records these decisions, and T63 onward implement it.

## Options considered

- **TypeScript-only evaluation harness** — write the evaluation suites as a workspace package run by vitest. Rejected: it couples the evaluation toolchain to the application runtime and build, gives up the Python evaluation and data ecosystem, and an application dependency change can alter the harness itself. The choice is not reopened.
- **Python evaluation harness as a black-box HTTP client** — a top-level `evals/` project that drives a running server over HTTP. Chosen.

## Decision

The application is TypeScript. Evaluation tooling is Python. The evaluation harness is not yet implemented.

**Why Python rather than TypeScript.** Python is kept for the evaluation/data ecosystem and for runtime independence from the TypeScript application. This records the rationale for a decision already made; the choice is not reopened.

**Where the harness lives and with what tooling.** Top-level `evals/`; Python 3.12 pinned in `.python-version`; `uv` with a committed `uv.lock`; `pytest` as the runner; `httpx` as the only HTTP client. No framework and no new CI service. The harness is black-box: it calls the server over HTTP against a running instance (`SCE_EVAL_BASE_URL`, default `http://127.0.0.1:8081`). It never imports TypeScript packages and never shells out to `pnpm`; pure-package unit tests stay vitest's job.

**How CI runs it.** A new `evals` job in `.github/workflows/ci.yml` runs on `pull_request` and `push` to `main`, with a 10-minute budget and the Postgres service available. It starts visible and unrequired, like `e2e`; the human may promote both to required checks after their first green runs. The second toolchain is guarded: `.prettierignore` excludes `evals/`, `.gitignore` ignores `.venv/`, `__pycache__/` and `.pytest_cache/`, CI runs `uv sync --frozen`, and `AGENTS.md` §1.9's command table gains the eval command in the task that adds the CLI.

**Measurable with mocks versus requires a real model.** P5 ships the mechanical tiers only: Tier 0 contract, Tier 1 determinism, Tier 2 physics, Tier 3 citation-gate and ledger checks, plus a labelled-fixture instrument self-test that makes no quality claim. No real provider is signed in P5 and no API key is required; with every model in the pipeline a mock returning kind-keyed fixtures, semantic checks would measure fixtures, not a model. Semantic Tiers 4–7 are deferred to a separately signed real-provider ADR that names a provider, a pinned model ID, a per-lesson spend ceiling and key handling. That ADR is a prerequisite, not a P5 task, and no phase number is assigned to the deferred tiers.

**Database isolation.** The harness uses a dedicated database `sce_eval` on the existing Postgres service. It creates and resets its own schema by migration and seeds deterministic fixtures. It never touches `sce_dev` or `sce_test`, asserted by a URL guard.

**Ground-truth ownership.** Fixtures live in `evals/fixtures/` as JSON with explicit expected values. Structural expectations (contract error codes, anchors, physics, citation ids) are derived from the code and owned by the tests; pedagogical labels are owned by the named human calibration owner and no agent writes them. At least ten labelled examples per rubric dimension are required before any tier may be called an evaluation.

## Consequences

### Positive

The evaluation toolchain cannot be altered by an application change, and the black-box HTTP mechanism exercises the real server surface. The mechanical tiers run in CI without a provider key, and every fixture and expectation has a named owner.

### Negative

A second toolchain (Python, `uv`, a pinned interpreter) must be installed, guarded and kept in sync, and the Node gates and Prettier do not cover `evals/`. The harness cannot import TypeScript packages, so pure-package proof remains in vitest and shared expectations need their own copy in `evals/fixtures/`. Semantic quality (Tiers 4–7) is not measured at all until a real-provider ADR is signed, and the instrument self-test makes no quality claim.

### Revisit if

A real provider is signed, a threshold or tier changes, or the harness tooling changes.
