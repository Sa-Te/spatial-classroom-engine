# 0020 — P6 hardening boundary

- **Status:** Accepted
- **Date:** 2026-12-19
- **Supersedes:** —

## Context

[ROADMAP.md](../ROADMAP.md) P6's frozen decisions, agreed by the human on 2026-12-19, close the non-functional gaps that would otherwise make a public lesson unsafe, inaccessible, too slow or too expensive. P6 is **controls, measurements and records, not new product capability**: no accounts, no learner-facing redesign, no provider and no uploads. The edge behaviours P6 does change are named explicitly — 413 over-size, 429 over-rate, request timeout, cost-ceiling refusal, expired-session 404 and purge deletion — rather than smuggled under records.

The decisions also resolve four open questions: the per-session cost ceiling and its proof (`P6-cost`, resolving `OPEN-13`), the 30-day retention window and purge (`OPEN-5`), the reference device for the 30 fps floor (`OPEN-11`), and the time-to-playable target (`OPEN-12`). They amend Definition of Done items 2, 4 and 5 to what P6 can prove (`P6-dod-amend`) and keep P6 as nine tasks, T68 to T76 (`P6-tasks`).

The governing invariants in [AGENTS.md](../../AGENTS.md) §1.2 are unchanged: no provider secret in the browser or a log (12), essential actions without WebGL, microphone or AI provider (13), no brand characters (14), and every deferred capability behind a named port (15). §1.13 (security, privacy and safety) and §1.12 (UI standards) already require deny-by-default authorization, logs without content, and accessibility as a release gate.

## Options considered

- **Add authentication or accounts in P6** — rejected by `P6-no-auth`. Accounts and cross-session ownership stay out of V1; adding auth would touch every route and UI and is not a hardening record. A future auth decision belongs to P7 or a separately signed phase.
- **Enforce a token ceiling with `sessions.budget_tokens`** — rejected. The column is a written-not-read placeholder written by the earlier schema work; the ledger records adapter-supplied dollar cost per artefact, so a dollar ceiling summed from `cost_entries.estimated_cost` is the enforceable limit. The placeholder is recorded as unused rather than left unexplained.
- **Force every route to check its own cost and provider retries** — rejected. One shared pre-provider-call guard called at builder stage boundaries and in the tutor and notes routes keeps the refusal policy in one place instead of duplicated per module.
- **Degrade to a cheaper model at the ceiling** — rejected. No cheaper model exists, and silent degradation would hide cost over the hard stop; the refusal is a typed error.
- **Log learner or generated text for debugging without a separate redaction path** — rejected by `P6-log`. The logger records correlation id, method, route, status and duration only, proved by a session-scoped sentinel test.
- **Turn `trustProxy` on now** — rejected by `P6-limits`. `trustProxy` stays off until P7 configures the edge; then both layers enforce, with the in-app values as the contract.
- **Treat the SSRF allowlist as a production-exercised control today** — rejected. There is no provider adapter yet, so the allowlist ships tested but unwired; DoD item 2 is met as a live platform boundary control plus a tested unwired guard, deferred to the first real adapter (ADR 0008).
- **Substitute headless SwiftShader or a CI threshold for the 30 fps floor** — rejected by `OPEN-11`. Headless software rendering cannot stand in; fps is never a CI gate, and P6 ships only the reference-device profile and measurement protocol.
- **Claim the asset budgets as passed on placeholders** — rejected by `P6-perf`. The P6 asset-budget script reports zero custom assets honestly rather than passing against zero.
- **Let an agent tick the WCAG evidence table** — rejected by `P6-a11y`. The 19 requires-human-sign-off rows stay the human's, closed against a dated sign-off register; agents may add automated browser evidence only.

## Decision

The signed P6 frozen decisions are recorded here as one hardening boundary.

### No-auth boundary claim (`P6-no-auth`)

P6 is a no-authentication phase. It claims **no authentication, no accounts and no cross-session ownership**. Session, lesson, build, question, note and share UUIDs are bearer capabilities: anyone holding the UUID can use the resource. Rate limits are availability and cost protection, not authorization. A future auth decision belongs to P7 or a separately signed phase and would touch every route and UI.

### Named edge behaviours (`P6-boundary`)

P6 changes only these named edge behaviours: **413 over-size**, **429 over-rate**, **request timeout**, **cost-ceiling refusal**, **expired-session 404**, and **purge deletion**. No accounts, no learner-facing redesign, no provider and no uploads are added.

### HTTP limits and rate-limit shape (`P6-limits`)

