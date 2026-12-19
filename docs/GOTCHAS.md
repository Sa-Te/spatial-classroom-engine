# GOTCHAS.md

**Repository destination:** `/docs/GOTCHAS.md` — repository root; the trap log.

**Companion documents:** [AGENTS.md](../AGENTS.md) — rules and invariants, [SETUP_AND_VERIFY.md](SETUP_AND_VERIFY.md) — machine setup and verification, [TECHNICAL_DESIGN.md](TECHNICAL_DESIGN.md) — architecture, contracts, and evaluations

A living list. Every entry has actually cost time, or will. Symptom first, because that is what you will search for.

**The rule:** if you lose more than fifteen minutes to something, add an entry in the same commit that fixes it. An entry earns its place by having a symptom someone would actually type into a search box.

## 1.1  How to read an entry

```text
### N. Title

SYMPTOM   what you actually saw, including the exact error text
CAUSE     the real reason, not the visible one
FIX       what to do
NEVER     the thing not to do, if there is an obvious wrong instinct
```

## 2  Environment and ports

### 2.1  Port 8080 is taken by an unrelated local service

**SYMPTOM** The app starts but the web page shows *“API unreachable at http://localhost:8080”*. EADDRINUSE in the server log if you try to bind it.

**CAUSE** An existing open-webui process owns 8080 on this machine and must keep running.

**FIX** The project’s canonical server port is **8081**, not 8080. Both sides must agree:

```dotenv
# apps/server/.env
PORT=8081

# .env  (root, read by the web app)
NEXT_PUBLIC_API_BASE_URL=http://localhost:8081
```

Verify both at once:

```bash
curl -i http://localhost:8081/health/live
```

**NEVER** Change only one of the two. A port mismatch looks exactly like a server crash, and you will debug the server for an hour.

### 2.2  localhost resolves to IPv6 and Postgres is not listening there

**SYMPTOM** ECONNREFUSED ::1:5432 even though docker compose ps shows the container healthy.

**CAUSE** Node resolves localhost to ::1 first; the container publishes on IPv4.

**FIX** Use 127.0.0.1 in DATABASE_URL, not localhost.

### 2.3  .env must exist in two places

**SYMPTOM** Server starts but readiness is always 503, or the web page cannot find the API base URL.

**CAUSE** The workspace has two env consumers: the web app reads root .env, the server reads apps/server/.env. Copying one is not copying both.

**FIX**

```bash
cp .env.example .env
cp apps/server/.env.example apps/server/.env
```

**NEVER** Commit either file. Both are gitignored; .env.example is the template and contains no working secret.

### 2.4  A broad .env.* deny also matches .env.example

**SYMPTOM** A coder cannot create or update `.env.example`, even though it contains no secret.

**CAUSE** The glob `.env.*` matches `.env.example`. A later broad allow can also silently override the deny because OpenCode permissions use last-match-wins.

**FIX** Deny `.env`, `.env.local`, and `.env.*.local`; allow `.env.example` explicitly. Put the specific rule after the broad one so last-match-wins resolves to the intended effect.

**NEVER** Re-broaden the deny to `.env.*` and assume `.env.example` is safe. It is matched.

### 2.5  A passphrase-protected SSH key cannot be unlocked by an unattended session

**SYMPTOM** `git push` from an agent session fails with `git@github.com: Permission denied (publickey)`, sometimes preceded by `ssh_askpass: exec(/usr/bin/ssh-askpass): No such file or directory`. `gh auth status` looks healthy and `gh ssh-key list` shows the key, so the key appears registered and the diagnosis goes the wrong way.

**CAUSE** The private key is encrypted. Signing needs the passphrase, which needs a TTY or an ssh-agent. `SSH_AUTH_SOCK` is unset in the unattended process, so `ssh` selects the correct identity file and then cannot sign.

**FIX** Establish the cause before changing anything:

```bash
ssh-keygen -y -P "" -f ~/.ssh/id_ed25519   # "incorrect passphrase" = the key is encrypted
echo "$SSH_AUTH_SOCK"                      # empty = no agent in this process
gh ssh-key list                            # the key is usually already registered
```

Then load the agent in the shell that will push (`eval "$(ssh-agent -s)" && ssh-add ~/.ssh/id_ed25519`), or push once over HTTPS without touching the remote:

```bash
git -c credential.helper='!gh auth git-credential' push https://github.com/<owner>/<repo>.git <branch>
```

