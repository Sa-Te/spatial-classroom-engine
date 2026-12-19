"""Mechanical tiers 0, 1 and 2 over the HTTP API (T65).

P5-scope: these tiers measure structure, determinism and geometry only. They
make no claim about content quality; semantic Tiers 4-7 are deferred.

Every HTTP call goes through httpx.MockTransport; the suite needs no server,
no database and no network, and nothing is skipped.
"""

import json
import re
from pathlib import Path

import httpx
import pytest

from sce_evals import cli
from sce_evals.canonical import canonical_json
from sce_evals.checks import TIER_REGISTRY, Check, CheckResult
from sce_evals.http_client import EvalsHttpClient
from sce_evals.tiers.contract import load_cases, run_contract_tier
from sce_evals.tiers.determinism import EXPECTED_STATES, run_determinism_tier
from sce_evals.tiers.physics import load_expected, run_physics_tier, shadow_length_m

EVALS_ROOT = Path(__file__).resolve().parents[1]
PHYSICS_LESSON = json.loads(
    (EVALS_ROOT / "fixtures" / "tier012" / "physics_lesson.json").read_text(encoding="utf-8")
)
UUID_RE = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")
SOME_UUID = "00000000-0000-4000-8000-000000000001"


def _envelope(status: int, code: str) -> httpx.Response:
    return httpx.Response(
        status,
        json={
            "error": {
                "code": code,
                "message": code,
                "requestId": "eval-request",
                "retryable": False,
            }
        },
    )


def _lesson_for(index: int, session_id: str, mutate=None) -> dict[str, object]:
    lesson = json.loads(json.dumps(PHYSICS_LESSON))
    lesson["id"] = f"aaaaaaaa-0000-4000-8000-{index:012d}"
    lesson["sessionId"] = session_id
    lesson["readyAt"] = f"2026-12-18T00:00:{index:02d}.000Z"
    lesson["scenes"][0]["id"] = f"bbbbbbbb-0000-4000-8000-{index:012d}"
    if mutate is not None:
        mutate(index, lesson)
    return lesson


def _stateful_transport(mutate=None, states: list[str] | None = None) -> httpx.MockTransport:
    sessions: dict[str, tuple[int, dict[str, object]]] = {}
    lessons: dict[str, dict[str, object]] = {}
    build_states: dict[str, list[str]] = {}
    counter = [0]

    def handler(request: httpx.Request) -> httpx.Response:
        method, path = request.method, request.url.path
        body = json.loads(request.content) if request.content else None
        if method == "GET" and path == "/health/live":
            return httpx.Response(200, json={"status": "ok"})
        if method == "GET" and path == "/api/v1/teachers":
            ids = ("teacher.maya", "teacher.nia", "teacher.sol")
            return httpx.Response(200, json=[{"id": teacher_id} for teacher_id in ids])
        if method == "POST" and path == "/api/v1/sessions":
            if not isinstance(body, dict) or body.get("ageGateAccepted") is not True:
                return _envelope(400, "AGE_GATE_REQUIRED")
            allowed = {"topic", "audience", "ageGateAccepted", "teacherId"}
            if set(body) - allowed or not isinstance(body.get("topic"), str) or not body["topic"]:
                return _envelope(400, "VALIDATION_FAILED")
            audience = body.get("audience")
            if not isinstance(audience, dict) or set(audience) != {
                "ageBand",
                "readingLevel",
                "priorKnowledge",
                "pace",
            }:
                return _envelope(400, "VALIDATION_FAILED")
            counter[0] += 1
            index = counter[0]
            session_id = f"11111111-1111-4111-8111-{index:012d}"
            view = {
                "id": session_id,
                "topic": body["topic"],
                "audience": audience,
                "state": "queued",
                "createdAt": "2026-12-18T00:00:00.000Z",
                "expiresAt": None,
            }
            sessions[session_id] = (index, view)
            return httpx.Response(201, json=view)
        if method == "GET" and path.startswith("/api/v1/notes/"):
            note_id = path.split("/")[-1]
            if not UUID_RE.fullmatch(note_id):
                return _envelope(400, "VALIDATION_FAILED")
            return _envelope(404, "NOTE_NOT_FOUND")
        if path.startswith("/api/v1/sessions/"):
            parts = path.split("/")
            session_id = parts[4]
            if not UUID_RE.fullmatch(session_id):
                return _envelope(400, "VALIDATION_FAILED")
            if method == "GET" and len(parts) == 5:
                if session_id not in sessions:
                    return _envelope(404, "SESSION_NOT_FOUND")
                return httpx.Response(200, json=sessions[session_id][1])
            if method == "POST" and len(parts) == 6 and parts[5] == "build":
                if session_id not in sessions:
                    return _envelope(404, "SESSION_NOT_FOUND")
                index, view = sessions[session_id]
                lessons[session_id] = _lesson_for(index, session_id, mutate)
                build_states[session_id] = list(states) if states is not None else list(EXPECTED_STATES)
                return httpx.Response(202, json=view)
            if method == "GET" and len(parts) == 7 and parts[5:] == ["build", "events"]:
                if session_id not in build_states:
                    return _envelope(404, "SESSION_NOT_FOUND")
                frames = "".join(
                    f"id: {seq}\nevent: {state}\n"
                    f"data: {json.dumps({'seq': seq, 'state': state, 'payload': {}, 'createdAt': '2026-12-18T00:00:00.000Z'})}\n\n"
                    for seq, state in enumerate(build_states[session_id], start=1)
                )
                return httpx.Response(200, text=frames, headers={"content-type": "text/event-stream"})
            if method == "GET" and len(parts) == 6 and parts[5] == "lesson":
                if session_id not in sessions:
                    return _envelope(404, "SESSION_NOT_FOUND")
                if session_id not in lessons:
                    return _envelope(404, "LESSON_NOT_READY")
                return httpx.Response(
                    200,
                    text=json.dumps(lessons[session_id]),
                    headers={"content-type": "application/json"},
                )
            if method == "POST" and len(parts) == 6 and parts[5] == "signals":
                allowed = {"kind", "severity", "detectorVersion"}
                if not isinstance(body, dict) or set(body) != allowed:
                    return _envelope(400, "VALIDATION_FAILED")
                return httpx.Response(200, json={"level": "clear", "action": "none", "reversible": True})
            if method == "POST" and len(parts) == 6 and parts[5] == "questions":
                if (
                    not isinstance(body, dict)
                    or set(body) != {"text", "atMs"}
                    or not isinstance(body.get("text"), str)
                    or not body["text"]
                ):
                    return _envelope(400, "VALIDATION_FAILED")
                return httpx.Response(
                    200,
                    json={"id": SOME_UUID, "answer": "x", "groundedClaimIds": ["c1"], "resume": {"atMs": 0}},
                )
        return httpx.Response(404, json={"unexpected": f"{method} {path}"})

    return httpx.MockTransport(handler)


