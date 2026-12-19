import copy
import json
import re
from fractions import Fraction
from pathlib import Path

import httpx
import pytest

from sce_evals import checks, cli
from sce_evals.checks import TIER_REGISTRY, check_instrument
from sce_evals.http_client import EvalsHttpClient
from sce_evals.judge_instrument import (
    MIN_EXAMPLES_PER_DIMENSION,
    agreement,
    evaluate_fixture,
    format_instrument_detail,
    stub_label,
)

EVALS_ROOT = Path(__file__).resolve().parents[1]
REPO_ROOT = EVALS_ROOT.parent
FIXTURE_PATH = EVALS_ROOT / "fixtures" / "labelled" / "rubric_labels.json"
NO_QUALITY_SENTENCE = (
    "No real model was called; this is a labelled-fixture instrument self-test "
    "and makes no quality claim."
)
DIMENSIONS = ("grounding", "level_appropriateness")


def load_fixture() -> dict[str, object]:
    return json.loads(FIXTURE_PATH.read_text(encoding="utf-8"))


def _json_lines(output: str) -> list[dict[str, object]]:
    return [json.loads(line) for line in output.strip().splitlines()]


def _no_call_transport(calls: list[str]) -> httpx.MockTransport:
    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(f"{request.method} {request.url.path}")
        return httpx.Response(500, json={"unexpected": "instrument tier called HTTP"})

    return httpx.MockTransport(handler)


def _degenerate_fixture() -> dict[str, object]:
    def examples(prefix: str, text: str) -> list[dict[str, object]]:
        return [
            {
                "id": f"{prefix}-{index:02d}",
                "text": f"{text} {index}",
                "humanLabel": True,
                "expectedStubLabel": True,
                "rationale": "Identical positive label on both sides for the degenerate case.",
            }
            for index in range(1, 11)
        ]

    return {
        "dimensions": {
            "grounding": {"examples": examples("grounding", "The cited packet states claim")},
            "level_appropriateness": {
                "examples": examples("level", "Imagine one everyday example")
            },
        }
    }


def test_fixture_has_exactly_two_dimensions_with_ten_examples_and_required_fields():
    data = load_fixture()
    assert isinstance(data, dict)
    assert set(data["dimensions"]) == set(DIMENSIONS)
    required = {"id", "text", "humanLabel", "expectedStubLabel", "rationale"}
    seen_ids: set[str] = set()
    for dimension in DIMENSIONS:
        examples = data["dimensions"][dimension]["examples"]
        assert len(examples) >= MIN_EXAMPLES_PER_DIMENSION
        human_labels = set()
        for example in examples:
            assert set(example) == required, example.get("id")
            assert isinstance(example["id"], str) and example["id"]
            assert isinstance(example["text"], str) and example["text"].strip()
            assert isinstance(example["humanLabel"], bool)
            assert isinstance(example["expectedStubLabel"], bool)
            assert isinstance(example["rationale"], str) and example["rationale"].strip()
            assert example["id"] not in seen_ids
            seen_ids.add(example["id"])
            human_labels.add(example["humanLabel"])
        assert human_labels == {True, False}, dimension


def test_stub_computed_labels_match_expected_stub_label_for_all_twenty_examples():
    data = load_fixture()
    checked = 0
    for dimension in DIMENSIONS:
        for example in data["dimensions"][dimension]["examples"]:
            computed = stub_label(dimension, example["text"])
            assert computed is example["expectedStubLabel"], (
                f"{example['id']}: computed {computed} != expected "
                f"{example['expectedStubLabel']}"
            )
            checked += 1
    assert checked == 20


def test_each_dimension_has_at_least_one_human_vs_stub_disagreement():
    data = load_fixture()
    for dimension in DIMENSIONS:
        disagreements = [
            example["id"]
            for example in data["dimensions"][dimension]["examples"]
            if example["humanLabel"] is not example["expectedStubLabel"]
        ]
        assert disagreements, f"{dimension} has no disagreement, raw agreement would be 1.0"


def test_stub_label_applies_documented_keyword_rule_per_dimension():
    assert stub_label("grounding", "According to the evidence packet, the shadow shortens.") is True
    assert stub_label("grounding", "Shadows lengthen near sunset.") is False
    assert stub_label("level_appropriateness", "Imagine the Sun as a lamp over a ball.") is True
    assert stub_label("level_appropriateness", "The photosphere radiates outward.") is False
    with pytest.raises(ValueError, match="unknown rubric dimension"):
        stub_label("other", "text")
    with pytest.raises(ValueError, match="non-empty"):
        stub_label("grounding", "   ")