**NEVER** Re-register the key as a first reaction, and never `git remote set-url` as a workaround. The key was already on the account, so re-adding changes nothing and buries the real cause; and the remote is documented as SSH.

### 2.6  An explicit-URL fetch prunes origin/main when fetch.prune is on

**SYMPTOM** `git fetch <url> main:refs/remotes/origin/main` prints `- [deleted] (none) -> origin/main` before recreating it, so the next command sees a missing ref or a fast-forward that refuses.

**CAUSE** `fetch.prune=true` is set globally (`SETUP_AND_VERIFY.md` §4.1). Pruning applies to the destination namespace even when the source is an explicit URL rather than `origin`.

**FIX**

```bash
git -c fetch.prune=false -c credential.helper='!gh auth git-credential' fetch https://github.com/<owner>/<repo>.git main:refs/remotes/origin/main
```

**NEVER** Treat the delete as harmless and continue. Re-fetch with pruning off before branching or merging.

# 3  Build and TypeScript

### 3.1  A doubled quote in tsconfig.json reports as a Next.js config error

**SYMPTOM**

```text
Failed to transpile "next.config.ts"
```

…even though next.config.ts is perfectly valid.

**CAUSE** apps/web/tsconfig.json contained ""noUncheckedIndexedAccess": true, — one extra quote made the file invalid JSON. Next reads tsconfig.json while transpiling its own config, so the error names the wrong file.

**FIX** Validate JSON before trusting an error message that points elsewhere:

```bash
node -e "JSON.parse(require('fs').readFileSync('apps/web/tsconfig.json','utf8'))"
```

**NEVER** Start rewriting next.config.ts because the message says so. The message names the file that *triggered* the read, not the file that is broken.

**Lesson worth keeping:** when a config error names a file you did not edit, suspect the file it imported.

### 3.2  tsc fails in CI on generated Next.js types that only exist after a build

**SYMPTOM** Locally green, CI red with missing LayoutProps or similar generated types. Or tsc passes on your machine only because .next happens to exist.

**CAUSE** Next generates type helpers during next typegen / next build. A fresh clone has none.

**FIX** The web typecheck script must generate first:

```json
"typecheck": "next typegen && tsc --noEmit"
```

**NEVER** Commit .next or rely on it being present.

### 3.3  Next’s dev type validator breaks tsc under strict unused checks

**SYMPTOM** tsc reports unused imports in .next/dev/.../validator.ts, a file you never wrote.

**CAUSE** Next writes generated dev files into .next/dev, and noUnusedLocals applies to them.

**FIX** Exclude generated output from the tsconfig include:

```json
"exclude": ["node_modules", ".next", ".next/dev"]
```

### 3.4  Prettier fails on next-env.d.ts

**SYMPTOM** pnpm check fails in the format step on a file you did not create.

**CAUSE** Next regenerates next-env.d.ts with its own formatting.

**FIX** Add it to .prettierignore. Never reformat a generated file, and never delete it.

### 3.5  Next 16 Cache Components rejects a deliberately dynamic fetch during prerender

**SYMPTOM** Build fails with a prerender error about a blocking, uncached data access on a page that must stay dynamic.

**CAUSE** Cache Components expects every access to be cacheable or explicitly dynamic. A health check must never be cached.

**FIX** Declare the route dynamic:

```ts
export const instant = false;
```

…and keep cache: ‘no-store’ on the fetch itself.

**NEVER** “Fix” it by caching the health response. A cached health check is a lie.

### 3.6  pnpm build-script allowlists changed names between major versions

**SYMPTOM** A dependency that needs a postinstall step (esbuild, native modules) silently does not build, or pnpm warns about ignored build scripts.

**CAUSE** The config key for permitting dependency build scripts has changed across pnpm majors (historically onlyBuiltDependencies, now allowBuilds in newer releases).

**FIX** Check the actual version before editing config:

```bash
pnpm -v
```

Then use the key that version documents. Record the answer here once verified. If a native module misbehaves, pnpm rebuild &lt;pkg&gt; is the fastest check.

### 3.7  The Next scaffold generates its own AGENTS.md

**SYMPTOM** Two competing instruction files, and the agent starts following the generated one.

**CAUSE** create-next-app writes apps/web/AGENTS.md.

**FIX** Delete it and gitignore the path so it never returns. One constitution, at the root.

### 3.8  The generic `build/` ignore pattern hides a source module named build

