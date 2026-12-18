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
