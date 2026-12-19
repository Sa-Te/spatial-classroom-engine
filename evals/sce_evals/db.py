"""Narrow Tier 3 SQL helpers (P5-tier3-db, P5-tier3-seeding): SCE_EVAL_DATABASE_URL only, /sce_eval re-checked before connecting, lazy psycopg."""
import json
import os
from urllib.parse import urlparse

EVAL_DATABASE_URL_VAR = "SCE_EVAL_DATABASE_URL"
EVAL_DATABASE_SUFFIX = "/sce_eval"
COUNT_QUERIES = {
    "tutor_answers": "SELECT count(*) FROM tutor_answers WHERE session_id = %s",
    "notes": "SELECT count(*) FROM notes n JOIN lessons l ON l.id = n.lesson_id WHERE l.session_id = %s",
    "cost_entries": "SELECT count(*) FROM cost_entries WHERE session_id = %s",
}
LEDGER_QUERY = "SELECT id::text AS id, artefact_kind, artefact_id::text AS artefact_id, provider, model, prompt_version, units, estimated_cost::text AS estimated_cost FROM cost_entries WHERE session_id = %s AND artefact_kind = %s ORDER BY created_at, id"
LEDGER_COLUMNS = ("id", "artefact_kind", "artefact_id", "provider", "model", "prompt_version", "units", "estimated_cost")
PACKET_QUERY = "SELECT ep.payload FROM evidence_packets ep JOIN lessons l ON ep.id = l.evidence_packet_id WHERE l.id = %s"
TAMPER_QUERY = "UPDATE evidence_packets ep SET payload = jsonb_set(ep.payload, '{claims}', COALESCE((SELECT jsonb_agg(c) FROM jsonb_array_elements(ep.payload->'claims') c WHERE c->>'id' <> ALL(%s::text[])), '[]'::jsonb)) FROM lessons l WHERE l.id = %s AND ep.id = l.evidence_packet_id RETURNING ep.payload"
class EvalDatabaseError(Exception):
    """Typed database or database-URL failure for the harness."""
def validate_eval_database_url(url: str | None) -> str:
    message = f"{EVAL_DATABASE_URL_VAR} must be set to a postgres URL ending in {EVAL_DATABASE_SUFFIX}"
    if not isinstance(url, str) or not url:
        raise EvalDatabaseError(message)
    parsed = urlparse(url)
    if parsed.scheme not in ("postgres", "postgresql") or not parsed.netloc or not url.endswith(EVAL_DATABASE_SUFFIX):
        raise EvalDatabaseError(f"{message}; refusing to connect")
    return url
def count_query(table: str) -> str:
    query = COUNT_QUERIES.get(table)
    if query is None:
        raise EvalDatabaseError(f"count table {table!r} is not allowed; allowed: {', '.join(sorted(COUNT_QUERIES))}")
    return query
def _payload_object(payload: object) -> dict[str, object]:
    if isinstance(payload, str):
        payload = json.loads(payload)
    if not isinstance(payload, dict):
        raise EvalDatabaseError("stored packet payload is not a JSON object")
    return payload
def _db_error(action: str, exc: Exception) -> Exception:
    return exc if isinstance(exc, EvalDatabaseError) else EvalDatabaseError(f"{action} failed: {type(exc).__name__}")
class EvalDatabase:
    """Lazy psycopg wrapper exposing only the four Tier 3 helpers."""
    def __init__(self, url: str | None) -> None:
        self._url = validate_eval_database_url(url)
        self._conn = None
    @classmethod
    def from_env(cls) -> "EvalDatabase":
        return cls(os.environ.get("SCE_EVAL_DATABASE_URL"))
    def _connect(self):
        if self._conn is None:
            url = validate_eval_database_url(self._url)
            try:
                import psycopg
            except ImportError as exc:
                raise EvalDatabaseError("psycopg is required for Tier 3 assertions") from exc
            try:
                self._conn = psycopg.connect(url, connect_timeout=10, autocommit=True)
            except psycopg.Error as exc:
                raise EvalDatabaseError(f"cannot connect to the evaluation database: {type(exc).__name__}") from exc
        return self._conn
    def _query(self, query: str, params: tuple, *, fetch_all: bool = False, action: str = "query"):
        try:
            with self._connect().cursor() as cur:
                cur.execute(query, params)
                return cur.fetchall() if fetch_all else cur.fetchone()
        except Exception as exc:
            raise _db_error(action, exc) from exc
    def count(self, table: str, session_id: str) -> int:
        row = self._query(count_query(table), (session_id,), action="count query")
        if row is None:
            raise EvalDatabaseError("count query returned no row")
        return int(row[0])
    def ledger_rows(self, session_id: str, artefact_kind: str) -> list[dict[str, object]]:
        rows = self._query(LEDGER_QUERY, (session_id, artefact_kind), fetch_all=True, action="ledger query")
        return [dict(zip(LEDGER_COLUMNS, row, strict=True)) for row in rows]
    def read_packet(self, lesson_id: str) -> dict[str, object] | None:
        row = self._query(PACKET_QUERY, (lesson_id,), action="packet read")
        return None if row is None else _payload_object(row[0])
    def tamper_packet(self, lesson_id: str, removed_claim_ids: list[str]) -> dict[str, object] | None:
        wanted = [claim_id for claim_id in removed_claim_ids if isinstance(claim_id, str)]
        if not wanted:
            raise EvalDatabaseError("tamper_packet requires at least one claim id")
        row = self._query(TAMPER_QUERY, (wanted, lesson_id), action="packet tamper")
        return None if row is None else _payload_object(row[0])
    def close(self) -> None:
        if self._conn is not None:
            try: self._conn.close()
            finally: self._conn = None
    def __enter__(self) -> "EvalDatabase":
        return self
    def __exit__(self, *exc: object) -> None:
        self.close()
