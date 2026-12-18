"""Canonicalise lesson payloads for Tier 1 determinism (P5-tier1-canonical)."""
import json
import re
_UUID = re.compile(r"[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}")
_ISO = re.compile(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})")
def canonicalise(payload):
    """Replace UUIDs and ISO timestamps, positionally in encounter order."""
    counts = {"uuid": 0, "timestamp": 0}
    def sub(kind):
        def run(_m):
            counts[kind] += 1
            return f"<{kind}:{counts[kind]}>"
        return run
    def replace(text):
        return _ISO.sub(sub("timestamp"), _UUID.sub(sub("uuid"), text))
    def walk(value):
        if isinstance(value, dict):
            return {key: walk(value[key]) for key in sorted(value)}
        if isinstance(value, list):
            return [walk(item) for item in value]
        return replace(value) if isinstance(value, str) else value
    return walk(payload)
def canonical_json(payload):
    return json.dumps(canonicalise(payload), sort_keys=True, separators=(",", ":"), ensure_ascii=False)