**SYMPTOM** New files under `apps/server/src/modules/build/` never appear in `git status`; a `git add` of the module silently commits nothing, and `git check-ignore -v` is the only clue.

**CAUSE** `.gitignore` carried a bare `build/`, which matches any directory named `build` at any depth, not just a root-level build output.

**FIX** Anchor the pattern as `/build/` so it only matches the repository-root output directory. `git add -f` is a workaround, not a fix: the next new file in the module is hidden again. Re-run `git check-ignore -v <path>` after narrowing the pattern to prove the path is no longer ignored.

### 3.9  `jsdom` fetch mocks hide a missing CORS allowlist

**SYMPTOM** The first real browser call to the server fails at preflight (`OPTIONS`) or the browser blocks a response with no `Access-Control-Allow-Origin`, while every JS test passed because the tests mocked `fetch` in jsdom.

**CAUSE** jsdom and a mocked `fetch` never apply a browser origin policy. A test from one origin can call another origin freely, so a server with no CORS headers looks green until a browser at `http://localhost:3000` calls `http://localhost:8081`. Every P1-P4 task declared "no CORS" and the Playwright e2e never called the API, so this was the first real browser-to-server call.

**FIX** Register `@fastify/cors` in `apps/server/src/app.ts` `buildApp` before every route, including `/health/*`, with an explicit origin allowlist parsed from `CORS_ORIGINS` (comma separated, trimmed, default `http://localhost:3000`), `credentials: false`, methods `GET, POST, OPTIONS`, allowed header `Content-Type` and `maxAge: 600`. Add `CORS_ORIGINS` to both `apps/server/.env.example` and the root `.env.example`, plus the local untracked `apps/server/.env` per §2.3. Test a real `OPTIONS` preflight and GET responses through `app.inject` with an explicit `Origin` header, including a foreign origin and an unknown path.

**NEVER** Widen the allowlist to `*` or enable credentials to make a failing browser call pass, and never treat a jsdom test with mocked `fetch` as evidence that browser CORS works.

### 3.10  The dev server has no mock LLM fixtures, so every local build fails at research

**SYMPTOM** Running the dev server, a session's build streams `queued → researching → failed` with payload `{"code":"RESEARCH_FAILED","message":"the RESEARCH_FAILED stage failed"}`, while the pipeline tests pass.

**CAUSE** The dev composition root (`apps/server/src/index.ts`) constructed `new MockLlmProvider({})` with an empty fixture registry. Every test supplies its own fixture registry, so the gap between “the pipeline works” and “the server has fixtures” never showed up.

**FIX** Supply deterministic dev fixtures from the composition root: `apps/server/src/platform/llm/dev-fixtures.ts` exports `DEV_LLM_FIXTURES` for all six LLM kinds (`research`, `plan`, `compose`, `direct`, `tutor`, `notes`), and `index.ts` passes it to `new MockLlmProvider(DEV_LLM_FIXTURES)`. Do not add defaults inside `MockLlmProvider` (`P2-mock-fixtures`); the mock still ships no fixtures and tests still pass their own registry.

**NEVER** Assume a green pipeline test proves the dev server has fixtures: the test builds its own registry, so an empty composition-root registry passes every test and fails every local build.

### 3.11  Firefox reports a `file:///` Security Error loading source maps under Turbopack dev

**SYMPTOM** In Firefox, clicking Resume from `/sessions/<id>` logs `Security Error: Content at http://localhost:3000/sessions/<id> may not load or link to file:///` in the console, which looks like the page link is broken.

**CAUSE** Firefox DevTools with source maps enabled fetches the `sources` listed in Turbopack's dev `.js.map` files under `apps/web/.next/dev/static/chunks/`, which contain `"sources":["file:///<repo-root>/..."]`. The page itself has no `file:` link: the Resume anchor is `/player?at=0`, and Chromium navigates to `http://localhost:3000/player?at=0` cleanly. The warning names the page URL, not the URL DevTools tried to fetch, so it reads like a page bug when it is a source-map fetch.

**FIX** Run `apps/web` dev through webpack: `"dev": "next dev --webpack --port 3000"` in `apps/web/package.json`; leave `build` and `start` on the default bundler. Webpack's dev tool is inline `eval-source-map` with `webpack-internal://` sources and embedded `sourcesContent`, so no `file:///` map sources are served. `next build --webpack` compiles cleanly with `cacheComponents` and `partialPrefetching` enabled, and a webpack dev server checked on port 3011 served `/player?at=0` with HTTP 200, zero `file:///` matches, zero `.map` files under `.next/dev/static/chunks`, and `webpack-internal` present in the chunks.