- Fastify gets explicit limits with production defaults in code: body limit **64 KiB**, request and handler timeout **15 s**, and connection timeout **10 s**.
- The SSE build-events route is **exempt from the request timeout** but bounded by its own **5-minute stream deadline**.
- Rate limits are **per route and per IP, in memory**: **60 GET/min** and **10 POST/min**, returning **429 with `Retry-After`** and the standard API envelope.
- **`@fastify/rate-limit`** is signed as the implementation — the same first-party family as `@fastify/cors` — and is configured per route.
- Limit configuration is **injected into `buildApp`** so tests pass generous limits rather than switching the check off, and **at least one test exercises the production defaults**.
- **`trustProxy` stays off until P7** configures the edge. P7 must add edge enforcement too: both layers, with the in-app values as the contract.
- **In-memory-per-process is a recorded limitation** for any future multi-instance deployment.

### Logging policy (`P6-log`)

One logger uses the **request id as correlation id** and records **method, route, status and duration only**. Learner text, topic text, generated content and any key never appear in a log, proved by a **session-scoped sentinel test through the real logger**. The source and client-bundle scan for `*_API_KEY` and `NEXT_PUBLIC_*_API_KEY` is a live control that proves absence today; with no provider adapter it can prove no more than absence, and the record says so.

### Outbound fetch allowlist and SSRF split (`P6-ssrf`)

The outbound fetch allowlist ships as a **tested guard inside the platform module**: scheme and host allowlist, private, loopback and link-local IPv4 and IPv6 ranges blocked, redirect hops re-validated, and an enforced timeout. The **platform boundary test that forbids raw `fetch(` outside the platform module** is a live control today. The allowlist validator has **no production caller until the first real provider adapter**, recorded as a deferral: DoD item 2 is met as a live boundary control plus a tested but unwired guard, not as a production-exercised control.

### Per-session cost ceiling and proof (`P6-cost`, resolving `OPEN-13`)

The per-session ceiling is **$0.75 across all artefact kinds**. One **shared guard** is called **before every provider call** at builder stage boundaries and in the tutor and notes routes: it sums `cost_entries.estimated_cost` for the session and refuses at or above the ceiling. A refusal is the typed code **`COST_CEILING_REACHED`** with **no contract change** (the error-code schema is pattern-only); it **stops further provider calls**, records a **failed build event carrying that code**, and writes **no answer, note or ledger row** for the refused call. There is no silent degradation to a cheaper model, because none exists.

With every mock at **`0.000000`** the ceiling cannot be exercised by real spend. The proof is **seeded non-zero ledger rows plus a priced fake adapter**; the record states that this proves the **mechanism, not real-provider billing**. `sessions.budget_tokens` stays a **written-not-read placeholder**, recorded as unused rather than left unexplained.

### Repair retry bound (`P6-repair`)

The repair retry bound is **at most one repair and then a typed failure**, shipped as a **small bounded wrapper in `platform/llm`** with a **scripted fake provider** proving no third call. No production caller exists today, so it is a contract-level bound until the real-provider ADR lands, and that is recorded.

### Retention and purge (`OPEN-5`)

Sessions and every session-owned row are retained for **30 days from session creation**. `expires_at` is set at creation from the **injected clock** (`created_at` + 30 days). A **query-time filter** makes expired sessions and their lessons, notes, questions and builds return their **typed 404** immediately. A **deterministic purge command** deletes expired sessions and **cascades to every session-owned table**. Scheduling the purge is P7's; P6 owns the query-bottom and a tested deletion path. Deletion is **irreversible** and V1 has **no user-facing withdrawal or export flow**, recorded plainly.

The purge is a repository command, **`pnpm db:purge-expired`**, to be added to the root scripts and to AGENTS.md §1.9's command table by a human-authorised shell edit with the before and after disclosed when its task lands (`P6-purge-command`).

### Reference device and fps (`OPEN-11`, `P6-perf`)

The reference device for the 30 fps floor is an **Apple MacBook Air M1 (8 GB RAM)** running **Chromium stable at a 1280x720 viewport**, profiled manually at release. If that machine is unavailable, the **closest matching 2020-or-later laptop with integrated graphics** is used and its exact model recorded with the profile. **P6 ships the protocol and makes no fps claim**: headless SwiftShader cannot stand in, **fps is never a CI gate**, and the measurement is a **P7 release obligation**.

### Time-to-playable (`OPEN-12`)

Time-to-playable is **p95 ≤ 60 s and p50 ≤ 30 s** from `POST /api/v1/sessions/:id/build` to the first playable lesson frame, **measured per release with mock providers first**, where it is expected to be near-instant.

### Performance measurement and asset-budget script (`P6-perf`)

P6 measures what it can today: the existing **50 ms drift ceiling**, real built asset sizes against the documented transfer, avatar and texture budgets, and time-to-playable. The **asset-budget script is created in P6** and made to **report zero custom assets** rather than claim a pass on placeholders. The 30 fps floor remains a human manual profile on the signed reference device and is never a CI gate.

### Accessibility sign-off ownership (`P6-a11y`)

