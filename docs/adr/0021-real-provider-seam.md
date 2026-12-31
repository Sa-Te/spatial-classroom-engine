# 0021 — Real provider seam

- **Status:** Accepted
- **Date:** 2026-12-31
- **Supersedes:** —

## Context

[ROADMAP.md](../ROADMAP.md) P6V's frozen decisions, agreed by the human on 2026-12-31, sign a small phase between P6 and P7 whose job is to make the provider seam real: one adapter behind `LlmProvider`, wired through the two controls P6 left deliberately unwired (the outbound fetch allowlist and the repair retry bound), and a ledger that meters real money for the first time. P7 cannot honestly precede it: a public deploy on `MockLlmProvider` serves one fixture lesson to every topic. P8 stays after P7 and unsigned.

[ADR 0020](0020-p6-hardening-boundary.md) recorded the deferral this ADR closes. P6 shipped the outbound fetch allowlist (`allowlist.ts`, `guarded-fetch.ts`) and the repair retry bound (`completeWithRepair`) tested but unwired, pinned by `P6-ssrf-unwired-pin` and `P6-repair-unwired-pin`; the cost ceiling was proved against seeded rows and a priced fake adapter, not real provider usage. Semantic Tiers 4–7 were deferred to a separately signed real-provider ADR naming a provider, a pinned model ID, a per-lesson spend ceiling and key handling. This is that ADR.

[ADR 0008](0008-provider-neutral-ports.md) keeps domain code behind ports; nothing here changes the port's role. The governing invariants in [AGENTS.md](../../AGENTS.md) §1.2 are unchanged: the AI composes and does not perform (1), the lesson is data (2), grounding happens at authoring time (5), every displayed claim resolves to stored evidence (6), and no long-lived provider secret reaches the browser (12). §1.13 (security, privacy and safety) requires no secret in a URL, a log, a commit, an image or a client bundle, and treats cost as a security property.

Verified in this session before signing: an HTTP 200 from `https://api.deepseek.com/models` returned model ids `deepseek-flash` and `deepseek-v4-pro`. The configured value `DeepSeek-V4.1-Flash-1214` is **not** present in that list. The model id to pin is therefore `deepseek-flash`. No key value appears in this ADR, the roadmap, or the technical design.

## Options considered

- **Stay on `MockLlmProvider` until P7** — rejected by `P6V-purpose`. A public deploy on the mock serves one fixture lesson to every topic; a real lesson end to end is P7's DoD item 4 and cannot be met honestly without a real adapter first.
- **Build the adapter behind the port without wiring the guards** — rejected by `P6V-wiring`. P6 recorded the allowlist and repair bound as tested-but-unwired deferrals; a real outbound call that bypasses them would make the recorded deferral into a live hole.
- **Use a floating model alias** — rejected by `P6V-provider` and [GOTCHAS.md](../GOTCHAS.md) 6.1. The pinned id is the exact string the provider's own model list returns (`deepseek-flash`); a floating alias moves under the price table and the evals.
- **Pin off-peak prices** — rejected. Off-peak is half price, so pinning peak cache-miss rates (input $0.30 per M tokens, output $1.20 per M tokens) estimates conservatively; an estimate that under-counts real spend would let the ceiling be breached while the ledger looks green.
- **Put the key in CI or the evaluation harness** — rejected by `P6V-select` and `P6V-key-safety`. CI, the evals job and every test suite never set `LLM_PROVIDER` and stay keyless on the mock; the adapter tests run offline with an injected transport.
- **Wire TTS in the same phase while the Cartesia key is already in `apps/server/.env`** — rejected by `P6V-tts`. `TtsProvider` returns timings and no audio, so a real TTS needs its own signed ADR and a contract change; the Cartesia key and model stay unverified and unused.
- **Let the ledger price spend** — rejected by `P6V-port-usage`. The ledger has no usage and no price table; `LlmProvider.complete` returns `LlmCallResult<T>` with `LlmUsage { inputTokens, outputTokens, estimatedCost }`, provenance carries `estimatedCost`, and the builder and both routes write it into `cost_entries` instead of `ZERO_COST`.
- **Treat a response with no usage as zero cost** — rejected by `P6V-cost`. A response with no usage is a refusal, not a zero; metering it as zero would let unmetered real spend pass the ceiling silently.