**NEVER** Silence the console warning, disable source maps globally, or assume an app link bug without checking the actual `href` and the dev source maps.

### 3.12  THREE.Clock deprecation warning from @react-three/fiber's Canvas

**SYMPTOM** Loading `/player` logs `THREE.Clock: This module has been deprecated. Please use THREE.Timer instead.` with the stack rooted at `ReferenceScene` (`apps/web/src/features/player/scene.tsx`) inside `<Canvas>`.

**CAUSE** `@react-three/fiber@9.8.2` constructs `new THREE.Clock()` internally in `createStore`, and `three@0.187.0` deprecates `Clock` from r183 in favour of `Timer` (`Clock.js` warns). R3F exposes no Canvas or store option to inject a different clock.

**FIX** Pin `three` and `@types/three` in `apps/web` to exact `0.182.0`, the last release before the r183 deprecation (`"three": "0.182.0"`, `"@types/three": "0.182.0"`); R3F's peer range is `three >=0.156`. With the pin, a Playwright Chromium run against the built `/player?at=0` captured every console message across load and the Resume hand-over and saw no `THREE.Clock` or `This module has been deprecated` message. The pin is temporary; revisit it when an `@react-three/fiber` release stops creating `THREE.Clock`.

**NEVER** Hide the warning by filtering `console.warn` or patching `THREE.Clock`.

### 3.13  Content clipped or blank in /player after the stage became 16:9

**SYMPTOM** After T57 gave `/player` a 16:9 stage, the reference scene looked cut off in the canvas: at `/player?at=1000` only top-edge slices of the board and Earth were visible at the top of the frame, and at `/player?at=4600` the frame was mostly white with a clipped dark board strip at the right, while other framings looked partly correct.

**CAUSE** The camera poses framed placeholder teacher anchors, not the visible content: `wideSideProfile` targeted `teacher.root` (y = 0, the feet) and `closeUpFace` sat close enough to `teacher.eyes` that the 2.4 m board plane and the 1.2 m Earth sphere projected far outside the canvas, and `Teacher` renders no meshes while the visible board (y 0.4–2.8) and Earth (y 0.6–1.8) sit at eye level. Projected into the 1232x693 canvas in NDC, the board and Earth corners fell outside ±1, so only their edges showed.

**FIX** Reframe the pose values in `apps/web/src/features/player/scene-description.ts`: `wideSideProfile` targets `teacher.eyes`, `closeUpFace` uses a farther eye-level pose (`positionM: [-3.4, 1.8, 2.8]`, `fovDeg: 38`), and `mediumFront` and `overShoulderBoard` were adjusted (`[0, 1.7, 4.2]` fov 42 and `[3, 1.9, 2.6]` fov 42) while `wideHighAngle` already fitted. `scene-description.test.ts` adds the `camera frame fit` test projecting the board corners and Earth extremes into NDC for all five framings (|x|, |y| <= 0.95), and both goldens were regenerated.

**NEVER** Tune a camera pose by eyeballing one golden alone; project the scene bounds into NDC and check both goldens.

### 3.14 A raw screenshot right after rAF catches an unpainted WebGL frame

**SYMPTOM** `player.spec.ts` test 3 failed in CI with `expect(Buffer.compare(firstBuffer, secondBuffer)).not.toBe(0)` seeing two identical buffers, while tests 1 and 2 matched the distinct goldens and the test passed locally twice under `CI=1`.

**CAUSE** Test 3 called `page.screenshot()` straight after `assertWebGlCanvas` and two `requestAnimationFrame` ticks. On the slower CI SwiftShader run the WebGL canvas had not painted yet, so both raw screenshots were blank and identical. `expect(page).toHaveScreenshot(...)` in tests 1 and 2 hides the same race by retrying until the painted frame matches its golden.

**FIX** In test 3, await `expect(page).toHaveScreenshot('player-at-1000.png')` and `expect(page).toHaveScreenshot('player-at-4600.png')` before capturing each raw buffer. The matcher retries until the painted frame is stable, so the two buffers differ because the goldens differ.

**NEVER** Treat a raw `page.screenshot()` taken right after `waitForPaint` as painted-frame evidence; wait for the golden matcher or another painted-frame condition first.

## 4  Database

### 4.1  Drizzle’s migration journal lands in a non-public schema