The **19 requires-human-sign-off rows** in TECHNICAL_DESIGN §19 stay the human's, closed against a **recorded sign-off sheet/register carrying a date**; **no agent ticks them**. P6 adds **automated browser evidence** for real **Tab traversal and activation**, **no keyboard trap**, **focus order**, **200 percent zoom and reflow**, **text spacing**, **absence of reduced-motion-gated motion**, **visible narration and transcript**, and **44 px targets**. **Captions** are recorded as **not-yet-applicable because no audio ships**, and **reduced motion** as **no motion to disable**, rather than marked passed.

### Definition of Done amendments (`P6-dod-amend`, `P6-tasks`)

DoD items 2, 4 and 5 are amended to what P6 can prove:

- **Item 2** becomes the live platform boundary control plus the tested unwired allowlist guard, deferred to the first real adapter.
- **Item 4** becomes the asset-budget report, the time-to-playable measurement and the named reference-device profile, with no automated fps claim.
- **Item 5** becomes automated browser evidence plus a human-owned sign-off register, with captions and reduced motion recorded as not-yet-applicable.

Item 1 is recorded as a live absence-proving scan. Items 3, 6 and 7 are met as written. P6 is nine tasks: T68 to T76.

## Consequences

### Positive

- The security posture no longer overclaims: bearer UUIDs, availability rate limits and the absence-only key scan are stated plainly, so a review can see exactly what is and is not protected.
- Cost refusal is one policy in one guard, with a typed code and a failed build event; the mechanism is proved without pretending mock zero spend is real billing.
- The outbound fetch boundary has a live test today and a tested allowlist ready for the first real provider adapter, with the deferral recorded rather than hidden.
- The 413, 429 and timeout behaviours are production defaults in code, injected into `buildApp`, so tests exercise real limits without disabling checks.
- Retention is explicit: expiry is derived from the injected clock, read paths filter it, and deletion is deterministic and tested.
- Accessibility ownership is clear: automated evidence is added by P6, and the 19 human sign-off rows remain a dated human record.

### Negative

- With no authentication, any holder of a session or note UUID is authorized by possession; a leaked link is a capability leak, and there is no ownership check to stop it until a future auth phase.
- Rate limits in memory reset on restart and are not shared across processes, so they are per-instance availability protection, not a durable or multi-instance bound. With `trustProxy` off, all traffic behind an edge may appear as one socket IP until P7 configures trust and edge limits.
- The SSRF allowlist guard is unwired, so today's production protection is only the ban on raw `fetch(`; the first real adapter must wire the guard before any outbound request exists.
- The cost ceiling cannot be exercised against real provider pricing: the proof uses seeded ledger rows and a priced fake adapter, so it proves the guard mechanism, not invoices or provider billing. Summing ledger estimates before a call also cannot prevent a call from overshooting the ceiling by its own cost.
- The repair bound is contract-level only: no production caller uses the wrapper until the real-provider ADR, so end-to-end repair behaviour under a real provider is unproven.
- Expired rows return typed 404s but are only physically removed when `pnpm db:purge-expired` runs; scheduling is P7's, so deletion has no timer in P6. Deletion is irreversible and V1 has no withdrawal or export path for a learner.
- P6 makes no fps claim and does not measure fps: the reference-device profile is a protocol whose measurement is a P7 release obligation, and time-to-playable is measured with mocks first, so real-provider latency is unmeasured.
- The asset-budget report records zero custom assets, so the transfer, avatar and texture budgets are untested against real art.
- Captions and reduced-motion guards are recorded as not-yet-applicable, not passed; both obligations return when audio or motion ships.
- The key scan proves absence only while no provider adapter exists; once a provider lands it must be re-evaluated against real environment injection and runtime logs.
- The 19 human sign-off rows remain open until the dated human sign-off register is completed; automated browser evidence covers only the enumerated subset.

### Revisit if

- Authentication, accounts or cross-session ownership enter scope (P7 or a separately signed phase); every route, UI and the no-auth claim in this ADR must be revisited then.
- The first real provider adapter lands: wire the SSRF allowlist guard, re-evaluate the platform boundary test and the absence-only key scan, replace the cost proof with real provider pricing, decide whether the repair wrapper gains a caller, and revisit `sessions.budget_tokens` as an unused placeholder.
- Deployment becomes multi-instance or an edge proxy is configured: move rate limiting to a shared store and configure `trustProxy` plus edge enforcement with the in-app values as the contract.
- Audio or duration-bearing camera motion ships: captions and reduced-motion guards become applicable and must be closed against the contract, not recorded as not-yet-applicable.
- The reference device is unavailable or the fallback laptop is used: record the exact model with the profile; revisit if 30 fps is not met or a quality preset is proposed.
- Real-provider time-to-playable misses p95 ≤ 60 s or p50 ≤ 30 s, or custom assets exceed the documented transfer, avatar or texture budgets.
- The purge is scheduled or the 30-day retention window, deletion path or withdrawal/export policy changes.
- The error-code schema or API envelope changes, the cost ceiling amount changes from $0.75, or a cheaper model exists that could make graceful degradation a real option.
- A quality preset or automated fps measurement is proposed; fps remains a manual profile until a signed decision changes it.