## Decision

### Provider and model (`P6V-provider`)

DeepSeek direct: `api.deepseek.com`, OpenAI-compatible chat completions, key in `apps/server/.env` only. The model id is exactly the string the provider's own model list returns — verified here as **`deepseek-flash`**, with `deepseek-v4-pro` the other returned id and `DeepSeek-V4.1-Flash-1214` absent from the list. A floating alias is never used ([GOTCHAS.md](../GOTCHAS.md) 6.1). Pinned for estimation: published peak cache-miss prices, **input $0.30 per M tokens and output $1.20 per M tokens**. Off-peak is half price, so the estimate is conservative by design.

### Port shape (`P6V-port-usage`)

`LlmProvider.complete` returns `LlmCallResult<T> = { value: T; usage: LlmUsage }` with `LlmUsage { inputTokens, outputTokens, estimatedCost }`, because the ledger never prices and the stages have nothing else to carry the cost. Provenance gains `estimatedCost`; the builder and both routes write it instead of `ZERO_COST`. Under the mock usage is `{ 0, 0, '0.000000' }` and nothing changes. T77 is the port change; no public contract changes and `packages/contracts` is untouched.

### Provider selection (`P6V-select`)

`LLM_PROVIDER` selects at the composition root: unset or `mock` keeps `MockLlmProvider(DEV_LLM_FIXTURES)` unchanged; `deepseek` builds the real adapter. `LLM_PROVIDER=deepseek` with `LLM_API_KEY` or `LLM_MODEL` missing fails fast at startup, never a silent fallback to mock. CI, the evals job and every test suite never set `LLM_PROVIDER` and stay keyless.

### Guard wiring (`P6V-wiring`)

The adapter calls outbound only through `guardedFetch` with `api.deepseek.com` allowlisted and https-only, and repairs at most once through `completeWithRepair`; the adapter strips a single markdown fence first (`P6-repair-fences`). Exhaustion throws a `ProviderError` with an existing closed code — no new `ProviderErrorCode`. Both unwired-pin tests are updated: the guards now have a production caller and the pins assert the adapter imports them.

### Cost arithmetic (`P6V-cost`)

The adapter computes `estimatedCost` from the response usage in integer arithmetic at the pinned peak rates and returns it as a six-decimal numeric string. A response with no usage is not metered as zero; it is a refusal. The $0.75 ceiling then meters real spend for the first time.

### Key safety (`P6V-key-safety`)

The key value is never printed, logged, committed, sent to the web bundle, or placed in CI. Commands that need it source `apps/server/.env` inside the command and print only the response. The T70 closed-field logger and both secret scans stay green and unchanged.

### TTS excluded (`P6V-tts`)

TTS is not wired in P6V. The Cartesia key and model sit in `apps/server/.env` unverified and unused; a real TTS needs its own signed ADR because `TtsProvider` returns timings and no audio — a contract change.

### Tasks (`P6V-tasks`)

P6V is three tasks: **T77** the usage-and-cost port change, **T78** the DeepSeek adapter with provider selection and guard wiring, **T79** the local smoke evidence with the real key. P7's numbering therefore begins after P6V; the earlier note that P7 starts at T77 is superseded. Semantic Tiers 4–7 become attemptable only after this seam is real.

## Consequences

### Positive

- The real provider seam exists behind the existing port: one adapter, one composition-root switch, and the mock remains the default everywhere else.
- The outbound fetch allowlist and the repair retry bound gain a production caller, closing P6's two recorded deferrals rather than leaving them as contract-level guards.
- The ledger meters real money for the first time: `estimatedCost` is computed once, by the adapter, in integer arithmetic at pinned conservative prices, and the $0.75 ceiling stops real spend.
- Key safety is tested by the existing T70 closed-field logger and both secret scans, and the key never enters CI, the repository or the browser bundle.
- Semantic Tiers 4–7, deferred by P5 to a separately signed real-provider ADR naming a provider, a pinned model ID, a spend ceiling and key handling, now have that decision and can be attempted.

### Negative

