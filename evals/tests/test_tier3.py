"""Tier 3 citation-gate and cost-ledger harness tests (T66).

P5-scope: these tests prove the harness's citation-gate and ledger assertions
and their negative controls only. They make no content-quality claim; semantic
Tiers 4-7 are deferred.

Every HTTP call goes through httpx.MockTransport and every SQL assertion goes
through a fake db object implementing count, ledger_rows, read_packet and
tamper_packet. The suite needs no server, no database and no network, and
nothing is skipped.
"""

import copy
import json
from pathlib import Path

import httpx
import pytest

from sce_evals import cli
from sce_evals import db as db_module
from sce_evals.checks import TIER_REGISTRY
from sce_evals.http_client import EvalsHttpClient
from sce_evals.tiers.grounding import load_expected, run_grounding_tier

EVALS_ROOT = Path(__file__).resolve().parents[1]
STATES = ["queued", "researching", "planning", "composing", "directing", "validating", "ready"]
MOCK_CLAIMS = ["c1", "c2"]
VALID_URL = "postgres://sce:sce_dev_password@localhost:5432/sce_eval"


class FakeDatabase:
    """In-memory db mirroring the four Tier 3 helpers and the server's writes."""

    def __init__(self) -> None:
        self.sessions: dict[str, dict[str, object]] = {}
        self.tutor_answers: list[dict[str, object]] = []
        self.notes: list[dict[str, object]] = []
        self.cost_entries: list[dict[str, object]] = []
        self._counter = 0

    def _next_id(self) -> str:
        self._counter += 1
        return f"aaaaaaaa-0000-4000-8000-{self._counter:012d}"

    def add_session(self) -> str:
        session_id = self._next_id()
        self.sessions[session_id] = {"lesson_id": None, "packet": None}
        return session_id

    def build(self, session_id: str) -> str:
        lesson_id = self._next_id()
        self.sessions[session_id]["lesson_id"] = lesson_id
        self.sessions[session_id]["packet"] = {
            "schemaVersion": 1,
            "claims": [{"id": "c1", "text": "Earth tilts"}, {"id": "c2", "text": "Tilt is fixed"}],
        }
        return lesson_id

    def _session_for_lesson(self, lesson_id: str) -> str | None:
        for session_id, row in self.sessions.items():
            if row["lesson_id"] == lesson_id:
                return session_id
        return None

    def count(self, table: str, session_id: str) -> int:
        if table == "tutor_answers":
            return sum(1 for row in self.tutor_answers if row["session_id"] == session_id)
        if table == "notes":
            return sum(
                1
                for row in self.notes
                if self._session_for_lesson(str(row["lesson_id"])) == session_id
            )
        if table == "cost_entries":
            return sum(1 for row in self.cost_entries if row["session_id"] == session_id)
        raise ValueError(f"unexpected table {table}")

    def ledger_rows(self, session_id: str, artefact_kind: str) -> list[dict[str, object]]:
        return [
            dict(row)
            for row in self.cost_entries
            if row["session_id"] == session_id and row["artefact_kind"] == artefact_kind
        ]

    def read_packet(self, lesson_id: str) -> dict[str, object] | None:
        session_id = self._session_for_lesson(lesson_id)
        if session_id is None:
            return None
        packet = self.sessions[session_id]["packet"]
        return copy.deepcopy(packet) if isinstance(packet, dict) else None

    def tamper_packet(self, lesson_id: str, removed_claim_ids: list[str]) -> dict[str, object]:
        session_id = self._session_for_lesson(lesson_id)
        if session_id is None:
            raise db_module.EvalDatabaseError("lesson has no attached evidence packet")
        packet = self.sessions[session_id]["packet"]
        if not isinstance(packet, dict):
            raise db_module.EvalDatabaseError("lesson has no attached evidence packet")
        wanted = {claim_id for claim_id in removed_claim_ids if isinstance(claim_id, str)}
        claims = packet.get("claims") if isinstance(packet.get("claims"), list) else []
        packet["claims"] = [c for c in claims if not (isinstance(c, dict) and c.get("id") in wanted)]
        return copy.deepcopy(packet)


def _envelope(status: int, code: str, message: str) -> httpx.Response:
    return httpx.Response(
        status,
        json={
            "error": {
                "code": code,
                "message": message,
                "requestId": "eval-request",
                "retryable": False,
            }
        },
    )


