import json

import httpx
import pytest

from sce_evals.http_client import (
    CONNECT_TIMEOUT_S,
    DEFAULT_BASE_URL,
    READ_TIMEOUT_S,
    EvalsHttpClient,
    EvalsTransportError,
    resolve_base_url,
)


def _ok_transport() -> httpx.MockTransport:
    def handler(request: httpx.Request) -> httpx.Response:
        assert request.method == "GET"
        assert request.url.path == "/health/live"
        return httpx.Response(200, json={"status": "ok"})

    return httpx.MockTransport(handler)


def test_client_sets_explicit_connect_and_read_timeouts():
    client = EvalsHttpClient(DEFAULT_BASE_URL, transport=_ok_transport())
    try:
        assert CONNECT_TIMEOUT_S == 10.0
        assert READ_TIMEOUT_S == 30.0
        assert client.timeout.connect == 10.0
        assert client.timeout.read == 30.0
    finally:
        client.close()


def test_get_json_returns_status_and_body():
    with EvalsHttpClient("http://eval.test", transport=_ok_transport()) as client:
        status_code, body = client.get_json("/health/live")
    assert status_code == 200
    assert body == {"status": "ok"}


def test_malformed_json_body_is_none_not_transport_error():
    transport = httpx.MockTransport(lambda request: httpx.Response(200, text="{not json"))
    with EvalsHttpClient("http://eval.test", transport=transport) as client:
        status_code, body = client.get_json("/health/live")
    assert status_code == 200
    assert body is None


def test_transport_error_is_typed_and_does_not_retry():
    calls = 0

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        raise httpx.ConnectError("connection refused", request=request)

    with EvalsHttpClient("http://eval.test", transport=httpx.MockTransport(handler)) as client:
        with pytest.raises(EvalsTransportError):
            client.get_json("/health/live")
    assert calls == 1


def test_timeout_maps_to_typed_transport_error():
    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ReadTimeout("slow response", request=request)

    with EvalsHttpClient("http://eval.test", transport=httpx.MockTransport(handler)) as client:
        with pytest.raises(EvalsTransportError):
            client.get_json("/health/live")


def test_post_json_sends_payload_and_returns_status_and_body():
    captured: dict[str, object] = {}

    def handler(request: httpx.Request) -> httpx.Response:
        captured["method"] = request.method
        captured["path"] = request.url.path
        captured["content_type"] = request.headers.get("content-type")
        captured["body"] = json.loads(request.content)
        return httpx.Response(201, json={"id": "session-1", "state": "queued"})

    with EvalsHttpClient("http://eval.test", transport=httpx.MockTransport(handler)) as client:
        status_code, body = client.post_json("/api/v1/sessions", {"topic": "t"})
    assert status_code == 201
    assert body == {"id": "session-1", "state": "queued"}
    assert captured == {
        "method": "POST",
        "path": "/api/v1/sessions",
        "content_type": "application/json",
        "body": {"topic": "t"},
    }


def test_post_json_without_payload_sends_no_body():
    captured: dict[str, object] = {}

    def handler(request: httpx.Request) -> httpx.Response:
        captured["method"] = request.method
        captured["content"] = request.content
        return httpx.Response(202, json={"state": "queued"})

    with EvalsHttpClient("http://eval.test", transport=httpx.MockTransport(handler)) as client:
        status_code, body = client.post_json("/api/v1/sessions/session-1/build")
    assert status_code == 202
    assert body == {"state": "queued"}
    assert captured == {"method": "POST", "content": b""}


def test_post_json_malformed_json_body_is_none_not_transport_error():
    transport = httpx.MockTransport(lambda request: httpx.Response(200, text="{not json"))
    with EvalsHttpClient("http://eval.test", transport=transport) as client:
        status_code, body = client.post_json("/api/v1/sessions", {"topic": "t"})
    assert status_code == 200
    assert body is None