def _recording_transport(calls: list[str]) -> httpx.MockTransport:
    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(f"{request.method} {request.url.path}")
        return httpx.Response(200, json={"status": "ok"})

    return httpx.MockTransport(handler)


def _json_lines(output: str) -> list[dict[str, object]]:
    return [json.loads(line) for line in output.strip().splitlines()]


def test_registry_order_is_health_then_tiers_0_1_2_3_then_instrument():
    assert list(TIER_REGISTRY) == ["health", "0", "1", "2", "3", "instrument"]


def test_tier0_fixture_covers_every_required_contract_case():
    data = load_cases()
    assert set(data["createBody"]) == {"topic", "audience", "ageGateAccepted"}
    assert sorted(data["teacherIds"]) == ["teacher.maya", "teacher.nia", "teacher.sol"]
    assert {case["name"] for case in data["cases"]} == {
        "age_gate_missing",
        "unknown_body_key",
        "non_uuid_session_path",
        "unknown_session_uuid",
        "lesson_not_ready",
        "signals_unknown_key",
        "questions_empty_text",
        "note_unknown_uuid",
    }
    lesson_case = next(case for case in data["cases"] if case["name"] == "lesson_not_ready")
    assert lesson_case["path"] == "/api/v1/sessions/{unbuiltSessionId}/lesson"


def test_tier0_contract_passes_against_contract_transport():
    with EvalsHttpClient("http://eval.test", transport=_stateful_transport()) as client:
        assert run_contract_tier(client) == []


def test_tier0_negative_changed_expected_code_fails():
    fixture = load_cases()
    fixture["cases"][0]["expectedCode"] = "WRONG_CODE"
    with EvalsHttpClient("http://eval.test", transport=_stateful_transport()) as client:
        failures = run_contract_tier(client, fixture=fixture)
    assert any("expected error code WRONG_CODE" in failure for failure in failures)


def test_tier0_normal_tier_alias_runs_only_contract(monkeypatch, capsys):
    monkeypatch.setenv("SCE_EVAL_DATABASE_URL", "postgres://sce:sce_dev_password@localhost:5432/sce_eval")
    rc = cli.main(
        ["--tier", "0", "--base-url", "http://eval.test"], transport=_stateful_transport()
    )
    assert rc == 0
    summary = _json_lines(capsys.readouterr().out)[-1]
    assert summary["tiers"] == ["0"]
    assert summary["failed"] == 0