def _stateful_transport(
    state: FakeDatabase, *, grounded_claims: list[str] | None = None, gate: bool = True
) -> httpx.MockTransport:
    def handler(request: httpx.Request) -> httpx.Response:
        method, path = request.method, request.url.path
        body = json.loads(request.content) if request.content else None
        if method == "POST" and path == "/api/v1/sessions":
            session_id = state.add_session()
            return httpx.Response(201, json={"id": session_id, "state": "queued"})
        parts = path.split("/")
        if path.startswith("/api/v1/sessions/") and len(parts) >= 5:
            session_id = parts[4]
            if session_id not in state.sessions:
                return _envelope(404, "SESSION_NOT_FOUND", "no session")
            if method == "POST" and len(parts) == 6 and parts[5] == "build":
                state.build(session_id)
                return httpx.Response(202, json={"id": session_id, "state": "queued"})
            if method == "GET" and len(parts) == 7 and parts[5:] == ["build", "events"]:
                frames = "".join(
                    f"data: {json.dumps({'seq': index, 'state': name})}\n\n"
                    for index, name in enumerate(STATES, start=1)
                )
                return httpx.Response(
                    200, text=frames, headers={"content-type": "text/event-stream"}
                )
            if method == "GET" and len(parts) == 6 and parts[5] == "lesson":
                lesson_id = state.sessions[session_id]["lesson_id"]
                return httpx.Response(
                    200,
                    json={
                        "id": lesson_id,
                        "sessionId": session_id,
                        "plan": {
                            "scenes": [
                                {"index": 0, "evidenceClaimIds": ["c1"]},
                                {"index": 1, "evidenceClaimIds": ["c2"]},
                            ]
                        },
                        "scenes": [],
                    },
                )
            packet = state.read_packet(str(state.sessions[session_id]["lesson_id"] or ""))
            claims = [
                claim.get("id")
                for claim in (packet or {}).get("claims", [])
                if isinstance(claim, dict) and isinstance(claim.get("id"), str)
            ]
            if method == "POST" and len(parts) == 6 and parts[5] == "questions":
                missing = [claim_id for claim_id in MOCK_CLAIMS if claim_id not in claims]
                if gate and missing:
                    return _envelope(
                        422,
                        "TUTOR_CITATION_UNRESOLVED",
                        f'answer cites claim "{missing[0]}", which the packet does not carry',
                    )
                answer_id = state._next_id()
                state.tutor_answers.append({"id": answer_id, "session_id": session_id})
                state.cost_entries.append(
                    {
                        "id": state._next_id(),
                        "session_id": session_id,
                        "artefact_kind": "tutor_answer",
                        "artefact_id": answer_id,
                        "provider": "mock",
                        "model": "mock-tutor",
                        "prompt_version": "tutor-v1",
                        "units": 1,
                        "estimated_cost": "0.000000",
                    }
                )
                return httpx.Response(
                    200,
                    json={
                        "id": answer_id,
                        "answer": "tilt",
                        "groundedClaimIds": grounded_claims or list(MOCK_CLAIMS),
                        "resume": {"atMs": 0},
                    },
                )
            if method == "POST" and len(parts) == 6 and parts[5] == "notes":
                missing = [claim_id for claim_id in MOCK_CLAIMS if claim_id not in claims]
                if gate and missing:
                    return _envelope(
                        422,
                        "NOTE_CITATION_UNRESOLVED",
                        f'note claims claim "{missing[0]}", which the packet does not carry',
                    )
                note_id = state._next_id()
                lesson_id = str(state.sessions[session_id]["lesson_id"])
                state.notes.append({"id": note_id, "lesson_id": lesson_id})
                state.cost_entries.append(
                    {
                        "id": state._next_id(),
                        "session_id": session_id,
                        "artefact_kind": "note",
                        "artefact_id": note_id,
                        "provider": "mock",
                        "model": "mock-notes",
                        "prompt_version": "notes-v1",
                        "units": 1,
                        "estimated_cost": "0.000000",
                    }
                )
                return httpx.Response(201, json={"id": note_id, "lessonId": lesson_id})
        return httpx.Response(404, json={"unexpected": f"{method} {path}"})

    return httpx.MockTransport(handler)


def _recording_transport(calls: list[str]) -> httpx.MockTransport:
    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(f"{request.method} {request.url.path}")
        return httpx.Response(200, json={"status": "ok"})

    return httpx.MockTransport(handler)


def _run(state: FakeDatabase, fixture: dict[str, object] | None = None, **kwargs):
    with EvalsHttpClient("http://eval.test", transport=_stateful_transport(state, **kwargs)) as client:
        return run_grounding_tier(client, state, fixture)


def _json_lines(output: str) -> list[dict[str, object]]:
    return [json.loads(line) for line in output.strip().splitlines()]