def test_post_json_transport_error_is_typed_and_does_not_retry():
    calls = 0

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        raise httpx.ConnectError("connection refused", request=request)

    with EvalsHttpClient(
        "http://user:pass@eval.test", transport=httpx.MockTransport(handler)
    ) as client:
        with pytest.raises(EvalsTransportError) as excinfo:
            client.post_json("/api/v1/sessions", {"topic": "t"})
    assert calls == 1
    assert "user:pass" not in str(excinfo.value)
    assert "eval.test" not in str(excinfo.value)


def test_stream_events_parses_sse_data_frames_in_order():
    seen: list[tuple[str, str]] = []
    frames = (
        "id: 1\nevent: queued\ndata: {\"seq\": 1, \"state\": \"queued\"}\n\n"
        "id: 2\nevent: researching\ndata: {\"seq\": 2, \"state\": \"researching\"}\n\n"
        "data: not-json\n\n"
        "data: {\"seq\": 3, \"state\": \"ready\"}\n\n"
    )

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append((request.method, request.url.path))
        return httpx.Response(
            200, text=frames, headers={"content-type": "text/event-stream"}
        )

    with EvalsHttpClient("http://eval.test", transport=httpx.MockTransport(handler)) as client:
        status_code, events = client.stream_events("/api/v1/sessions/session-1/build/events")
    assert seen == [("GET", "/api/v1/sessions/session-1/build/events")]
    assert status_code == 200
    assert events == [
        {"seq": 1, "state": "queued"},
        {"seq": 2, "state": "researching"},
        {"seq": 3, "state": "ready"},
    ]


def test_stream_events_passes_error_status_and_returns_no_events():
    transport = httpx.MockTransport(
        lambda request: httpx.Response(404, json={"error": {"code": "SESSION_NOT_FOUND"}})
    )
    with EvalsHttpClient("http://eval.test", transport=transport) as client:
        status_code, events = client.stream_events("/api/v1/sessions/missing/build/events")
    assert status_code == 404
    assert events == []


def test_stream_events_transport_error_is_typed_and_does_not_retry():
    calls = 0

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        raise httpx.ConnectError("connection refused", request=request)

    with EvalsHttpClient("http://eval.test", transport=httpx.MockTransport(handler)) as client:
        with pytest.raises(EvalsTransportError):
            client.stream_events("/api/v1/sessions/session-1/build/events")
    assert calls == 1


@pytest.mark.parametrize(
    "call",
    [
        lambda client: client.post_json("/api/v1/sessions", {"topic": "t"}),
        lambda client: client.stream_events("/api/v1/sessions/session-1/build/events"),
    ],
    ids=["post_json", "stream_events"],
)
def test_new_methods_map_timeouts_to_typed_transport_error(call):
    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ReadTimeout("slow response", request=request)

    with EvalsHttpClient("http://eval.test", transport=httpx.MockTransport(handler)) as client:
        with pytest.raises(EvalsTransportError):
            call(client)


def test_transport_error_message_hides_base_url_and_headers(capsys):
    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("connection refused", request=request)

    with EvalsHttpClient("http://user:pass@eval.test", transport=httpx.MockTransport(handler)) as client:
        with pytest.raises(EvalsTransportError) as excinfo:
            client.get_json("/health/live")
    captured = capsys.readouterr()
    assert "user:pass" not in str(excinfo.value)
    assert "eval.test" not in str(excinfo.value)
    assert "Authorization" not in str(excinfo.value)
    assert captured.out == ""
    assert captured.err == ""


def test_resolve_base_url_reads_environment_then_falls_back(monkeypatch):
    assert DEFAULT_BASE_URL == "http://127.0.0.1:8081"
    monkeypatch.setenv("SCE_EVAL_BASE_URL", "http://127.0.0.1:9000")
    assert resolve_base_url() == "http://127.0.0.1:9000"
    monkeypatch.delenv("SCE_EVAL_BASE_URL")
    assert resolve_base_url() == "http://127.0.0.1:8081"
    monkeypatch.setenv("SCE_EVAL_BASE_URL", "")
    assert resolve_base_url() == "http://127.0.0.1:8081"
