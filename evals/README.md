# Evaluation harness

Black-box Python harness for Spatial Classroom Engine (ADR 0009). It calls a
running server over HTTP; it never imports TypeScript packages and never shells
out to pnpm. Pure-package unit tests stay in vitest.

## Tooling

Python 3.12 pinned by `.python-version`; `uv` with a committed `uv.lock`;
`pytest` as the only dev dependency; `httpx` as the only runtime dependency.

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

- `--tier` is a required comma-separated list of registry names. T63 registers
  one name: `health`. T65/T66 add tiers `0`, `1`, `2` and `3`.
- `--base-url` defaults to `SCE_EVAL_BASE_URL`, then `http://127.0.0.1:8081`.
  `SCE_EVAL_BASE_URL` is the only environment variable the harness reads; the
  harness never reads a `.env` file (see `.env.example`).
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
| 2 | Invalid request: unknown tier name, malformed tier list, or bad argument. |
| 3 | Server unreachable: the HTTP transport raised. |

The `health` check issues `GET {base}/health/live` and passes on HTTP 200 with a
JSON body whose `status` is `"ok"`. `/health/live` is chosen over
`/health/ready` because it needs no database.

## HTTP client

`sce_evals/http_client.py` owns the one `httpx` client: explicit connect timeout
of 10 s and read timeout of 30 s, no retries, and a typed
`EvalsTransportError` on transport failure. The CLI maps that error to exit 3.
The client never prints headers or environment values.

## Tests

All HTTP tests use `httpx.MockTransport`; the suite needs no network, no
database and no running server. `tests/test_cli.py` also scans the harness
source for forbidden TypeScript imports, subprocess/package-manager shell-outs,
environment reads other than `SCE_EVAL_BASE_URL`, secret-looking literals, and
credential file reads; planted positive controls prove the scanner is not
vacuous.

## Fixtures

See `fixtures/README.md` for the ground-truth ownership rule. No fixture data
files exist yet; they arrive with T67.
