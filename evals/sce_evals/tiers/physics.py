"""Tier 2: physics and scene invariants over a built lesson (P5-tier2-physics)."""
import json
import math
from pathlib import Path
from sce_evals.http_client import EvalsHttpClient
from sce_evals.tiers import create_built_lesson
FIXTURE = Path(__file__).resolve().parents[2] / "fixtures" / "tier012" / "physics_expected.json"
FRAMINGS = {"wideSideProfile", "mediumFront", "closeUpFace", "wideHighAngle", "overShoulderBoard"}
MIN_DEG, MAX_DEG = 1.0, 90.0
def shadow_length_m(sun_elevation_deg):
    """Independent 1 m upright oracle; clamped to [1, 90]; exactly 0 at 90."""
    clamped = min(MAX_DEG, max(MIN_DEG, sun_elevation_deg))
    return 0.0 if clamped >= MAX_DEG else 1.0 / math.tan(math.radians(clamped))
def load_expected():
    return json.loads(FIXTURE.read_text(encoding="utf-8"))
def _finite(value):
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)
def _check_oracle(data):
    elevs = data.get("elevationSequenceDeg") if isinstance(data, dict) else None
    if not isinstance(elevs, list) or len(elevs) < 2 or not all(_finite(v) and MIN_DEG <= v <= MAX_DEG for v in elevs):
        return [f"physics fixture: invalid elevation sequence: {elevs}"]
    computed = [shadow_length_m(v) for v in elevs]
    failures = []
    if any(later <= earlier for earlier, later in zip(elevs, elevs[1:])):
        failures.append(f"elevations not increasing: {elevs}")
    if any(later >= earlier for earlier, later in zip(computed, computed[1:])):
        failures.append(f"shadowLengthM not monotonically decreasing: {computed}")
    if MAX_DEG not in elevs or computed[elevs.index(MAX_DEG)] != 0.0:
        failures.append("elevation sequence must contain 90 with shadowLengthM exactly 0")
    return failures
def _check_lesson(lesson, expected_elevations):
    scenes = lesson.get("scenes") if isinstance(lesson, dict) else None
    failures = []
    if not isinstance(scenes, list) or not scenes: failures.append("lesson: scenes must be a non-empty list"); scenes = []
    for index, scene in enumerate(scenes):
        spec = scene.get("sceneSpec") if isinstance(scene, dict) else None
        sheet = scene.get("cueSheet") if isinstance(scene, dict) else None
        if not isinstance(spec, dict) or not isinstance(sheet, dict): failures.append(f"scene {index}: missing sceneSpec or cueSheet"); continue
        anchors = {a for a in spec.get("anchors", []) if isinstance(a, str)} if isinstance(spec.get("anchors"), list) else set()
        for item in spec.get("manipulables") if isinstance(spec.get("manipulables"), list) else []:
            values = [item.get(key) if isinstance(item, dict) else None for key in ("min", "max", "default")]
            if not all(_finite(v) for v in values) or not values[0] <= values[1] or not values[0] <= values[2] <= values[1]:
                failures.append(f"scene {index}: manipulable outside [min, max]: {item}")
        cues = sheet.get("cues")
        if not isinstance(cues, list): failures.append(f"scene {index}: cueSheet.cues must be a list"); cues = []
        for cue in cues:
            if not isinstance(cue, dict): failures.append(f"scene {index}: cue must be an object"); continue
            primitive, cue_id = cue.get("primitive"), cue.get("id")
            params = cue.get("params") if isinstance(cue.get("params"), dict) else {}
            if primitive == "light.keyFromSun":
                elevation = params.get("sunElevationDeg")
                if not _finite(elevation) or not MIN_DEG <= elevation <= MAX_DEG or elevation not in expected_elevations:
                    failures.append(f"scene {index} cue {cue_id}: sunElevationDeg {elevation} invalid")
            elif primitive in ("camera.lockOff", "camera.cut") and params.get("framing") not in FRAMINGS:
                failures.append(f"scene {index} cue {cue_id}: framing {params.get('framing')} not in closed five")
            elif primitive in ("teacher.lookAt", "teacher.point") and params.get("target") not in anchors:
                failures.append(f"scene {index} cue {cue_id}: anchor {params.get('target')} not declared")
    return failures
def run_physics_tier(client: EvalsHttpClient, expected=None):
    data = expected if expected is not None else load_expected()
    failures = _check_oracle(data)
    lesson, failure = create_built_lesson(client)
    if failure is not None:
        return failures + [failure]
    elevations = data.get("elevationSequenceDeg") if isinstance(data, dict) else []
    return failures + _check_lesson(lesson, set(elevations) if isinstance(elevations, list) else set())
