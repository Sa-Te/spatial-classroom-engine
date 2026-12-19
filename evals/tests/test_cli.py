import json
import re
import socket
import threading
import tomllib
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

import httpx
import pytest

from sce_evals import cli
from sce_evals.checks import TIER_REGISTRY, Check, CheckResult

EVALS_ROOT = Path(__file__).resolve().parents[1]
ENV_ALLOWED = frozenset({"SCE_EVAL_BASE_URL", "SCE_EVAL_DATABASE_URL"})

_ENV_PATTERNS = (
    re.compile(r"os\.environ\s*\[\s*[\"']([^\"']+)[\"']\s*\]"),
    re.compile(r"os\.environ\.get\s*\(\s*[\"']([^\"']+)[\"']"),
    re.compile(r"os\.getenv\s*\(\s*[\"']([^\"']+)[\"']"),
)
_SUBPROCESS_PATTERN = re.compile(
    r"(?m)^\s*(?:import|from)\s+subprocess\b|\bsubprocess\s*\.|\bos\.system\s*\("
    r"|\bos\.popen\s*\(|\b(?:subprocess|popen|system)\b[^\n]*(?:pnpm|npx|node)\b"
)
_TS_PATTERN = re.compile(r"(?m)@sce/|^\s*(?:from|import)\s+[^\n]*\.ts\b")
_SECRET_PATTERNS = (
    re.compile(r"sk-[A-Za-z0-9_-]{16,}"),
    re.compile(r"AIza[0-9A-Za-z_-]{20,}"),
    re.compile(r"AKIA[0-9A-Z]{16}"),
    re.compile(r"-----BEGIN [A-Z ]*PRIVATE KEY-----"),
    re.compile(r"xox[baprs]-[A-Za-z0-9-]{10,}"),
    re.compile(r"(?i)(api[_-]?key|secret|token|password)\s*[:=]\s*[\"'][^\"']{8,}[\"']"),
)
_CREDENTIAL_FILE_PATTERN = re.compile(
    r"\bload_dotenv\b|\bdotenv\b|open\s*\([^)\n]*\.env|Path\s*\([^)\n]*\.env|[\"']\.env[\"']"
)


def scan_source_text(text: str, filename: str) -> list[str]:
    findings: list[str] = []
    if _SUBPROCESS_PATTERN.search(text):
        findings.append(f"{filename}: subprocess or package-manager shell-out")
    if _TS_PATTERN.search(text):
        findings.append(f"{filename}: TypeScript import or @sce/ reference")
    for pattern in _ENV_PATTERNS:
        for name in pattern.findall(text):
            if name not in ENV_ALLOWED:
                findings.append(f"{filename}: disallowed environment read {name}")
    stripped = text
    for pattern in _ENV_PATTERNS:
        stripped = pattern.sub("", stripped)
    if "os.environ" in stripped or "os.getenv" in stripped or re.search(r"\benviron\b", stripped):
        findings.append(f"{filename}: unscanned environment access")
    if any(pattern.search(text) for pattern in _SECRET_PATTERNS):
        findings.append(f"{filename}: secret-looking literal")
    if _CREDENTIAL_FILE_PATTERN.search(text):
        findings.append(f"{filename}: credential file read")
    return findings


def scan_tree(root: Path) -> list[str]:
    findings: list[str] = []
    for path in sorted(root.rglob("*.py")):
        parts = set(path.relative_to(root).parts)
        if "tests" in parts or ".venv" in parts or "__pycache__" in parts:
            continue
        findings.extend(scan_source_text(path.read_text(encoding="utf-8"), str(path)))
    return findings


def _ok_transport(calls: list[str] | None = None) -> httpx.MockTransport:
    def handler(request: httpx.Request) -> httpx.Response:
        if calls is not None:
            calls.append(request.url.path)
        return httpx.Response(200, json={"status": "ok"})

    return httpx.MockTransport(handler)


def _json_lines(output: str) -> list[dict[str, object]]:
    return [json.loads(line) for line in output.strip().splitlines()]


def test_python_pin_and_pyproject_constraints():
    assert (EVALS_ROOT / ".python-version").read_text(encoding="utf-8").strip() == "3.12"
    data = tomllib.loads((EVALS_ROOT / "pyproject.toml").read_text(encoding="utf-8"))
    assert data["project"]["requires-python"] == ">=3.12"
    deps = data["project"]["dependencies"]
    assert len(deps) == 2
    assert deps[0].lower().startswith("httpx")
    assert deps[1].lower().startswith("psycopg[binary]")
    dev = data["dependency-groups"]["dev"]
    assert len(dev) == 1 and dev[0].lower().startswith("pytest")
    assert data["tool"]["pytest"]["ini_options"]["testpaths"] == ["tests"]