**SYMPTOM** \dt shows app_meta but **not** __drizzle_migrations, so you cannot prove the migration was recorded.

**CAUSE** drizzle-kit defaults migrations.schema to drizzle, not public.

**FIX** Pin it explicitly in drizzle.config.ts:

```ts
export default defineConfig({
  schema: './src/db/schema.ts',
  out: './drizzle',
  dialect: 'postgresql',
  migrations: { schema: 'public', table: '__drizzle_migrations' },
  dbCredentials: { url: process.env.DATABASE_URL! },
});
```

Then re-apply from a clean volume, because the journal location changed:

```bash
docker compose down -v && pnpm db:up && pnpm db:migrate
```

**NEVER** Assume “no journal table” means “migration did not run”. Check both tables.

### 4.2  docker compose down -v deletes your local data

**SYMPTOM** Everything you seeded is gone.

**CAUSE** -v removes named volumes.

**FIX** Use plain docker compose down to stop and keep data. Use -v only when you intend a clean slate, and only ever against localhost.

### 4.3  Readiness and liveness are not the same question

**SYMPTOM** An orchestrator keeps restarting a healthy process, or traffic reaches a process that cannot serve it.

**CAUSE** One health endpoint answering two different questions.

**FIX** Keep them separate and test the separation:

- /health/live → is the process alive? Never touches dependencies, returns 200.

- /health/ready → can it serve traffic? Returns **503** when the database is unreachable.

Prove it by stopping Postgres and checking both:

```bash
docker compose stop postgres
curl -i localhost:8081/health/ready   # expect 503
curl -i localhost:8081/health/live    # expect 200
docker compose start postgres
```

### 4.4  Drizzle hides the Postgres error behind a cause chain

**SYMPTOM** A duplicate key or a failed check arrives as a bare `DrizzleQueryError` — "Failed query: insert into …" — and `error.code` and `error.constraint` are both `undefined`. The test cannot tell 23505 from 23514, and cannot name the constraint that fired.

**CAUSE** `drizzle-orm` wraps the driver error instead of rethrowing it. The Postgres verdict (`code`, `constraint`, `detail`) sits on `error.cause`, and a driver or pool layer can put one more hop between them.

**FIX** Walk the cause chain with a bounded loop and read the field from the first level that carries it. `readErrorField` in `apps/server/src/db/test-database.ts` does exactly this, and the bound is part of the fix:

```ts
export function readErrorField(error: unknown, field: 'code' | 'constraint'): string | undefined {
  let current: unknown = error;
  for (let depth = 0; depth < 4; depth += 1) {
    if (typeof current !== 'object' || current === null) {
      return undefined;
    }
    const record = current as Record<string, unknown>;
    const value = record[field];
    if (typeof value === 'string') {
      return value;
    }
    current = record['cause'];
  }
  return undefined;
}
```

A cyclic `cause` would hang an unbounded walk, and a chain longer than four is a driver change worth seeing.

**NEVER** Assert on the outer error's `code` and conclude the constraint did not fire. The insert was refused; the verdict is one or two `cause` hops down.

## 5  Engine, 3D, and timing

### 5.1  Sixty-frames-per-second state in React state destroys the frame budget

**SYMPTOM** Stutter, dropped frames, and a component re-rendering thirty times a second.

**CAUSE** Per-frame values (camera, pose, cursor, parameter handles) pushed through useState or a context.

**FIX** Frame data lives in a mutable store read inside useFrame. React renders at UI frequency only — when a label, a message, or a control state actually changes.

**NEVER** “Optimise” by wrapping the hot path in useMemo. The problem is the re-render, not the identity.

### 5.2  Free browser speech synthesis has no word timestamps

**SYMPTOM** Gestures and cuts land late, early, or on the wrong word. The scene feels broken while every individual piece works.

**CAUSE** speechSynthesis fires start and end and nothing between. Word-anchored cues need per-word offsets.

**FIX** Use a TTS that emits word-boundary events behind the TtsProvider port. Fallback: proportional estimation from word lengths against measured audio duration, then hand-nudge — acceptable for a hand-authored reference scene, **not** acceptable as a permanent answer.

**NEVER** Build the cue resolver assuming timestamps exist. The port’s contract must make missing timings an explicit, typed case, not a silent zero.

### 5.3  A scale transition (dive-through) that is slightly wrong destroys spatial sense

**SYMPTOM** The learner loses track of where they are, and the scene reads as a glitch rather than a cut.