def test_tier3_fixture_supplies_codes_counts_provider_and_cost():
    data = load_expected()
    assert data["expectedCodes"] == {
        "tutorRefusal": "TUTOR_CITATION_UNRESOLVED",
        "notesRefusal": "NOTE_CITATION_UNRESOLVED",
    }
    assert data["expectedStatuses"] == {
        "tutorPositive": 200,
        "notesPositive": 201,
        "tutorRefusal": 422,
        "notesRefusal": 422,
    }
    assert data["expectedProvider"] == "mock"
    assert data["expectedEstimatedCost"] == "0.000000"
    assert data["expectedPositiveCounts"] == {
        "tutorAnswers": 1,
        "notes": 1,
        "tutorAnswerLedgerRows": 1,
        "noteLedgerRows": 1,
    }
    assert data["expectedRefusalNewRows"] == 0
    assert isinstance(data["question"]["text"], str) and data["question"]["text"]
    assert data["question"]["atMs"] == 0


def test_registry_registers_tier3_then_instrument_and_tier3_is_stateful():
    assert list(TIER_REGISTRY) == ["health", "0", "1", "2", "3", "instrument"]
    assert [check.name for check in TIER_REGISTRY["3"]] == ["tier3.grounding"]
    assert [check.name for check in TIER_REGISTRY["instrument"]] == ["instrument.self_test"]
    assert "3" in cli.STATEFUL_TIERS
    assert "instrument" not in cli.STATEFUL_TIERS


@pytest.mark.parametrize(
    "database_url",
    [None, "postgres://sce:sce_dev_password@localhost:5432/sce_dev", "postgres://sce:sce_dev_password@localhost:5432/sce_eval_extra"],
    ids=["absent", "sce_dev", "sce_eval_extra"],
)
def test_tier3_guard_exits_2_with_zero_http_calls(monkeypatch, capsys, database_url):
    if database_url is None:
        monkeypatch.delenv("SCE_EVAL_DATABASE_URL", raising=False)
    else:
        monkeypatch.setenv("SCE_EVAL_DATABASE_URL", database_url)
    calls: list[str] = []
    rc = cli.main(
        ["--tier", "3", "--base-url", "http://eval.test"],
        transport=_recording_transport(calls),
    )
    captured = capsys.readouterr()
    assert rc == 2
    assert "SCE_EVAL_DATABASE_URL" in captured.err
    assert "/sce_eval" in captured.err
    assert captured.out == ""
    assert calls == []


def test_tier3_cli_positive_control_runs_with_valid_url_and_fake_database(monkeypatch, capsys):
    monkeypatch.setenv("SCE_EVAL_DATABASE_URL", VALID_URL)
    state = FakeDatabase()
    rc = cli.main(
        ["--tier", "3", "--base-url", "http://eval.test"],
        transport=_stateful_transport(state),
        database=state,
    )
    assert rc == 0
    lines = _json_lines(capsys.readouterr().out)
    assert lines[0]["check"] == "tier3.grounding"
    assert lines[0]["status"] == "pass"
    assert lines[-1]["tiers"] == ["3"]
    assert lines[-1]["checks"] == 1
    assert lines[-1]["failed"] == 0


@pytest.mark.parametrize(
    "bad_url",
    [
        None,
        "",
        "postgres://sce:sce_dev_password@localhost:5432/sce_dev",
        "postgres://sce:sce_dev_password@localhost:5432/sce_eval_extra",
        "mysql://sce:sce_dev_password@localhost:3306/sce_eval",
    ],
)
def test_db_url_validation_requires_postgres_and_sce_eval_suffix(bad_url):
    with pytest.raises(db_module.EvalDatabaseError) as excinfo:
        db_module.validate_eval_database_url(bad_url)
    message = str(excinfo.value)
    assert "SCE_EVAL_DATABASE_URL" in message
    assert "/sce_eval" in message
    assert "postgres://" not in message
    assert "sce_dev_password" not in message


def test_db_url_validation_accepts_sce_eval_suffix():
    assert db_module.validate_eval_database_url(VALID_URL) == VALID_URL


def test_db_from_env_reads_only_sce_eval_database_url_and_is_lazy(monkeypatch):
    unreachable = "postgres://sce:sce_dev_password@127.0.0.1:1/sce_eval"
    monkeypatch.setenv("DATABASE_URL", unreachable)
    monkeypatch.delenv("SCE_EVAL_DATABASE_URL", raising=False)
    with pytest.raises(db_module.EvalDatabaseError):
        db_module.EvalDatabase.from_env()
    monkeypatch.setenv("SCE_EVAL_DATABASE_URL", "postgres://sce:pw@127.0.0.1:1/sce_dev")
    with pytest.raises(db_module.EvalDatabaseError):
        db_module.EvalDatabase.from_env()
    monkeypatch.setenv("SCE_EVAL_DATABASE_URL", unreachable)
    database = db_module.EvalDatabase.from_env()
    assert isinstance(database, db_module.EvalDatabase)
    database.close()