def test_registry_registers_health_mechanical_tiers_and_instrument():
    assert list(TIER_REGISTRY) == ["health", "0", "1", "2", "3", "instrument"]
    assert [check.name for check in TIER_REGISTRY["health"]] == ["health"]
    assert [check.name for check in TIER_REGISTRY["0"]] == ["tier0.contract"]
    assert [check.name for check in TIER_REGISTRY["1"]] == ["tier1.determinism"]
    assert [check.name for check in TIER_REGISTRY["2"]] == ["tier2.physics"]
    assert [check.name for check in TIER_REGISTRY["3"]] == ["tier3.grounding"]
    assert [check.name for check in TIER_REGISTRY["instrument"]] == ["instrument.self_test"]


def test_health_passes_exits_0_and_prints_json_lines(capsys):
    rc = cli.main(["--tier", "health", "--base-url", "http://eval.test"], transport=_ok_transport())
    assert rc == 0
    lines = _json_lines(capsys.readouterr().out)
    assert len(lines) == 2
    check_line, summary_line = lines
    assert check_line["check"] == "health"
    assert check_line["status"] == "pass"
    assert summary_line == {
        "summary": True,
        "tiers": ["health"],
        "checks": 1,
        "passed": 1,
        "failed": 0,
    }


def test_registered_failing_check_exits_1(monkeypatch, capsys):
    monkeypatch.setitem(
        TIER_REGISTRY,
        "failing",
        (Check("failing", lambda client: CheckResult("failing", False, "planted failure")),),
    )
    rc = cli.main(["--tier", "failing", "--base-url", "http://eval.test"], transport=_ok_transport())
    assert rc == 1
    lines = _json_lines(capsys.readouterr().out)
    assert lines[0]["check"] == "failing"
    assert lines[0]["status"] == "fail"
    assert lines[-1]["summary"] is True
    assert lines[-1]["passed"] == 0
    assert lines[-1]["failed"] == 1


def test_health_non_200_exits_1(capsys):
    transport = httpx.MockTransport(lambda request: httpx.Response(503, json={"status": "degraded"}))
    rc = cli.main(["--tier", "health", "--base-url", "http://eval.test"], transport=transport)
    assert rc == 1
    lines = _json_lines(capsys.readouterr().out)
    assert lines[0]["status"] == "fail"


def test_health_malformed_json_exits_1(capsys):
    transport = httpx.MockTransport(lambda request: httpx.Response(200, text="not json"))
    rc = cli.main(["--tier", "health", "--base-url", "http://eval.test"], transport=transport)
    assert rc == 1
    lines = _json_lines(capsys.readouterr().out)
    assert lines[0]["status"] == "fail"


def test_unknown_tier_exits_2_and_names_known_set(capsys):
    calls: list[str] = []
    rc = cli.main(["--tier", "nope", "--base-url", "http://eval.test"], transport=_ok_transport(calls))
    assert rc == 2
    captured = capsys.readouterr()
    assert "nope" in captured.err
    assert "known tiers: 0, 1, 2, 3, health, instrument" in captured.err
    assert captured.out == ""
    assert calls == []


def test_empty_tier_name_exits_2(capsys):
    rc = cli.main(["--tier", "health,", "--base-url", "http://eval.test"], transport=_ok_transport())
    assert rc == 2
    assert "tier" in capsys.readouterr().err


def test_missing_or_unknown_argument_exits_2():
    with pytest.raises(SystemExit) as missing:
        cli.main(["--base-url", "http://eval.test"])
    assert missing.value.code == 2
    with pytest.raises(SystemExit) as unknown_flag:
        cli.main(["--tier", "health", "--bogus"])
    assert unknown_flag.value.code == 2


def test_invalid_base_url_exits_2(capsys):
    rc = cli.main(["--tier", "health", "--base-url", "not-a-url"], transport=_ok_transport())
    assert rc == 2
    assert "base-url" in capsys.readouterr().err


