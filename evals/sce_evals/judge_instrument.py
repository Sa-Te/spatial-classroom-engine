"""Deterministic labelled-fixture instrument self-test (T67).

This module is pure: no network, no psycopg, no clock, no randomness, no model.
No real judgement is made and no quality claim is implied. The instrument is a
documented keyword rule per rubric dimension, compared against human-owned
binary labels in ``fixtures/labelled/rubric_labels.json``.

Dimensions and their binary labels (True is the positive label):

- ``grounding``: True means the text has explicit packet or citation support;
  False means unsupported. The stub labels the positive side when the text
  contains any whole-word marker from ("source", "citation", "cited",
  "evidence", "packet", "claim id").
- ``level_appropriateness``: True means the text is plain and matched to the
  learner level; False means jargon or otherwise inappropriate. The stub labels
  the positive side when the text contains any plain-language marker from
  ("like", "imagine", "think of", "for example", "everyday", "picture").

Agreement metrics for two raters over binary labels, written out:

    p_o = (# items where stub label == human label) / n
    p_e = p_stub_positive * p_human_positive
        + p_stub_negative * p_human_negative
    kappa = (p_o - p_e) / (1 - p_e)

where every probability is the count over n divided by n. When p_e == 1 (every
label in a dimension is identical on both sides) kappa is reported as None with
an explicit kappa_note, never 0.0 and never NaN.

At least ten labelled examples per dimension are required before any tier may
be called an evaluation (P5-ground-truth). The labels are drafted for the named
human calibration owner TJ and approved on the pull request before merge.
"""

import re
from collections.abc import Sequence
from fractions import Fraction

DIMENSIONS = ("grounding", "level_appropriateness")
MIN_EXAMPLES_PER_DIMENSION = 10
NO_QUALITY_SENTENCE = (
    "No real model was called; this is a labelled-fixture instrument self-test "
    "and makes no quality claim."
)

_STUB_KEYWORDS: dict[str, tuple[str, ...]] = {
    "grounding": ("source", "citation", "cited", "evidence", "packet", "claim id"),
    "level_appropriateness": (
        "like",
        "imagine",
        "think of",
        "for example",
        "everyday",
        "picture",
    ),
}
_STUB_PATTERNS: dict[str, re.Pattern[str]] = {
    dimension: re.compile(
        r"\b(?:" + "|".join(re.escape(keyword) for keyword in keywords) + r")\b"
    )
    for dimension, keywords in _STUB_KEYWORDS.items()
}
_DEGENERATE_NOTE = (
    "kappa undefined: chance agreement p_e=1 because every label in both raters "
    "is identical, so kappa is None, never 0.0 or NaN"
)
_EXAMPLE_FIELDS = {"id", "text", "humanLabel", "expectedStubLabel", "rationale"}


def stub_label(dimension: str, text: str) -> bool:
    """Return the deterministic stub's binary label for one dimension."""
    if dimension not in _STUB_PATTERNS:
        raise ValueError(
            f"unknown rubric dimension {dimension}; expected one of {', '.join(DIMENSIONS)}"
        )
    if not isinstance(text, str) or not text.strip():
        raise ValueError("text must be a non-empty string")
    return _STUB_PATTERNS[dimension].search(text.lower()) is not None


def agreement(labels_a: Sequence[bool], labels_b: Sequence[bool]) -> dict[str, object]:
    """Compute raw agreement and Cohen's kappa for two binary label sequences."""
    first = tuple(labels_a)
    second = tuple(labels_b)
    if len(first) != len(second):
        raise ValueError("labels_a and labels_b must have the same length")
    if not first:
        raise ValueError("agreement requires at least one label")
    if any(not isinstance(label, bool) for label in (*first, *second)):
        raise ValueError("labels must be boolean")
    n = len(first)
    matches = sum(1 for a, b in zip(first, second) if a == b)
    raw = Fraction(matches, n)
    a_positive = Fraction(sum(1 for label in first if label), n)
    b_positive = Fraction(sum(1 for label in second if label), n)
    expected = a_positive * b_positive + (1 - a_positive) * (1 - b_positive)
    if expected == 1:
        return {
            "n": n,
            "raw_agreement": float(raw),
            "kappa": None,
            "kappa_note": _DEGENERATE_NOTE,
        }
    kappa = (raw - expected) / (1 - expected)
    return {"n": n, "raw_agreement": float(raw), "kappa": float(kappa)}