@pytest.mark.parametrize("tiers", ["0", "1", "2", "health,1", "all"])
def test_stateful_guard_blocks_absent_database_url_with_zero_http_calls(monkeypatch, capsys, tiers):
    monkeypatch.delenv("SCE_EVAL_DATABASE_URL", raising=False)
    calls: list[str] = []
    rc = cli.main(
        ["--tier", tiers, "--base-url", "http://eval.test"],
        transport=_recording_transport(calls),
    )
    captured = capsys.readouterr()
    assert rc == 2
    assert "SCE_EVAL_DATABASE_URL" in captured.err
    assert "/sce_eval" in captured.err
    assert captured.out == ""
    assert calls == []


@pytest.mark.parametrize(
    "database_url",
    [
        "postgres://sce:sce_dev_password@localhost:5432/sce_dev",
        "postgres://sce:sce_dev_password@localhost:5432/sce_eval_extra",
    ],
)
@pytest.mark.parametrize("tiers", ["0", "2", "all"])
def test_stateful_guard_blocks_wrong_database_url_with_zero_http_calls(
    monkeypatch, capsys, tiers, database_url
):
    monkeypatch.setenv("SCE_EVAL_DATABASE_URL", database_url)
    calls: list[str] = []
    rc = cli.main(
        ["--tier", tiers, "--base-url", "http://eval.test"],
        transport=_recording_transport(calls),
    )
    captured = capsys.readouterr()
    assert rc == 2
    assert "SCE_EVAL_DATABASE_URL" in captured.err
    assert "/sce_eval" in captured.err
    assert captured.out == ""
    assert calls == []


def test_health_tier_needs_no_database_url(monkeypatch, capsys):
    monkeypatch.delenv("SCE_EVAL_DATABASE_URL", raising=False)
    calls: list[str] = []
    rc = cli.main(
        ["--tier", "health", "--base-url", "http://eval.test"],
        transport=_recording_transport(calls),
    )
    assert rc == 0
    assert calls == ["GET /health/live"]


def test_tier1_determinism_passes_on_two_identical_builds():
    with EvalsHttpClient("http://eval.test", transport=_stateful_transport()) as client:
        assert run_determinism_tier(client) == []


def test_tier1_negative_non_identical_canonical_payload_fails():
    def mutate(index: int, lesson: dict[str, object]) -> None:
        if index == 2:
            lesson["scenes"][0]["idea"] = "A different idea"

    with EvalsHttpClient("http://eval.test", transport=_stateful_transport(mutate=mutate)) as client:
        failures = run_determinism_tier(client)
    assert any("canonicalised lesson payloads are not byte-identical" in failure for failure in failures)


def test_tier1_negative_changed_utterance_duration_fails_summary():
    def mutate(index: int, lesson: dict[str, object]) -> None:
        if index == 2:
            lesson["scenes"][0]["utterances"][0]["durationMs"] = 9999

    with EvalsHttpClient("http://eval.test", transport=_stateful_transport(mutate=mutate)) as client:
        failures = run_determinism_tier(client)
    assert any("lesson summary mismatch" in failure for failure in failures), failures


def test_tier1_negative_out_of_order_sse_states_fails():
    states = ["queued", "planning", "researching", "composing", "directing", "validating", "ready"]
    with EvalsHttpClient("http://eval.test", transport=_stateful_transport(states=states)) as client:
        failures = run_determinism_tier(client)
    assert any("expected states" in failure for failure in failures)


def test_cli_all_alias_expands_to_health_0_1_2_3_and_instrument_in_registry_order(monkeypatch, capsys):
    monkeypatch.setenv("SCE_EVAL_DATABASE_URL", "postgres://sce:sce_dev_password@localhost:5432/sce_eval")
    # Tier 3's own tests live in test_tier3.py with a fake db and the instrument
    # self-test lives in test_judge_instrument.py; this test keeps the
    # alias-order positive control about the registry shape only, with the
    # instrument tier stubbed so it needs no fixture or server.
    monkeypatch.setitem(
        TIER_REGISTRY,
        "3",
        (Check("tier3.stub", lambda client: CheckResult("tier3.stub", True, "stub")),),
    )
    monkeypatch.setitem(
        TIER_REGISTRY,
        "instrument",
        (Check("instrument.stub", lambda client: CheckResult("instrument.stub", True, "stub")),),
    )
    rc = cli.main(
        ["--tier", "all", "--base-url", "http://eval.test"], transport=_stateful_transport()
    )
    assert rc == 0
    lines = _json_lines(capsys.readouterr().out)
    assert lines[-1]["tiers"] == ["health", "0", "1", "2", "3", "instrument"]
    assert lines[-1]["checks"] == 6
    assert lines[-1]["failed"] == 0


