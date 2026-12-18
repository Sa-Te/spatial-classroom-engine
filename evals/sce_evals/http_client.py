"""Single black-box HTTP client for the evaluation harness.

Explicit timeouts and no retries: a harness that retries hides the flakiness
it exists to detect. The CLI reads SCE_EVAL_BASE_URL and SCE_EVAL_DATABASE_URL
from the environment; the client reads no environment variable itself.
"""

import json
import os

import httpx

DEFAULT_BASE_URL = "http://127.0.0.1:8081"
CONNECT_TIMEOUT_S = 10.0
READ_TIMEOUT_S = 30.0

DEFAULT_TIMEOUT = httpx.Timeout(
    connect=CONNECT_TIMEOUT_S,
    read=READ_TIMEOUT_S,
    write=CONNECT_TIMEOUT_S,
    pool=CONNECT_TIMEOUT_S,
)


class EvalsTransportError(Exception):
    """The server could not be reached or the transport failed."""


def resolve_base_url() -> str:
    """Resolve the default base URL from SCE_EVAL_BASE_URL, else the local default."""
    value = os.environ.get("SCE_EVAL_BASE_URL")
    return value if value else DEFAULT_BASE_URL


class EvalsHttpClient:
    """One httpx client per run. Construct with a MockTransport in tests."""

    def __init__(self, base_url: str, *, transport: httpx.BaseTransport | None = None) -> None:
        self._base_url = base_url.rstrip("/")
        self._client = httpx.Client(
            base_url=self._base_url,
            timeout=DEFAULT_TIMEOUT,
            transport=transport,
            trust_env=False,
        )

    @property
    def timeout(self) -> httpx.Timeout:
        return self._client.timeout

    def __enter__(self) -> "EvalsHttpClient":
        return self

    def __exit__(self, *exc: object) -> None:
        self.close()

    def close(self) -> None:
        self._client.close()

    def _parse(self, response: httpx.Response) -> object | None:
        try:
            return response.json()
        except ValueError:
            return None

    def get_json(self, path: str) -> tuple[int, object | None]:
        """GET path -> (status_code, parsed JSON or None); transport faults raise EvalsTransportError."""
        try:
            response = self._client.get(path)
        except httpx.TransportError as exc:
            raise EvalsTransportError(f"request to {path} failed: {type(exc).__name__}") from exc
        return response.status_code, self._parse(response)

    def post_json(self, path: str, payload: object | None = None) -> tuple[int, object | None]:
        """POST path, sending payload as JSON when given; same timeout and error rules."""
        try:
            response = self._client.post(path) if payload is None else self._client.post(path, json=payload)
        except httpx.TransportError as exc:
            raise EvalsTransportError(f"request to {path} failed: {type(exc).__name__}") from exc
        return response.status_code, self._parse(response)

    def stream_events(self, path: str) -> tuple[int, list[dict[str, object]]]:
        """GET an SSE stream and return (status_code, data JSON objects) in order."""
        try:
            with self._client.stream("GET", path) as response:
                status_code, text = response.status_code, response.read().decode("utf-8")
        except httpx.TransportError as exc:
            raise EvalsTransportError(f"request to {path} failed: {type(exc).__name__}") from exc
        events: list[dict[str, object]] = []
        for line in text.splitlines():
            if not line.startswith("data:"): continue
            try:
                parsed = json.loads(line[5:].strip())
            except ValueError:
                continue
            if isinstance(parsed, dict): events.append(parsed)
        return status_code, events
