"""Single black-box HTTP client for the evaluation harness.

Explicit timeouts and no retries: a harness that retries hides the flakiness
it exists to detect. Only SCE_EVAL_BASE_URL is read from the environment.
"""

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

    def get_json(self, path: str) -> tuple[int, dict[str, object] | None]:
        """GET path, returning (status_code, parsed_object_or_None).

        Transport failures raise EvalsTransportError without echoing the base
        URL, headers or environment. Non-JSON responses yield a None body so
        the calling check fails rather than looking like a transport fault.
        """
        try:
            response = self._client.get(path)
        except httpx.TransportError as exc:
            raise EvalsTransportError(f"request to {path} failed: {type(exc).__name__}") from exc
        parsed: object
        try:
            parsed = response.json()
        except ValueError:
            parsed = None
        body = parsed if isinstance(parsed, dict) else None
        return response.status_code, body