def test_unreachable_server_exits_3(capsys):
    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("connection refused", request=request)

    rc = cli.main(
        ["--tier", "health", "--base-url", "http://eval.test"],
        transport=httpx.MockTransport(handler),
    )
    assert rc == 3
    captured = capsys.readouterr()
    assert "transport" in captured.err
    assert "eval.test" not in captured.err
    assert captured.out == ""


def test_base_url_defaults_to_environment_variable(monkeypatch, capsys):
    monkeypatch.setenv("SCE_EVAL_BASE_URL", "http://env-host.test:8081")

    def handler(request: httpx.Request) -> httpx.Response:
        assert request.url.host == "env-host.test"
        assert request.url.port == 8081
        return httpx.Response(200, json={"status": "ok"})

    rc = cli.main(["--tier", "health"], transport=httpx.MockTransport(handler))
    assert rc == 0
    assert _json_lines(capsys.readouterr().out)[-1]["failed"] == 0


def test_comma_separated_tiers_run_in_order(monkeypatch, capsys):
    monkeypatch.setitem(
        TIER_REGISTRY,
        "extra",
        (Check("extra", lambda client: CheckResult("extra", True, "ok")),),
    )
    rc = cli.main(["--tier", "health,extra", "--base-url", "http://eval.test"], transport=_ok_transport())
    assert rc == 0
    lines = _json_lines(capsys.readouterr().out)
    assert [line["check"] for line in lines[:-1]] == ["health", "extra"]
    assert lines[-1]["tiers"] == ["health", "extra"]


def test_all_alias_expands_to_every_registered_tier_in_registry_order(monkeypatch, capsys):
    # A replacement registry keeps this test about alias expansion order rather
    # than the real stateful tiers, which need SCE_EVAL_DATABASE_URL.
    monkeypatch.setattr(
        cli,
        "TIER_REGISTRY",
        {
            "health": TIER_REGISTRY["health"],
            "zeta": (Check("zeta", lambda client: CheckResult("zeta", True, "ok")),),
            "alpha": (Check("alpha", lambda client: CheckResult("alpha", True, "ok")),),
        },
    )
    rc = cli.main(["--tier", "all", "--base-url", "http://eval.test"], transport=_ok_transport())
    assert rc == 0
    lines = _json_lines(capsys.readouterr().out)
    assert [line["check"] for line in lines[:-1]] == ["health", "zeta", "alpha"]
    assert lines[-1]["tiers"] == ["health", "zeta", "alpha"]
    assert lines[-1]["checks"] == 3


def test_mixed_tier_list_with_all_preserves_order_and_dedupes(monkeypatch, capsys):
    monkeypatch.setattr(
        cli,
        "TIER_REGISTRY",
        {
            "health": TIER_REGISTRY["health"],
            "extra": (Check("extra", lambda client: CheckResult("extra", True, "ok")),),
        },
    )
    rc = cli.main(["--tier", "extra,all", "--base-url", "http://eval.test"], transport=_ok_transport())
    assert rc == 0
    lines = _json_lines(capsys.readouterr().out)
    assert [line["check"] for line in lines[:-1]] == ["extra", "health"]
    assert lines[-1]["tiers"] == ["extra", "health"]
    assert lines[-1]["checks"] == 2


def test_all_alias_still_rejects_unknown_tier_names(capsys):
    rc = cli.main(["--tier", "all,nope", "--base-url", "http://eval.test"], transport=_ok_transport())
    assert rc == 2
    assert "nope" in capsys.readouterr().err


def test_all_alias_with_empty_registry_exits_2_naming_misconfiguration(monkeypatch, capsys):
    calls: list[str] = []
    monkeypatch.setattr(cli, "TIER_REGISTRY", {})
    rc = cli.main(["--tier", "all", "--base-url", "http://eval.test"], transport=_ok_transport(calls))
    assert rc == 2
    captured = capsys.readouterr()
    assert "misconfiguration" in captured.err
    assert "registry is empty" in captured.err
    assert captured.out == ""
    assert calls == []


@contextmanager
def _stub_server(status: int, body: dict[str, object]):
    payload = json.dumps(body).encode("utf-8")

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self) -> None:  # noqa: N802
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)

        def log_message(self, format: str, *args: object) -> None:
            return

    server = HTTPServer(("127.0.0.1", 0), Handler)
    port = server.server_address[1]
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        yield port
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=5)


