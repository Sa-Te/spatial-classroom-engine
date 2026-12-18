"""Shared plumbing for the stateful tiers 0-2; they measure structure, determinism and geometry only."""
from sce_evals.http_client import EvalsHttpClient
TOPIC = "Why does Earth have seasons?"
AUDIENCE = {"ageBand": "16+", "readingLevel": "intro", "priorKnowledge": "none", "pace": "standard"}
def create_session(client: EvalsHttpClient):
    status, session = client.post_json("/api/v1/sessions", {"topic": TOPIC, "audience": AUDIENCE, "ageGateAccepted": True})
    session_id = session.get("id") if isinstance(session, dict) else None
    if status != 201 or not isinstance(session_id, str):
        return None, f"POST /api/v1/sessions: expected 201 with id, got HTTP {status}"
    return session_id, None
def start_build(client: EvalsHttpClient, session_id: str):
    status, _ = client.post_json(f"/api/v1/sessions/{session_id}/build")
    return None if status == 202 else f"POST build: expected 202, got HTTP {status}"
def read_states(client: EvalsHttpClient, session_id: str):
    status, events = client.stream_events(f"/api/v1/sessions/{session_id}/build/events")
    if status != 200:
        return None, f"GET build events: expected 200, got HTTP {status}"
    return [e.get("state") for e in events if isinstance(e.get("state"), str)], None
def read_lesson(client: EvalsHttpClient, session_id: str):
    status, body = client.get_json(f"/api/v1/sessions/{session_id}/lesson")
    if status != 200 or not isinstance(body, dict):
        return None, f"GET lesson: expected 200 object, got HTTP {status}"
    return body, None
def create_built_lesson(client: EvalsHttpClient):
    session_id, failure = create_session(client)
    if failure is None: failure = start_build(client, session_id)
    states = None
    if failure is None: states, failure = read_states(client, session_id)
    if failure is None and (not states or states[-1] != "ready"): failure = f"build did not reach ready: {states}"
    return (None, failure) if failure is not None else read_lesson(client, session_id)