def test_canonicalisation_equal_when_payloads_differ_only_in_uuid():
    first = {"id": "11111111-1111-4111-8111-111111111111", "nested": {"sceneId": "22222222-2222-4222-8222-222222222222"}}
    second = {"id": "33333333-3333-4333-8333-333333333333", "nested": {"sceneId": "44444444-4444-4444-8444-444444444444"}}
    canonical = canonical_json(first)
    assert canonical == canonical_json(second)
    assert "<uuid:1>" in canonical
    assert "<uuid:2>" in canonical


def test_canonicalisation_unequal_when_payloads_differ_in_non_uuid_field():
    first = {"id": "11111111-1111-4111-8111-111111111111", "idea": "Earth leans"}
    second = {"id": "11111111-1111-4111-8111-111111111111", "idea": "Earth wobbles"}
    assert canonical_json(first) != canonical_json(second)


def test_canonicalisation_replaces_iso_timestamps():
    first = {"at": "2026-12-18T00:00:00.000Z", "id": "11111111-1111-4111-8111-111111111111"}
    second = {"at": "2026-12-19T12:34:56.789Z", "id": "22222222-2222-4222-8222-222222222222"}
    canonical = canonical_json(first)
    assert canonical == canonical_json(second)
    assert "<timestamp:1>" in canonical
    assert "<uuid:1>" in canonical


def test_shadow_length_oracle_is_clamped_monotonic_and_zero_at_90():
    elevations = [1, 5, 15, 30, 45, 60, 90]
    shadows = [shadow_length_m(elevation) for elevation in elevations]
    assert all(later < earlier for earlier, later in zip(shadows, shadows[1:]))
    assert shadow_length_m(0) == shadow_length_m(1)
    assert shadow_length_m(95) == 0.0
    assert shadow_length_m(90) == 0.0


def test_tier2_physics_passes_on_built_lesson_and_fixture_elevations():
    with EvalsHttpClient("http://eval.test", transport=_stateful_transport()) as client:
        assert run_physics_tier(client) == []


def test_tier2_negative_perturbed_elevation_expectation_fails():
    expected = json.loads(json.dumps(load_expected()))
    expected["elevationSequenceDeg"] = [15, 30, 45, 60, 89]
    with EvalsHttpClient("http://eval.test", transport=_stateful_transport()) as client:
        failures = run_physics_tier(client, expected=expected)
    assert any("90" in failure for failure in failures)


def test_tier2_negative_non_increasing_elevation_sequence_fails():
    expected = json.loads(json.dumps(load_expected()))
    expected["elevationSequenceDeg"] = [15, 30, 25, 90]
    with EvalsHttpClient("http://eval.test", transport=_stateful_transport()) as client:
        failures = run_physics_tier(client, expected=expected)
    assert any("elevations not increasing" in failure for failure in failures), failures


def _set_cue(cue_index: int, field: str, value: object):
    def mutate(_index: int, lesson: dict[str, object]) -> None:
        lesson["scenes"][0]["cueSheet"]["cues"][cue_index]["params"][field] = value

    return mutate


def _set_manipulable_default(_index: int, lesson: dict[str, object]) -> None:
    lesson["scenes"][0]["sceneSpec"]["manipulables"][0]["default"] = 95


def _drop_scenes(_index: int, lesson: dict[str, object]) -> None:
    lesson.pop("scenes")


@pytest.mark.parametrize(
    ("mutate", "needle"),
    [
        (_set_cue(0, "sunElevationDeg", 95), "sunElevationDeg"),
        (_set_cue(0, "sunElevationDeg", 20), "sunElevationDeg"),
        (_set_cue(0, "sunElevationDeg", float("nan")), "sunElevationDeg"),
        (_set_cue(3, "target", "earth.axis"), "anchor"),
        (_set_cue(5, "framing", "heroShot"), "framing"),
        (_set_manipulable_default, "manipulable"),
        (_drop_scenes, "scenes"),
    ],
)
def test_tier2_negative_bad_lesson_fields_fail(mutate, needle):
    with EvalsHttpClient("http://eval.test", transport=_stateful_transport(mutate=mutate)) as client:
        failures = run_physics_tier(client)
    assert any(needle in failure for failure in failures), failures
    assert "queued" not in failures  # STATES are read from SSE, not lesson text