**CAUSE** Camera passing through geometry while near/far planes and FOV change without a matched swap point.

**FIX** Hand-author the reference implementation and treat it as the only approved one. Define exactly what interpolates: position, FOV, near/far, and which object is swapped at which instant. Golden-test it.

**NEVER** Let generated scenes use diveThrough until the reference passes. One good transition beats ten approximate ones.

### 5.4  Cue anchors that silently fall back to a default position

**SYMPTOM** The teacher points at empty space, occasionally.

**CAUSE** A missing anchor resolved to (0,0,0) instead of failing.

**FIX** A cue referencing an unknown anchor must fail validation with the anchor name and the cue ID. Loudly.

**NEVER** Add a default target. It converts a build error into a subtle, intermittent visual bug.

### 5.5  Model output arrives wrapped in markdown fences

**SYMPTOM** JSON parse error on output that looks perfectly correct in the log.

**CAUSE** ` `json ` fences around the payload.

**FIX** Strip fences at the parse boundary, retry once with a stricter instruction, then fail with the raw text attached. One retry, then loud failure.

## 6  Providers and cost

### 6.1  A model ID that worked last month is gone

**SYMPTOM** 404 or “model not found” from a provider that worked yesterday.

**CAUSE** Model identifiers are versioned and change. Provider catalogues differ from the vendor’s own docs.

**FIX** Never hardcode a guessed ID. Confirm with the provider’s model listing or OpenCode’s /models picker, then pin it in configuration. A release path never uses a floating latest alias.

### 6.2  Cost creeps in through the repair loop, not the main call

**SYMPTOM** A lesson costs several times the estimate.

**CAUSE** Each structured-output repair is a full extra call, and a failing prompt can repair five times.

**FIX** Bound the retries (one repair, then fail), log tokens per stage, and put a hard per-session ceiling in the ledger. Cheap models for repair and critic passes.

## 7  OpenCode and skills

### 7.1  Old agent frontmatter fields are ignored in V2

**SYMPTOM** Temperature or tool restrictions simply do not take effect.

**CAUSE** V2 deprecated top-level temperature, tools, permission, disable, and maxSteps in agent configuration.

**FIX** Use the current shapes: request.body for sampling parameters, permissions as an ordered rule list, and steps for the step ceiling.

**NEVER** Mix V1 and V2 fields and assume the newer one wins silently.

### 7.2  A skill that is not installed fails quietly

**SYMPTOM** An instruction says “use the X skill” and the agent proceeds without it.

**CAUSE** Skill IDs are path-derived and case-sensitive; a missing skill is simply not advertised.

**FIX** Ask OpenCode which skills it has before relying on one. If it is absent, say so and follow the written rule in AGENTS.md instead.

### 7.3  A stale code graph is worse than no graph

**SYMPTOM** graphify reports a function in a file that no longer exists.

**CAUSE** The graph was not rebuilt after a move or rename.

**FIX** graphify update . after any structural change. Treat graph edges as a map, never as evidence — read the file before claiming behaviour.

### 7.4  The reviewer's shell rules silently stopped applying in one session

**SYMPTOM** Every command the reviewer ran returned `Permission denied: shell`, including `pnpm test` and `pnpm typecheck`, which are explicitly allowed. **Counter:** every refusal that stopped a named command from running during a reviewer invocation, nested or standalone, whether the refusal was `Permission denied: shell` or a non-interactive auto-reject of an `ask` rule, whether or not a verdict was later issued. The count is **one hundred and sixty-six** — one hundred and twelve at the last snapshot, plus twenty-one across T19's review and its two delta reviews (fourteen; the T19 re-review had none), T20's review (one), T21's review (four), T22's review (one) and T23B's review (one); T23's review had none. T24's, T25A's and T25B's reviews had none; T26A's review had none; T26B's reviews had none; T27's review had none; T25B's standalone reviewer hit its step cap before the proving command and issued no verdict, which is an execution, not a refusal. The definition widened at the eighty-eight snapshot to count an auto-reject as a refusal, so the number includes what the old definition excluded; that explains the shape of the number, not the fault, which remains unestablished. The number is a snapshot as of the last docs commit and is not maintained between commits; the P3 sign-off (2026-12-05, PR A) was docs-only and added no reviewer run, so the count stood at one hundred and thirty-three; T29's reviews had none, T30's full review and judge had none, and T30's delta review auto-rejected one auxiliary `rg`, so the count stood at one hundred and thirty-four; T31's full review auto-rejected two auxiliary probes, its first delta rejected seven verify/lint/build/graphify commands (recorded as PARTIAL), and its second delta rejected one combined git probe, so the count stood at one hundred and forty-four; T32's review auto-rejected a combined proving command and a direct pnpm build (it ran pnpm verify instead), so the count stood at one hundred and forty-six; T32B's full review auto-rejected a combined proving command and a direct pnpm build, and its delta review auto-rejected one pnpm check (it ran pnpm verify instead), so the count stood at one hundred and forty-nine; T37's standalone reviewer auto-rejected the root `pnpm build` (it ran `pnpm --filter @sce/web build` and `pnpm --filter @sce/server build` instead, and the `pnpm --filter @sce/web test` split was allowed), while tests, typecheck, format:check and the per-app builds executed, so the count stood at one hundred and fifty; T42's standalone reviewer auto-rejected one combined snapshot/git probe and two `docker compose exec ... psql` probes, while tests, typecheck, format:check and migrate executed, and its verdict was PASS, so the count is one hundred and fifty-three. T42's standalone delta review auto-rejected one combined probe and two `git show | xxd` heading probes, so the count is one hundred and fifty-six. T43's standalone delta reviewer was re-invoked once after shell denials: the first delta invocation auto-rejected two git probes (one combined log/diff probe and `git --version`) and the second auto-rejected two combined `git -C` verification probes, so the count is one hundred and sixty. T44's standalone reviewer auto-rejected one `docker exec psql` probe and one combined `sha256sum` probe (both replaced with Node queries), so the count is one hundred and sixty-two. T45's standalone reviewer auto-rejected one combined read probe and its delta reviewer auto-rejected one combined pwd/status/log probe, so the count is one hundred and sixty-four. T46's standalone reviewer auto-rejected one combined `rg` probe, so the count is one hundred and sixty-five. T47's standalone reviewer auto-rejected one combined heading-diff probe, so the count is one hundred and sixty-six. Standalone processes have executed where nested invocations were denied; the cause is not established, so every review, delta review and retro review is delegated as a standalone process.

**CAUSE** Not established, and three probes ruled out the obvious answers. Run standalone through `opencode run --agent reviewer`, both `git status` and `pnpm typecheck` are allowed. Run as a nested subagent, it has been allowed in some probes; on 2026-11-28 three nested reviewer commands in one parent turn were all denied while a standalone probe and a standalone reviewer both executed. The frontmatter is clean — no tabs, no trailing spaces, no duplicated keys — and `opencode debug agents` reproduces the file's rules in order. The failures cluster on back-to-back reviewer invocations within one parent turn, which is a pattern, not a demonstrated cause.

**FIX** Treat it as a process failure, not a code finding. Delegate each review as its own standalone invocation, never chained onto a session that has already returned, and never widen the permissions — three probes showed the rules were already correct. If a denial appears, re-invoke once; if it repeats, stop and report to the human. CI still gives an independent execution of the suite, and the judge gives an independent opinion of the diff, but neither is a review. `.opencode/agents/*.md` has been edited by agents three times; agent config is now protected from agent edits, and a permissions edit is the first thing to suspect when a specific agent suddenly loses shell. **Bypassed rather than fixed (2026-11-29).** The architect's and reviewer's `shell "*"` rules became `ask`: an interactive session turns a denial into a prompt, but a standalone `opencode run` cannot ask, so it auto-rejects with `This non-interactive run cannot ask the user for permission` and the command still does not run. The allowlisted proving commands execute and the fault persists under a different message; the cause is still not established, and this entry stands as history.

**Updated 2026-12-17 (human direction).** Since 2026-12-17 every agent — coder, reviewer, delta review, retro review and judge — is delegated through the native subagent delegation tool. The standalone process (`opencode run --agent reviewer|judge ...`) is retained only as the recorded fallback for a shell denial: record the denial, make one fallback attempt for that review only, and report both attempts; the fallback is never the default and never silent. If denials appear under native delegation, the standalone rule reverts for read-only agents.

**NEVER** Widen the reviewer's permissions to "fix" it. Three probes showed the rules were already correct, and a wider allowlist would hide the real fault.

### 7.5  The .opencode/** guard covers the edit tool only

**SYMPTOM** An agent with `edit .opencode/** deny` and `edit opencode.json deny` can still rewrite those files with `printf > .opencode/agents/coder.md` or `sed -i`.

**CAUSE** Shell permission rules match command strings, not filesystem effects. A deny on the edit tool does not constrain a shell redirect, and no pattern reliably enumerates every way a shell can write a file.

**FIX** None by permission pattern. The guard stops the edit tool, which is how the config was previously changed; it is not complete. The diff and the pull request are the control, and agent-config changes are made by the human or with the human watching. Do not describe the guard as complete.

### 7.6  AGENTS.md is edit-denied to agents

**SYMPTOM** An agent asked to correct `AGENTS.md` cannot use the edit tool; the file is denied by `opencode.json`.

**CAUSE** The constitution is human-owned by design, and `AGENTS.md` is edit-denied to every agent. The shell can still write it, so the deny is a guardrail, not enforcement.

**FIX** Any agent-applied change to `AGENTS.md` must be human-authorised and disclosed in the pull-request body with the before and after. This has now happened twice.

### 7.7  Every agent was spawned with opencode run from a shell

**SYMPTOM** Any agent — coder, reviewer, delta review, retro review or judge — was spawned with `opencode run --agent ...` in a shell instead of the native subagent delegation tool.

**COST** No inherited context; every delegation re-reads the repository and task record; the delegation is invisible in the session, so the who-executed-what record loses its audit trail.

**FIX** Delegate every agent — coder, reviewer, delta review, retro review and judge — through the native subagent delegation tool. The standalone process (`opencode run --agent reviewer|judge ...`) is retained only as the recorded single fallback for a shell denial: record the denial, make one fallback attempt for that review only, and report both attempts.

**NEVER** Never fall back silently or make the fallback the default; if native delegation fails or is unavailable, stop and report to the human.

### 7.8  The judge returned silence instead of a verdict

**SYMPTOM** The judge returned no text on repeated invocations (four invocations in T60, two in T59, plus T54B and T55).

**COST** One pro-model call per silence (the judge is ~0.89/1.51 USD per M tokens), and four tenths of the judge calls in T60 were wasted.

**CAUSE** The 8-step cap firing with no instruction to emit a partial verdict, and a delegation block that had grown to include the narrative.

**FIX** Emit-first rule (steps 12, `VERDICT: NO VERDICT — budget exhausted after deciding C1–Cn` on budget exhaustion), compact delegation block (diff range, at most ten claims, required output, never the narrative), one retry maximum on silence; a second silence is recorded as an execution without verdict.

### 7.9  A subagent returned no text instead of a result

**SYMPTOM** A coder, reviewer or judge invocation returned blank text, at or near the step cap.

**COST** The task is re-delegated and the work is paid for twice; the architect cannot tell finished work from silence.

**CAUSE** The step cap was reached with no instruction to emit anything, and delegation blocks that had grown to include the narrative.

**FIX** Emit-first rule, higher step caps (coder 55, reviewer 20, judge 12), compact delegation blocks, one retry maximum.

**NEVER** Never read a blank return as approval, and never loop past one retry.

## 8  Process

### 8.1  “It works” without the command is not a report

**SYMPTOM** Confidence that evaporates on the next clean clone.

**CAUSE** Verifying from memory, or from a warm local state.

**FIX** Paste the command and its output. Run the fresh-clone check before declaring a milestone done.

### 8.2  Local green is not CI green

**SYMPTOM** “Works on my machine”, red on GitHub.

**CAUSE** Different OS, different Node, a missing lockfile entry, an env var that only exists locally.

**FIX** After every push, check the run for *your* commit before starting anything else. If local and CI disagree, CI is right.

### 8.3  Adding an entry

Copy the four-part shape. Be specific enough that the symptom is greppable. If you cannot name a symptom someone would search for, the entry probably belongs in an ADR instead.

### 8.4  Inserting text above a heading retypes the heading and loses its en spaces

**SYMPTOM** A diff that only adds a section shows the heading below the new text as both removed and re-added, although it looks identical. `--ignore-all-space` still reports it as changed.

**CAUSE** The headings in these documents use U+2002 between the number and the title. A writer that reproduces the heading from memory emits ASCII spaces, so the bytes change while the appearance does not.

**FIX** Never retype an existing line. Insert with a script anchored on the preceding line, or rebuild the file from `git show origin/main:<path>` and splice the new block in. Verify with `git diff origin/main -- <path>`: a pure insertion has no `-` lines.

**NEVER** Reformat or retype the heading you are inserting above. This has happened three times in this repository.
