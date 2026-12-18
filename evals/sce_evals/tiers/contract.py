"""Tier 0: route-level contract responses (P5-tier0-scope); primitives/anchors/bounds stay vitest's."""
import json
from pathlib import Path
from sce_evals.http_client import EvalsHttpClient
FIXTURE = Path(__file__).resolve().parents[2] / "fixtures" / "tier012" / "contract_cases.json"
SESSION_KEYS = {"id", "topic", "audience", "state", "createdAt", "expiresAt"}
UNKNOWN_SESSION = "00000000-0000-4000-8000-000000000001"
def load_cases():
    return json.loads(FIXTURE.read_text(encoding="utf-8"))
def _error_code(body):
    error = body.get("error") if isinstance(body, dict) else None
    return error.get("code") if isinstance(error, dict) and isinstance(error.get("code"), str) else None
def run_contract_tier(client: EvalsHttpClient, fixture=None):
    data = fixture if fixture is not None else load_cases()
    failures = []
    status, session = client.post_json("/api/v1/sessions", data["createBody"])
    session_id = session.get("id") if isinstance(session, dict) else None
    if status != 201 or not isinstance(session, dict) or set(session) != SESSION_KEYS or not isinstance(session_id, str):
        failures.append(f"positive POST /sessions: expected 201 and six SessionView keys, got HTTP {status}")
        session_id = UNKNOWN_SESSION
    for case in data["cases"]:
        path = case["path"].replace("{unbuiltSessionId}", session_id)
        if case["method"] == "POST":
            status, payload = client.post_json(path, case.get("body"))
        else:
            status, payload = client.get_json(path)
        name, expected_code = case["name"], case["expectedCode"]
        if status != case["expectedStatus"]:
            failures.append(f"{name}: expected HTTP {case['expectedStatus']}, got {status}")
        if expected_code is not None and _error_code(payload) != expected_code:
            failures.append(f"{name}: expected error code {expected_code}, got {_error_code(payload)}")
    status, teachers = client.get_json("/api/v1/teachers")
    teacher_ids = sorted(t["id"] for t in teachers if isinstance(t, dict) and isinstance(t.get("id"), str)) if status == 200 and isinstance(teachers, list) else None
    expected_ids = sorted(data["teacherIds"])
    if teacher_ids != expected_ids:
        failures.append(f"positive GET /teachers: expected {expected_ids}, got {teacher_ids} (HTTP {status})")
    return failures
