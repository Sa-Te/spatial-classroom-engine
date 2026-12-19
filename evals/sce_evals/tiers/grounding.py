"""Tier 3: citation-gate refusals and cost-ledger rows (P5-tier3-seeding); SQL only asserts or tampers one stored packet."""
import json
from pathlib import Path
from sce_evals.db import EvalDatabaseError
from sce_evals.http_client import EvalsHttpClient
from sce_evals.tiers import create_built_lesson

FIXTURE = Path(__file__).resolve().parents[2] / "fixtures" / "tier3" / "grounding_expected.json"
REFUSAL_KEYS = {"tutor_refusal": "tutorRefusal", "notes_refusal": "notesRefusal"}
def load_expected():
    return json.loads(FIXTURE.read_text(encoding="utf-8"))
def _error_field(body, field):
    error = body.get("error") if isinstance(body, dict) else None
    return error.get(field) if isinstance(error, dict) else None
def _claim_ids(claims):
    if not isinstance(claims, list):
        return None
    return {c.get("id") for c in claims if isinstance(c, dict) and isinstance(c.get("id"), str)}
def _plan_claim_ids(lesson):
    plan = lesson.get("plan") if isinstance(lesson, dict) else None
    scenes = plan.get("scenes") if isinstance(plan, dict) else None
    if not isinstance(scenes, list):
        return None
    ids = set()
    for scene in scenes:
        claims = scene.get("evidenceClaimIds") if isinstance(scene, dict) else None
        if not isinstance(claims, list):
            return None
        ids.update(claim_id for claim_id in claims if isinstance(claim_id, str))
    return ids
def _db(case, failures, call):
    try:
        return call()
    except EvalDatabaseError as exc:
        failures.append(f"{case}: database error: {exc}")
        return None
def _build(client: EvalsHttpClient, case: str, failures: list[str]):
    lesson, failure = create_built_lesson(client)
    if failure is not None:
        failures.append(f"{case}: {failure}")
        return None
    if not isinstance(lesson, dict) or not isinstance(lesson.get("id"), str) or not isinstance(lesson.get("sessionId"), str):
        failures.append(f"{case}: lesson id or sessionId missing")
        return None
    return lesson["sessionId"], lesson["id"], lesson
def _ledger(case, failures, rows, expected_rows, artefact_id, data):
    if len(rows) != expected_rows:
        failures.append(f"{case}: expected {expected_rows} ledger rows, got {len(rows)}")
        return
    if not rows:
        return
    row = rows[0]
    if row.get("artefact_id") != artefact_id:
        failures.append(f"{case}: ledger artefact_id {row.get('artefact_id')} != artefact {artefact_id}")
    if row.get("provider") != data["expectedProvider"]:
        failures.append(f"{case}: expected ledger provider {data['expectedProvider']}, got {row.get('provider')}")
    if str(row.get("estimated_cost")) != data["expectedEstimatedCost"]:
        failures.append(f"{case}: expected estimated_cost {data['expectedEstimatedCost']}, got {row.get('estimated_cost')}")
    for field in ("model", "prompt_version"):
        if not isinstance(row.get(field), str) or not row.get(field):
            failures.append(f"{case}: ledger {field} must be non-empty, got {row.get(field)!r}")
def _positive_tutor(client, db, data, session_id, lesson, failures):
    case = "positive_tutor"
    status, answer = client.post_json(f"/api/v1/sessions/{session_id}/questions", data["question"])
    expected = data["expectedStatuses"]["tutorPositive"]
    if status != expected or not isinstance(answer, dict):
        failures.append(f"{case}: expected HTTP {expected}, got HTTP {status}")
        return
    answer_id, claims, universe = answer.get("id"), answer.get("groundedClaimIds"), _plan_claim_ids(lesson)
    if not isinstance(answer_id, str) or not answer_id:
        failures.append(f"{case}: answer id missing")
    if universe is None:
        failures.append(f"{case}: plan.scenes[*].evidenceClaimIds unavailable")
    elif not isinstance(claims, list) or not claims or not all(isinstance(c, str) for c in claims):
        failures.append(f"{case}: groundedClaimIds must be a non-empty list of ids, got {claims!r}")
    else:
        unresolved = [c for c in claims if c not in universe]
        if unresolved:
            failures.append(f"{case}: groundedClaimIds not in plan claim universe: {unresolved}")
    result = _db(case, failures, lambda: (db.count("tutor_answers", session_id), db.ledger_rows(session_id, "tutor_answer")))
    if result is None:
        return
    count, rows = result
    expected_count = data["expectedPositiveCounts"]["tutorAnswers"]
    if count != expected_count:
        failures.append(f"{case}: expected tutor_answers count {expected_count}, got {count}")
    _ledger(case, failures, rows, data["expectedPositiveCounts"]["tutorAnswerLedgerRows"], answer_id, data)