def test_db_construction_rejects_bad_url_without_connecting():
    with pytest.raises(db_module.EvalDatabaseError) as excinfo:
        db_module.EvalDatabase("postgres://sce:pw@127.0.0.1:1/sce_dev")
    assert "SCE_EVAL_DATABASE_URL" in str(excinfo.value)
    assert "pw" not in str(excinfo.value)


def test_db_count_allowlist_rejects_unknown_table_and_parameterises_values():
    for table in ("tutor_answers", "notes", "cost_entries"):
        query = db_module.count_query(table)
        assert query.count("%s") == 1
    with pytest.raises(db_module.EvalDatabaseError) as excinfo:
        db_module.count_query("sessions; DROP TABLE sessions")
    assert "not allowed" in str(excinfo.value)
    assert not hasattr(db_module.EvalDatabase, "execute")
    assert not hasattr(db_module.EvalDatabase, "insert")
    assert not hasattr(db_module.EvalDatabase, "delete")


def test_db_tamper_rejects_empty_claim_list_before_connecting():
    database = db_module.EvalDatabase("postgres://sce:pw@127.0.0.1:1/sce_eval")
    try:
        with pytest.raises(db_module.EvalDatabaseError):
            database.tamper_packet("aaaaaaaa-0000-4000-8000-000000000001", [])
    finally:
        database.close()


def test_tier3_positive_tutor_and_notes_and_both_refusals_pass_offline():
    state = FakeDatabase()
    assert _run(state) == []
    sessions = list(state.sessions)
    positive, tutor_refused, notes_refused = sessions
    assert state.count("tutor_answers", positive) == 2
    assert state.count("notes", positive) == 1
    assert state.count("cost_entries", positive) == 3
    for refused in (tutor_refused, notes_refused):
        assert state.count("tutor_answers", refused) == 0
        assert state.count("notes", refused) == 0
        assert state.count("cost_entries", refused) == 0
        packet = state.read_packet(str(state.sessions[refused]["lesson_id"]))
        assert [claim["id"] for claim in packet["claims"]] == ["c2"]
    positive_packet = state.read_packet(str(state.sessions[positive]["lesson_id"]))
    assert [claim["id"] for claim in positive_packet["claims"]] == ["c1", "c2"]


@pytest.mark.parametrize(
    ("key", "case"),
    [("tutorRefusal", "tutor_refusal"), ("notesRefusal", "notes_refusal")],
)
def test_tier3_negative_changed_expected_code_fails_naming_case(key, case):
    fixture = copy.deepcopy(load_expected())
    fixture["expectedCodes"][key] = "WRONG_CODE"
    state = FakeDatabase()
    failures = _run(state, fixture)
    assert any(case in failure and "WRONG_CODE" in failure for failure in failures), failures


@pytest.mark.parametrize(
    ("count_key", "expected_value", "case"),
    [
        ("tutorAnswers", 2, "positive_tutor"),
        ("notes", 2, "positive_notes"),
        ("tutorAnswerLedgerRows", 2, "positive_tutor"),
        ("noteLedgerRows", 2, "positive_notes"),
    ],
)
def test_tier3_negative_wrong_expected_count_fails_naming_case(count_key, expected_value, case):
    fixture = copy.deepcopy(load_expected())
    fixture["expectedPositiveCounts"][count_key] = expected_value
    state = FakeDatabase()
    failures = _run(state, fixture)
    assert any(case in failure and str(expected_value) in failure for failure in failures), failures


def test_tier3_negative_wrong_expected_refusal_new_rows_fails_naming_both_cases():
    fixture = copy.deepcopy(load_expected())
    fixture["expectedRefusalNewRows"] = 1
    state = FakeDatabase()
    failures = _run(state, fixture)
    assert any("tutor_refusal" in failure for failure in failures), failures
    assert any("notes_refusal" in failure for failure in failures), failures


def test_tier3_negative_missing_claim_absent_from_packet_fails_naming_case():
    fixture = copy.deepcopy(load_expected())
    fixture["missingClaimId"] = "c-not-in-packet"
    state = FakeDatabase()
    failures = _run(state, fixture)
    assert any("tutor_refusal" in failure for failure in failures), failures
    assert any("notes_refusal" in failure for failure in failures), failures


def test_tier3_negative_gate_disabled_fails_both_refusal_cases():
    state = FakeDatabase()
    failures = _run(state, gate=False)
    assert any("tutor_refusal" in failure and "422" in failure for failure in failures), failures
    assert any("notes_refusal" in failure and "422" in failure for failure in failures), failures


def test_tier3_negative_unresolved_grounded_claim_fails_positive_tutor_case():
    state = FakeDatabase()
    failures = _run(state, grounded_claims=["c1", "c-missing"])
    assert any("positive_tutor" in failure and "c-missing" in failure for failure in failures), failures