def test_agreement_hand_computed_clean_example():
    # Hand computation for binary labels:
    # a = [T, T, F, F], b = [T, F, F, F]; n = 4, matches = 3
    # p_o = 3/4 = 0.75
    # p_a+ = 2/4 = 0.5, p_a- = 0.5; p_b+ = 1/4 = 0.25, p_b- = 0.75
    # p_e = (0.5 * 0.25) + (0.5 * 0.75) = 0.125 + 0.375 = 0.5
    # kappa = (p_o - p_e) / (1 - p_e) = (0.75 - 0.5) / 0.5 = 0.5
    result = agreement([True, True, False, False], [True, False, False, False])
    assert result == {"n": 4, "raw_agreement": 0.75, "kappa": 0.5}


def test_agreement_negative_controls_reject_mismatched_empty_and_non_bool_labels():
    with pytest.raises(ValueError, match="same length"):
        agreement([True], [True, False])
    with pytest.raises(ValueError, match="at least one"):
        agreement([], [])
    with pytest.raises(ValueError, match="boolean"):
        agreement([1, 0], [True, False])


@pytest.mark.parametrize("label", [True, False])
def test_agreement_degenerate_chance_term_one_reports_kappa_none_with_explicit_message(label):
    result = agreement([label] * 5, [label] * 5)
    assert result["n"] == 5
    assert result["raw_agreement"] == 1.0
    assert result["kappa"] is None
    assert "kappa_note" in result
    note = str(result["kappa_note"])
    assert "p_e=1" in note
    assert "None" in note
    assert "never 0.0 or NaN" in note


def test_evaluate_fixture_returns_exact_per_dimension_and_overall_metrics():
    results = evaluate_fixture(load_fixture())
    assert results["no_quality_claim"] == NO_QUALITY_SENTENCE
    assert results["dimensions"]["grounding"] == {
        "n": 10,
        "raw_agreement": 0.7,
        "kappa": float(Fraction(8, 23)),
    }
    assert results["dimensions"]["level_appropriateness"] == {
        "n": 10,
        "raw_agreement": 0.6,
        "kappa": 0.2,
    }
    assert results["overall"] == {
        "n": 20,
        "raw_agreement": 0.65,
        "kappa": float(Fraction(13, 48)),
    }


def test_flipping_grounding_02_human_label_changes_raw_and_kappa_with_exact_values():
    data = load_fixture()
    before = evaluate_fixture(data)
    items = data["dimensions"]["grounding"]["examples"]
    flipped = next(item for item in items if item["id"] == "grounding-02")
    assert flipped["humanLabel"] is True
    flipped["humanLabel"] = False
    after = evaluate_fixture(data)
    assert after["dimensions"]["grounding"] == {
        "n": 10,
        "raw_agreement": 0.8,
        "kappa": float(Fraction(7, 12)),
    }
    assert after["dimensions"]["grounding"]["raw_agreement"] != before["dimensions"]["grounding"]["raw_agreement"]
    assert after["dimensions"]["grounding"]["kappa"] != before["dimensions"]["grounding"]["kappa"]
    assert after["dimensions"]["level_appropriateness"] == before["dimensions"]["level_appropriateness"]
    assert after["overall"] == {
        "n": 20,
        "raw_agreement": 0.7,
        "kappa": float(Fraction(37, 97)),
    }


def test_evaluate_fixture_negative_controls_reject_malformed_fixtures():
    base = load_fixture()

    missing_dimension = copy.deepcopy(base)
    del missing_dimension["dimensions"]["level_appropriateness"]
    with pytest.raises(ValueError, match="exactly dimensions"):
        evaluate_fixture(missing_dimension)

    too_few = copy.deepcopy(base)
    too_few["dimensions"]["grounding"]["examples"] = too_few["dimensions"]["grounding"]["examples"][:9]
    with pytest.raises(ValueError, match="at least 10"):
        evaluate_fixture(too_few)

    wrong_expected = copy.deepcopy(base)
    first = wrong_expected["dimensions"]["grounding"]["examples"][0]
    first["expectedStubLabel"] = not first["expectedStubLabel"]
    with pytest.raises(ValueError, match="grounding-01"):
        evaluate_fixture(wrong_expected)

    bad_label = copy.deepcopy(base)
    bad_label["dimensions"]["grounding"]["examples"][0]["humanLabel"] = "yes"
    with pytest.raises(ValueError, match="boolean"):
        evaluate_fixture(bad_label)

    duplicate_id = copy.deepcopy(base)
    duplicate_id["dimensions"]["grounding"]["examples"][1]["id"] = "grounding-01"
    with pytest.raises(ValueError, match="duplicate"):
        evaluate_fixture(duplicate_id)

    with pytest.raises(ValueError, match="JSON object"):
        evaluate_fixture([])


