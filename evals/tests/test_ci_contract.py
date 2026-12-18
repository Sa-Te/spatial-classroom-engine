"""Contract tests for the `evals` job in `.github/workflows/ci.yml` (T64, T65).

No YAML dependency exists in `evals/pyproject.toml`, so these tests read the
workflow as text: job/trigger blocks are sliced by indentation and checked for
the frozen shape in `P5-evals-ci-shape`, `P5-evals-ci-db`,
`P5-evals-stateful-guard` and `P5-evals-failure-proof`.
"""

import re
from pathlib import Path

CI_PATH = Path(__file__).resolve().parents[2] / ".github" / "workflows" / "ci.yml"

EXPECTED_CHECK_JOB = (
    "  check:\n"
    "    runs-on: ubuntu-latest\n"
    "    steps:\n"
    "      - uses: actions/checkout@v7\n"
    "      - uses: actions/setup-node@v7\n"
    "        with:\n"
    "          node-version: 22\n"
    "      - run: corepack enable\n"
    "      - run: pnpm install --frozen-lockfile\n"
    "      - run: pnpm check"
)

EXPECTED_TEST_JOB = (
    "  test:\n"
    "    runs-on: ubuntu-latest\n"
    "    services:\n"
    "      postgres:\n"
    "        image: postgres:16-alpine\n"
    "        env:\n"
    "          POSTGRES_USER: sce\n"
    "          POSTGRES_PASSWORD: sce_dev_password\n"
    "          POSTGRES_DB: sce_dev\n"
    "        ports:\n"
    "          - 5432:5432\n"
    "        options: >-\n"
    '          --health-cmd "pg_isready -U sce -d sce_dev"\n'
    "          --health-interval 5s\n"
    "          --health-timeout 5s\n"
    "          --health-retries 10\n"
    "    env:\n"
    "      DATABASE_URL: postgres://sce:sce_dev_password@localhost:5432/sce_dev\n"
    "    steps:\n"
    "      - uses: actions/checkout@v7\n"
    "      - uses: actions/setup-node@v7\n"
    "        with:\n"
    "          node-version: 22\n"
    "      - run: corepack enable\n"
    "      - run: pnpm install --frozen-lockfile\n"
    "      - run: pnpm db:migrate\n"
    "      - run: pnpm test"
)

EXPECTED_BUILD_JOB = (
    "  build:\n"
    "    runs-on: ubuntu-latest\n"
    "    steps:\n"
    "      - uses: actions/checkout@v7\n"
    "      - uses: actions/setup-node@v7\n"
    "        with:\n"
    "          node-version: 22\n"
    "      - run: corepack enable\n"
    "      - run: pnpm install --frozen-lockfile\n"
    "      - run: pnpm build"
)

EXPECTED_E2E_JOB = (
    "  e2e:\n"
    "    runs-on: ubuntu-latest\n"
    "    steps:\n"
    "      - uses: actions/checkout@v7\n"
    "      - uses: actions/setup-node@v7\n"
    "        with:\n"
    "          node-version: 22\n"
    "      - run: corepack enable\n"
    "      - run: pnpm install --frozen-lockfile\n"
    "      - run: pnpm --filter @sce/web exec playwright install --with-deps chromium\n"
    "      - run: pnpm build\n"
    "      - run: pnpm --filter @sce/web exec playwright test"
)


def _ci_text() -> str:
    return CI_PATH.read_text(encoding="utf-8")


def _job_block(text: str, job: str) -> str:
    lines = text.splitlines()
    start = next((index for index, line in enumerate(lines) if line == f"  {job}:"), None)
    assert start is not None, f"ci.yml has no job named {job}"
    end = len(lines)
    for index in range(start + 1, len(lines)):
        if re.fullmatch(r"  [A-Za-z0-9_-]+:", lines[index]):
            end = index
            break
    while end > start + 1 and (
        not lines[end - 1].strip() or lines[end - 1].lstrip().startswith("#")
    ):
        end -= 1
    return "\n".join(lines[start:end])


def _on_block(text: str) -> str:
    lines = text.splitlines()
    start = next((index for index, line in enumerate(lines) if line == "on:"), None)
    assert start is not None, "ci.yml has no top-level on: trigger block"
    end = len(lines)
    for index in range(start + 1, len(lines)):
        if lines[index] and not lines[index].startswith(" "):
            end = index
            break
    return "\n".join(lines[start:end])


def test_ci_evals_job_has_the_frozen_shape():
    job = _job_block(_ci_text(), "evals")
    assert "timeout-minutes: 10" in job
    assert "uses: astral-sh/setup-uv@v10.4.2" in job
    assert "uv sync --frozen" in job
    assert "run: uv run pytest" in job
    assert "uv run python -m sce_evals.cli --tier all" in job
    assert "image: postgres:16-alpine" in job
    assert "POSTGRES_DB: sce_eval" in job
    assert '--health-cmd "pg_isready -U sce -d sce_eval"' in job
    assert re.search(
        r"(?m)^      DATABASE_URL: postgres://sce:sce_dev_password@localhost:5432/sce_eval$",
        job,
    )
    assert re.search(
        r"(?m)^      SCE_EVAL_DATABASE_URL: postgres://sce:sce_dev_password@localhost:5432/sce_eval$",
        job,
    )
    assert "POSTGRES_DB: sce_dev" not in job
    assert not re.search(r"postgres://[^\s]+/sce_dev\b", job)
    assert "run: pnpm db:migrate" in job
    assert job.index("run: pnpm db:migrate") < job.index("name: Start the built server")
    assert job.index("run: uv run pytest") < job.index(
        "uv run python -m sce_evals.cli --tier all"
    )
    assert job.count("working-directory: evals") >= 3


def test_ci_evals_job_runs_steps_in_order_from_evals():
    job = _job_block(_ci_text(), "evals")
    markers = [
        "actions/checkout@v7",
        "actions/setup-node@v7",
        "node-version: 22",
        "corepack enable",
        "pnpm install --frozen-lockfile",
        "pnpm db:migrate",
        "pnpm build",
        "astral-sh/setup-uv@v10.4.2",
        "uv sync --frozen",
        "uv run pytest",
        "Start the built server",
        "Wait for /health/live",
        "uv run python -m sce_evals.cli --tier all",
    ]
    missing = [marker for marker in markers if marker not in job]
    assert missing == [], f"evals job is missing: {missing}"
    indices = [job.index(marker) for marker in markers]
    assert indices == sorted(indices)


def test_ci_evals_job_triggers_and_has_no_path_filters():
    text = _ci_text()
    on_block = _on_block(text)
    assert "pull_request:" in on_block
    assert "push:" in on_block
    assert "branches: [main]" in on_block
    assert not re.search(r"(?m)^\s*paths(?:-ignore)?\s*:", text)


def test_ci_other_jobs_are_unchanged_by_t65():
    text = _ci_text()
    jobs_text = text.split("\njobs:\n", 1)[1]
    assert re.findall(r"(?m)^  ([A-Za-z0-9_-]+):$", jobs_text) == [
        "check",
        "test",
        "build",
        "e2e",
        "evals",
    ]
    assert _job_block(text, "check") == EXPECTED_CHECK_JOB
    assert _job_block(text, "test") == EXPECTED_TEST_JOB
    assert _job_block(text, "build") == EXPECTED_BUILD_JOB
    assert _job_block(text, "e2e") == EXPECTED_E2E_JOB