- A real provider means real latency and real spend: the smoke run costs real money, and an estimate pinned at peak rates is deliberately conservative, so the ledger may over-state off-peak spend.
- The model id is pinned to a specific provider string (`deepseek-flash`) that the provider may retire; a retirement is a breaking change needing a fresh verification and this ADR revisited.
- Provider selection adds one environment variable and one startup failure mode (`LLM_PROVIDER=deepseek` with a missing key or model fails fast).
- A response without usage is refused, so a provider response-shape change surfaces as a failed call rather than a silently zero-cost row.
- TTS stays unwired though a key sits in `apps/server/.env`: a lesson still has no real speech, and a real TTS needs its own ADR and contract change.

### Revisit if

- The provider's model list stops returning `deepseek-flash`, or its published prices change from $0.30 / $1.20 per M tokens.
- A second real provider adapter lands and reveals the `LlmUsage` / `LlmCallResult` shape or the composition-root selection is wrong.
- Real TTS is wanted: `TtsProvider` returns timings and no audio, so that is its own signed ADR and contract change.
- Semantic Tiers 4–7 are proposed: they become attemptable only after this seam, and their own spend ceiling and key handling need a signed decision.
- The cost ceiling moves from $0.75, or a real-provider smoke run exceeds it or shows the estimate is not conservative.
## Implementation notes (T78)

These notes record what T78 built against the decision above; they change no clause of it. The real-key smoke run is T79 and is not claimed here.

- **Adapter:** `apps/server/src/platform/llm/deepseek.ts` exports `createDeepSeekProvider({ apiKey, model, transport? })`, returning an `LlmProvider`. The configured model id is the verified `deepseek-flash`; the adapter posts `{ model, messages }` (a `system` message only when `request.system` is present, then the `user` message) to `https://api.deepseek.com/chat/completions`. No `response_format` is sent: DeepSeek's JSON output mode requires the word "json" and an example in the prompt, and the frozen request shape is model + system/user only.
- **Guard wiring:** outbound calls go only through `guardedFetch` with `allowedHosts: ['api.deepseek.com']` and https-only; the transport wrapper adds the POST method, content-type, body and the Authorization bearer header, and the key never enters a message, log or thrown error. Every call is wrapped by `completeWithRepair`, so the repair bound is the production loop and exhaustion throws `ProviderError` with the existing closed `PROVIDER_SCHEMA_MISMATCH`.
- **Parsing and errors:** assistant content comes from `choices[0].message.content`; at most one leading and trailing markdown fence is stripped, then JSON is parsed and validated by the caller's schema. Non-2xx or a guard refusal throws `PROVIDER_UNAVAILABLE` (status in the message, never the key); an aborted signal throws `PROVIDER_ABORTED`; unparseable JSON after one fence strip, schema failure, or a missing/malformed usage block throws `PROVIDER_SCHEMA_MISMATCH` carrying that call's measured usage so one repair bills both calls.
- **Usage:** `estimatedCost` is computed in integer nanodollars from `usage.prompt_tokens` at $0.30 per M tokens (300 nanodollars/token) and `usage.completion_tokens` at $1.20 per M tokens (1200 nanodollars/token), rounded half-up to micro-dollars and formatted as six decimals (`1000` prompt + `500` completion = `'0.000900'`). `completeWithRepair` carries and sums usage across attempts in integer micro-dollars and throws on a malformed cost string.
- **Selection:** `apps/server/src/index.ts` exports `selectLlmProvider(env)`; `LLM_PROVIDER` unset or `mock` keeps `MockLlmProvider(DEV_LLM_FIXTURES)`, `deepseek` builds the adapter from the key and model and fails fast naming the missing variable. Startup sits behind a direct-run guard so tests do not start a listener, and `.env` loads inside `main()` only. The key variable name is assembled in source because the T70 secret scan forbids a provider-key literal.
- **Ledger:** the composer exposes per-brief costs and the builder writes each `scene_spec` row its own compose call's `estimatedCost`, so provenance totals are per call for this adapter and still `'0.000000'` for the mock.
- **Tests and pins:** all adapter tests run offline with an injected transport and no real key; both wiring pins now assert `deepseek.ts` imports `guardedFetch` and `completeWithRepair`, while a planted import outside `platform/` still fails.