def test_evaluate_fixture_degenerate_all_identical_labels_reports_none_not_zero_or_nan():
    results = evaluate_fixture(_degenerate_fixture())
    for dimension in DIMENSIONS:
        result = results["dimensions"][dimension]
        assert result["raw_agreement"] == 1.0
        assert result["kappa"] is None
        assert "p_e=1" in result["kappa_note"]
    assert results["overall"]["kappa"] is None
    assert results["overall"]["raw_agreement"] == 1.0
    detail = format_instrument_detail(results)
    assert "kappa=None" in detail
    assert "never 0.0 or NaN" in detail
    assert detail.count("kappa=None") == 3


def test_check_instrument_passes_and_makes_zero_http_calls():
    calls: list[str] = []
    with EvalsHttpClient("http://127.0.0.1:8081", transport=_no_call_transport(calls)) as client:
        result = check_instrument(client)
    assert result.name == "instrument.self_test"
    assert result.passed is True
    assert NO_QUALITY_SENTENCE in result.detail
    assert "dimensions=grounding,level_appropriateness; n=20;" in result.detail
    assert "grounding: n=10 raw=0.7000 kappa=0.3478;" in result.detail
    assert "level_appropriateness: n=10 raw=0.6000 kappa=0.2000;" in result.detail
    assert "overall: n=20 raw=0.6500 kappa=0.2708;" in result.detail
    assert calls == []


def test_cli_instrument_exits_0_without_database_url_or_server_and_prints_no_quality_sentence(monkeypatch, capsys):
    monkeypatch.delenv("SCE_EVAL_DATABASE_URL", raising=False)
    calls: list[str] = []
    rc = cli.main(
        ["--tier", "instrument", "--base-url", "http://127.0.0.1:8081"],
        transport=_no_call_transport(calls),
    )
    assert rc == 0
    assert calls == []
    lines = _json_lines(capsys.readouterr().out)
    check_line, summary_line = lines
    assert check_line["check"] == "instrument.self_test"
    assert check_line["status"] == "pass"
    assert NO_QUALITY_SENTENCE in check_line["detail"]
    assert "dimensions=grounding,level_appropriateness; n=20;" in check_line["detail"]
    assert summary_line == {
        "summary": True,
        "tiers": ["instrument"],
        "checks": 1,
        "passed": 1,
        "failed": 0,
    }


def test_cli_instrument_degenerate_fixture_exits_0_with_kappa_none_message(monkeypatch, tmp_path, capsys):
    fixture_path = tmp_path / "degenerate_labels.json"
    fixture_path.write_text(json.dumps(_degenerate_fixture()), encoding="utf-8")
    monkeypatch.setattr(checks, "INSTRUMENT_FIXTURE_PATH", fixture_path)
    monkeypatch.delenv("SCE_EVAL_DATABASE_URL", raising=False)
    calls: list[str] = []
    rc = cli.main(
        ["--tier", "instrument", "--base-url", "http://127.0.0.1:8081"],
        transport=_no_call_transport(calls),
    )
    assert rc == 0
    assert calls == []
    lines = _json_lines(capsys.readouterr().out)
    assert lines[0]["status"] == "pass"
    assert "kappa=None" in lines[0]["detail"]
    assert "chance agreement p_e=1" in lines[0]["detail"]
    assert "never 0.0 or NaN" in lines[0]["detail"]
    assert lines[-1]["failed"] == 0


def test_cli_instrument_invalid_fixture_fails_with_exit_1_and_named_error(monkeypatch, tmp_path, capsys):
    fixture_path = tmp_path / "broken_labels.json"
    fixture_path.write_text(
        json.dumps({"dimensions": {"grounding": {"examples": []}}}), encoding="utf-8"
    )
    monkeypatch.setattr(checks, "INSTRUMENT_FIXTURE_PATH", fixture_path)
    calls: list[str] = []
    rc = cli.main(
        ["--tier", "instrument", "--base-url", "http://127.0.0.1:8081"],
        transport=_no_call_transport(calls),
    )
    assert rc == 1
    assert calls == []
    lines = _json_lines(capsys.readouterr().out)
    assert lines[0]["status"] == "fail"
    assert NO_QUALITY_SENTENCE in lines[0]["detail"]
    assert "invalid rubric fixture" in lines[0]["detail"]


