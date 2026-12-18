"""Contract tests for the `evals` job in `.github/workflows/ci.yml` (T64).

No YAML dependency exists in `evals/pyproject.toml`, so these tests read the
workflow as text: job/trigger blocks are sliced by indentation and checked for
the frozen shape in `P5-evals-ci-shape`, `P5-evals-ci-no-db` and
`P5-evals-failure-proof`.
"""

import re
from pathlib import Path

CI_PATH = Path(__file__).resolve().parents[2] / ".github" / "workflows" / "ci.yml"


def _ci_text() -> str:
    return CI_PATH.read_text(encoding="utf-8")


def _job_block(text: str, job: str) -> str:
    lines = text.splitlines()
    start = next((index for index, line in enumerate(lines) if line == f"  {job}:"), None)
    assert start is not None, f"ci.yml has no job named {job}"
    end = len(lines)
    for index in range(start + 1, len(lines)):
        line = lines[index]
        if (
            line.startswith("  ")
            and not line.startswith("    ")
            and not line.lstrip().startswith("#")
            and line.rstrip().endswith(":")
        ):
            end = index
            break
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
    assert "uv run python -m sce_evals.cli --tier all" in job
    assert "services:" not in job
    assert "postgres" not in job.lower()
    assert "DATABASE_URL" not in job
    assert not re.search(r"(?<![\w])sce_eval(?![\w])", job)
    assert "db:migrate" not in job


def test_ci_evals_job_runs_steps_in_order_from_evals():
    job = _job_block(_ci_text(), "evals")
    markers = [
        "actions/checkout@v7",
        "actions/setup-node@v7",
        "node-version: 22",
        "corepack enable",
        "pnpm install --frozen-lockfile",
        "pnpm build",
        "astral-sh/setup-uv@v10.4.2",
        "uv sync --frozen",
        "Start the built server",
        "Wait for /health/live",
        "uv run python -m sce_evals.cli --tier all",
    ]
    missing = [marker for marker in markers if marker not in job]
    assert missing == [], f"evals job is missing: {missing}"
    indices = [job.index(marker) for marker in markers]
    assert indices == sorted(indices)
    assert job.count("working-directory: evals") >= 2


def test_ci_evals_job_triggers_and_has_no_path_filters():
    text = _ci_text()
    on_block = _on_block(text)
    assert "pull_request:" in on_block
    assert "push:" in on_block
    assert "branches: [main]" in on_block
    assert not re.search(r"(?m)^\s*paths(?:-ignore)?\s*:", text)