def test_stub_server_failing_health_fails_all_tier_with_exit_1(monkeypatch, capsys):
    monkeypatch.setenv(
        "SCE_EVAL_DATABASE_URL", "postgres://sce:sce_dev_password@localhost:5432/sce_eval"
    )
    with _stub_server(503, {"status": "degraded"}) as port:
        rc = cli.main(["--tier", "all", "--base-url", f"http://127.0.0.1:{port}"])
    captured = capsys.readouterr()
    assert rc == 1
    lines = _json_lines(captured.out)
    assert lines[0]["status"] == "fail"
    assert lines[-1]["tiers"] == ["health", "0", "1", "2", "3", "instrument"]
    assert lines[-1]["failed"] == 5
    probe = socket.socket()
    try:
        assert probe.connect_ex(("127.0.0.1", port)) != 0
    finally:
        probe.close()


def test_stub_server_passing_health_passes_health_tier_with_exit_0(capsys):
    with _stub_server(200, {"status": "ok"}) as port:
        rc = cli.main(["--tier", "health", "--base-url", f"http://127.0.0.1:{port}"])
    captured = capsys.readouterr()
    assert rc == 0
    lines = _json_lines(captured.out)
    assert lines[-1]["tiers"] == ["health"]
    assert lines[-1]["checks"] == 1
    assert lines[-1]["failed"] == 0


def test_health_endpoint_is_live_and_requires_ok_status(capsys):
    seen: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request.url.path)
        return httpx.Response(200, json={"status": "degraded"})

    rc = cli.main(["--tier", "health", "--base-url", "http://eval.test"], transport=httpx.MockTransport(handler))
    assert rc == 1
    assert seen == ["/health/live"]
    assert _json_lines(capsys.readouterr().out)[0]["status"] == "fail"


def test_source_hygiene_scan_is_clean():
    assert scan_tree(EVALS_ROOT) == []
    assert not (EVALS_ROOT / ".env").exists()
    assert (EVALS_ROOT / ".env.example").is_file()


def test_source_hygiene_scanner_positive_controls():
    subprocess_findings = scan_source_text("import subprocess\n", "planted.py")
    assert any("subprocess" in finding for finding in subprocess_findings)
    env_findings = scan_source_text('import os\nkey = os.environ["LLM_API_KEY"]\n', "planted.py")
    assert any("LLM_API_KEY" in finding for finding in env_findings)
    ts_findings = scan_source_text("import contract from '@sce/contracts'\n", "planted.py")
    assert any("TypeScript" in finding for finding in ts_findings)
    secret_findings = scan_source_text('api_key = "sk-abcdefghijklmnopqrstuvwx"\n', "planted.py")
    assert any("secret" in finding for finding in secret_findings)
    dotenv_findings = scan_source_text("import dotenv\n", "planted.py")
    assert any("credential" in finding for finding in dotenv_findings)
    allowed = scan_source_text(
        'import os\nurl = os.environ.get("SCE_EVAL_BASE_URL")\n'
        'db = os.environ.get("SCE_EVAL_DATABASE_URL")\n',
        "ok.py",
    )
    assert allowed == []


def test_source_hygiene_allowlist_is_exactly_the_two_eval_env_vars():
    assert ENV_ALLOWED == {"SCE_EVAL_BASE_URL", "SCE_EVAL_DATABASE_URL"}
    assert scan_source_text('import os\nv = os.environ["SCE_EVAL_DATABASE_URL"]\n', "ok.py") == []
    near_miss = scan_source_text(
        'import os\nv = os.environ.get("SCE_EVAL_DATABASE_URL_2")\n', "bad.py"
    )
    assert any("SCE_EVAL_DATABASE_URL_2" in finding for finding in near_miss)


def test_source_hygiene_scanner_catches_temporary_planted_file_then_removed():
    probe = EVALS_ROOT / "sce_evals" / "_planted_probe.py"
    try:
        probe.write_text(
            "import subprocess\nimport os\nkey = os.environ['LLM_API_KEY']\n",
            encoding="utf-8",
        )
        findings = scan_tree(EVALS_ROOT)
    finally:
        probe.unlink(missing_ok=True)
    assert any("subprocess" in finding for finding in findings)
    assert any("LLM_API_KEY" in finding for finding in findings)
    assert not probe.exists()
    assert scan_tree(EVALS_ROOT) == []


def test_fixtures_readme_states_ground_truth_rule():
    text = (EVALS_ROOT / "fixtures" / "README.md").read_text(encoding="utf-8")
    assert "derived from the code and owned by the tests" in text
    assert "owned by the named human" in text
    assert "ten labelled examples" in text