def test_registry_registers_instrument_after_tier3_and_it_is_not_stateful():
    assert list(TIER_REGISTRY) == ["health", "0", "1", "2", "3", "instrument"]
    assert [check.name for check in TIER_REGISTRY["instrument"]] == ["instrument.self_test"]
    assert "instrument" not in cli.STATEFUL_TIERS
    assert cli.STATEFUL_TIERS == frozenset({"0", "1", "2", "3"})


_PURITY_PATTERNS = (
    (
        "network",
        re.compile(
            r"(?m)^\s*(?:import|from)\s+(?:socket|httpx|requests|urllib|http)\b"
            r"|\b(?:socket|httpx|requests|urllib|http)\s*\."
        ),
    ),
    (
        "psycopg",
        re.compile(r"(?m)^\s*(?:import|from)\s+psycopg\b|\bpsycopg\s*\."),
    ),
    (
        "clock",
        re.compile(
            r"(?m)^\s*(?:import|from)\s+(?:time|datetime)\b"
            r"|\btime\s*\.\s*(?:time|monotonic|perf_counter)\b"
            r"|\bdatetime\s*\.\s*(?:now|utcnow)\b|\bnow\s*\("
        ),
    ),
    (
        "randomness",
        re.compile(
            r"(?m)^\s*(?:import|from)\s+(?:random|uuid|secrets)\b"
            r"|\b(?:random|secrets)\s*\."
        ),
    ),
    (
        "model",
        re.compile(
            r"(?m)^\s*(?:import|from)\s+(?:openai|anthropic|ollama|litellm|google|boto3"
            r"|transformers|torch|model|llm)\b"
            r"|\b(?:openai|anthropic|ollama|litellm)\s*\."
        ),
    ),
)


def scan_purity(text: str, filename: str = "judge_instrument.py") -> list[str]:
    findings: list[str] = []
    for category, pattern in _PURITY_PATTERNS:
        if pattern.search(text):
            findings.append(f"{filename}: forbidden {category}")
    return findings


def test_purity_scanner_positive_controls_flag_each_forbidden_category():
    samples = {
        "network": ["import socket\n", "import httpx\n", "from urllib.request import urlopen\n", "client = httpx.Client()\n"],
        "psycopg": ["import psycopg\n", "from psycopg import connect\n"],
        "clock": ["import time\n", "from datetime import datetime\n", "tick = time.time()\n", "stamp = datetime.now()\n"],
        "randomness": ["import random\n", "import uuid\n", "import secrets\n", "pick = random.choice([1, 2])\n"],
        "model": ["import openai\n", "import anthropic\n", "import llm\n", "client = openai.Client()\n"],
    }
    for category, snippets in samples.items():
        for snippet in snippets:
            findings = scan_purity(snippet, "planted.py")
            assert any(category in finding for finding in findings), (category, snippet, findings)
    assert scan_purity("import re\nfrom fractions import Fraction\n", "clean.py") == []


def test_judge_instrument_source_purity_scan_is_clean():
    source = (EVALS_ROOT / "sce_evals" / "judge_instrument.py").read_text(encoding="utf-8")
    assert "def stub_label" in source
    assert scan_purity(source) == []


def test_env_example_names_tiers_0_1_2_and_3_as_stateful_and_instrument_not_stateful():
    text = (EVALS_ROOT / ".env.example").read_text(encoding="utf-8")
    assert "tiers 0, 1, 2 and 3 create sessions" in text
    assert "instrument" in text
    assert "not stateful" in text


def test_technical_design_16_1_records_formula_dimensions_owner_and_no_quality_claim():
    text = (REPO_ROOT / "docs" / "TECHNICAL_DESIGN.md").read_text(encoding="utf-8")
    assert "### 16.1\u2002\u2002The judge is an instrument\n" in text
    section = text.split("### 16.1", 1)[1].split("### 16.2", 1)[0]
    assert "p_o" in section
    assert "p_e" in section
    assert "kappa" in section
    assert "p_e == 1" in section
    assert "None" in section
    assert "grounding" in section
    assert "level_appropriateness" in section
    assert "ten labelled examples" in section
    assert "TJ" in section
    assert "no quality claim" in section
    assert "Tiers 4" in section and "real-provider ADR" in section