def _positive_notes(client, db, data, session_id, failures):
    case = "positive_notes"
    status, note = client.post_json(f"/api/v1/sessions/{session_id}/notes")
    expected = data["expectedStatuses"]["notesPositive"]
    if status != expected or not isinstance(note, dict):
        failures.append(f"{case}: expected HTTP {expected}, got HTTP {status}")
        return
    note_id = note.get("id")
    if not isinstance(note_id, str) or not note_id:
        failures.append(f"{case}: note id missing")
    result = _db(case, failures, lambda: (db.count("notes", session_id), db.ledger_rows(session_id, "note")))
    if result is None:
        return
    count, rows = result
    expected_count = data["expectedPositiveCounts"]["notes"]
    if count != expected_count:
        failures.append(f"{case}: expected notes count {expected_count}, got {count}")
    _ledger(case, failures, rows, data["expectedPositiveCounts"]["noteLedgerRows"], note_id, data)
def _tamper(db, data, case, lesson_id, failures):
    missing = data["missingClaimId"]
    before = _claim_ids(_db(case, failures, lambda: (db.read_packet(lesson_id) or {}).get("claims")))
    if before is None or missing not in before:
        failures.append(f"{case}: missing claim {missing} is absent from the stored packet before tamper")
        return False
    updated = _db(case, failures, lambda: db.tamper_packet(lesson_id, [missing]))
    remaining = _claim_ids(updated.get("claims")) if isinstance(updated, dict) else None
    if remaining is None or missing in remaining:
        failures.append(f"{case}: tamper_packet did not remove claim {missing}")
    after = _claim_ids(_db(case, failures, lambda: (db.read_packet(lesson_id) or {}).get("claims")))
    if after is None or missing in after:
        failures.append(f"{case}: claim {missing} is still present in the stored packet after tamper")
        return False
    return True
def _refusal(client, db, data, session_id, lesson_id, failures, *, case, path):
    table = "tutor_answers" if case == "tutor_refusal" else "notes"
    before = _db(case, failures, lambda: {name: db.count(name, session_id) for name in (table, "cost_entries")})
    if before is None or not _tamper(db, data, case, lesson_id, failures):
        return
    status, body = client.post_json(path, data["question"] if case == "tutor_refusal" else None)
    key = REFUSAL_KEYS[case]
    expected_status, expected_code = data["expectedStatuses"][key], data["expectedCodes"][key]
    if status != expected_status:
        failures.append(f"{case}: expected HTTP {expected_status}, got HTTP {status}")
    if _error_field(body, "code") != expected_code:
        failures.append(f"{case}: expected error code {expected_code}, got {_error_field(body, 'code')}")
    missing, message = data["missingClaimId"], _error_field(body, "message")
    if not isinstance(message, str) or missing not in message:
        failures.append(f"{case}: error message does not name missing claim id {missing}: {message!r}")
    expected_new = data["expectedRefusalNewRows"]
    for name, baseline in before.items():
        after = _db(case, failures, lambda name=name: db.count(name, session_id))
        if after is None:
            continue
        if after - baseline != expected_new:
            failures.append(f"{case}: expected {expected_new} new {name} rows, got {after - baseline}")
def run_grounding_tier(client: EvalsHttpClient, db, fixture=None):
    data = fixture if fixture is not None else load_expected()
    failures: list[str] = []
    positive = _build(client, "positive", failures)
    if positive is None:
        return failures
    session_id, _, lesson = positive
    _positive_tutor(client, db, data, session_id, lesson, failures)
    _positive_notes(client, db, data, session_id, failures)
    for case in ("tutor_refusal", "notes_refusal"):
        built = _build(client, case, failures)
        if built is None:
            continue
        refused_session, refused_lesson, _ = built
        suffix = "questions" if case == "tutor_refusal" else "notes"
        _refusal(client, db, data, refused_session, refused_lesson, failures,
                 case=case, path=f"/api/v1/sessions/{refused_session}/{suffix}")
    status, answer = client.post_json(f"/api/v1/sessions/{session_id}/questions", data["question"])
    expected = data["expectedStatuses"]["tutorPositive"]
    if status != expected or not isinstance(answer, dict):
        failures.append(f"untampered_control: expected HTTP {expected}, got HTTP {status}")
    return failures
