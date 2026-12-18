"""Tier 1: determinism across two identical builds (P5-tier1-canonical)."""
from sce_evals.canonical import canonical_json
from sce_evals.http_client import EvalsHttpClient
from sce_evals.tiers import create_session, read_lesson, read_states, start_build
EXPECTED_STATES = ["queued", "researching", "planning", "composing", "directing", "validating", "ready"]
def _summary(lesson):
    """Derive (lessonDurationMs, sceneCount, cueCount); LessonView has no duration field.

    lessonDurationMs is the longest measured utterance end (startMs + durationMs)
    across the lesson's scenes. Utterance timings are the only measured time in
    LessonView, so this is a deterministic structural fingerprint, not the
    resolved timeline duration.
    """
    scenes = lesson.get("scenes")
    if not isinstance(scenes, list) or not scenes: return None
    longest_ms = cue_count = 0
    for scene in scenes:
        sheet = scene.get("cueSheet") if isinstance(scene, dict) else None
        cues = sheet.get("cues") if isinstance(sheet, dict) else None
        utterances = scene.get("utterances") if isinstance(scene, dict) else None
        if not isinstance(cues, list) or not isinstance(utterances, list): return None
        cue_count += len(cues)
        for utterance in utterances:
            start_ms = utterance.get("startMs") if isinstance(utterance, dict) else None
            duration_ms = utterance.get("durationMs") if isinstance(utterance, dict) else None
            if not all(isinstance(v, int) and not isinstance(v, bool) and v >= 0 for v in (start_ms, duration_ms)): return None
            longest_ms = max(longest_ms, start_ms + duration_ms)
    return longest_ms, len(scenes), cue_count
def run_determinism_tier(client: EvalsHttpClient):
    failures, lessons = [], []
    for label in ("A", "B"):
        session_id, failure = create_session(client)
        states = None
        if failure is None:
            failure = start_build(client, session_id)
        if failure is None:
            states, failure = read_states(client, session_id)
        if failure is None and states != EXPECTED_STATES:
            failure = f"expected states {EXPECTED_STATES}, got {states}"
        lesson = None
        if failure is None:
            lesson, failure = read_lesson(client, session_id)
        lessons.append(lesson)
        if failure is not None:
            failures.append(f"{label}: {failure}")
    if failures:
        return failures
    first, second = lessons
    if first is None or second is None:
        return ["lesson payload missing"]
    if canonical_json(first) != canonical_json(second):
        failures.append("canonicalised lesson payloads are not byte-identical")
    summaries = (_summary(first), _summary(second))
    if summaries[0] is None or summaries[1] is None:
        return failures + ["lesson summary could not be derived"]
    if summaries[0] != summaries[1]:
        failures.append(f"lesson summary mismatch (lessonDurationMs, scenes, cues): {summaries[0]} != {summaries[1]}")
    return failures