def _required_text(example: dict[str, object], example_id: str, field: str) -> str:
    value = example[field]
    if not isinstance(value, str) or not value.strip():
        raise ValueError(f"example {example_id}: {field} must be a non-empty string")
    return value


def _required_bool(example: dict[str, object], example_id: str, field: str) -> bool:
    value = example[field]
    if not isinstance(value, bool):
        raise ValueError(f"example {example_id}: {field} must be boolean")
    return value


def evaluate_fixture(data: object) -> dict[str, object]:
    """Validate a labelled fixture and return per-dimension and overall metrics."""
    if not isinstance(data, dict):
        raise ValueError("fixture must be a JSON object")
    dimensions = data.get("dimensions")
    if not isinstance(dimensions, dict):
        raise ValueError("fixture dimensions must be an object")
    if set(dimensions) != set(DIMENSIONS):
        raise ValueError(
            "fixture must define exactly dimensions "
            f"{', '.join(DIMENSIONS)}; got {', '.join(sorted(dimensions)) or '(none)'}"
        )

    per_dimension: dict[str, dict[str, object]] = {}
    all_stub: list[bool] = []
    all_human: list[bool] = []
    seen_ids: set[str] = set()
    for dimension in DIMENSIONS:
        block = dimensions[dimension]
        if not isinstance(block, dict):
            raise ValueError(f"dimension {dimension} must be an object")
        examples = block.get("examples")
        if not isinstance(examples, list):
            raise ValueError(f"dimension {dimension} examples must be a list")
        if len(examples) < MIN_EXAMPLES_PER_DIMENSION:
            raise ValueError(
                f"dimension {dimension} needs at least {MIN_EXAMPLES_PER_DIMENSION} "
                "labelled examples"
            )
        stub_labels: list[bool] = []
        human_labels: list[bool] = []
        for index, example in enumerate(examples):
            if not isinstance(example, dict):
                raise ValueError(f"dimension {dimension} example {index} must be an object")
            if set(example) != _EXAMPLE_FIELDS:
                raise ValueError(
                    f"dimension {dimension} example {index} must have exactly fields "
                    f"{sorted(_EXAMPLE_FIELDS)}"
                )
            example_id = _required_text(example, str(index), "id")
            if example_id in seen_ids:
                raise ValueError(f"duplicate example id {example_id}")
            seen_ids.add(example_id)
            text = _required_text(example, example_id, "text")
            human_label = _required_bool(example, example_id, "humanLabel")
            expected_stub = _required_bool(example, example_id, "expectedStubLabel")
            _required_text(example, example_id, "rationale")
            computed = stub_label(dimension, text)
            if computed is not expected_stub:
                raise ValueError(
                    f"example {example_id}: computed stub label {computed} != "
                    f"expectedStubLabel {expected_stub}"
                )
            stub_labels.append(computed)
            human_labels.append(human_label)
        per_dimension[dimension] = agreement(stub_labels, human_labels)
        all_stub.extend(stub_labels)
        all_human.extend(human_labels)
    return {
        "dimensions": per_dimension,
        "overall": agreement(all_stub, all_human),
        "no_quality_claim": NO_QUALITY_SENTENCE,
    }


def _format_metric(label: str, result: object) -> str:
    if not isinstance(result, dict):
        raise ValueError(f"metric result for {label} must be an object")
    kappa = result["kappa"]
    if kappa is None:
        kappa_text = f"None ({result['kappa_note']})"
    else:
        kappa_text = f"{kappa:.4f}"
    return f"{label}: n={result['n']} raw={result['raw_agreement']:.4f} kappa={kappa_text}"


def format_instrument_detail(results: dict[str, object]) -> str:
    """Render the check detail line naming dimensions, n, raw agreement and kappa."""
    dimensions = results["dimensions"]
    overall = results["overall"]
    if not isinstance(dimensions, dict) or not isinstance(overall, dict):
        raise ValueError("instrument results must carry dimensions and overall objects")
    parts = [
        f"dimensions={','.join(DIMENSIONS)}",
        f"n={overall['n']}",
    ]
    parts.extend(_format_metric(dimension, dimensions[dimension]) for dimension in DIMENSIONS)
    parts.append(_format_metric("overall", overall))
    return f"{NO_QUALITY_SENTENCE} " + "; ".join(parts) + ";"
