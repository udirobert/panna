"""Exercise the real exporter against a loopback OTLP receiver, never Langfuse Cloud."""

import gzip
import json
from http.server import BaseHTTPRequestHandler, HTTPServer
from threading import Thread
from unittest.mock import MagicMock
from uuid import uuid4

import pytest

pytest.importorskip("langfuse")
pytest.importorskip("dotenv")
pytest.importorskip("claude_agent_sdk")

from opentelemetry.proto.collector.trace.v1.trace_service_pb2 import (  # noqa: E402
    ExportTraceServiceRequest,
)

from src import investigate  # noqa: E402
from src import kickoff_tracing as tracing  # noqa: E402


@pytest.fixture
def config(monkeypatch, tmp_path):
    tracing._connection.cache_clear()
    monkeypatch.setattr(tracing, "LOCAL_CONFIG", tmp_path / "config")
    monkeypatch.delenv("PANNA_LANGFUSE", raising=False)
    monkeypatch.delenv("LANGFUSE_OTEL_TRACES_EXPORT_PATH", raising=False)
    monkeypatch.setenv("NO_PROXY", "127.0.0.1")
    yield tracing.LOCAL_CONFIG
    tracing._connection.cache_clear()


def test_trace_requires_explicit_opt_in_and_complete_config(config, monkeypatch):
    factory = MagicMock()
    monkeypatch.setattr(tracing, "Langfuse", factory)
    for text in ("", "PANNA_LANGFUSE=1\n", "PANNA_LANGFUSE=1\nLANGFUSE_BASE_URL=https://invalid"):
        config.write_text(text)
        tracing._connection.cache_clear()
        with tracing.observation("test", "agent") as (span, _output):
            assert span is None
    factory.assert_not_called()


def test_trace_errors_do_not_mask_analysis_errors(monkeypatch):
    client = MagicMock()
    span = client.start_observation.return_value
    span.update.side_effect = RuntimeError("offline")
    span.end.side_effect = RuntimeError("still offline")
    monkeypatch.setattr(tracing, "_connection", lambda: (client, None))
    with pytest.raises(ValueError, match="invalid evidence"), tracing.observation("test", "agent"):
        raise ValueError("invalid evidence")
    span.end.assert_called_once()
    assert "invalid evidence" not in str(client.mock_calls)


def test_real_sdk_exports_one_redacted_trace(config, monkeypatch):
    batches = []

    class Receiver(BaseHTTPRequestHandler):
        def do_POST(self):
            body = self.rfile.read(int(self.headers["Content-Length"]))
            if self.headers.get("Content-Encoding") == "gzip":
                body = gzip.decompress(body)
            batches.append((self.path, body))
            self.send_response(200)
            self.send_header("Content-Type", "application/x-protobuf")
            self.end_headers()

    class FakeClaude:
        def __init__(self, options):
            self.responses = iter(
                [
                    '{"tools":["keeper","finishing","sequence"],"player":""}',
                    "Private verdict example.",
                ]
            )

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            pass

        async def query(self, prompt):
            pass

        async def receive_response(self):
            yield investigate.ResultMessage(
                subtype="success",
                duration_ms=1,
                duration_api_ms=1,
                is_error=False,
                num_turns=1,
                session_id="test",
                result=next(self.responses),
                total_cost_usd=0.002,
            )

    monkeypatch.setattr(investigate, "ClaudeSDKClient", FakeClaude)
    state = {
        "at": 3663,
        "saves": 1,
        "off_target": 0,
        "shots": [
            {"index": 2409, "player": "Bergkamp", "at": 3663, "outcome": "Saved", "xg": 0.17}
        ],
    }
    with HTTPServer(("127.0.0.1", 0), Receiver) as http:
        base = f"http://127.0.0.1:{http.server_port}"
        monkeypatch.setattr(tracing, "CLOUDS", {base})
        config.write_text(
            f"PANNA_LANGFUSE=1\nLANGFUSE_BASE_URL={base}\nLANGFUSE_PROJECT_ID=replay\n"
            f"LANGFUSE_PUBLIC_KEY=pk-lf-{uuid4().hex}\nLANGFUSE_SECRET_KEY=local-only-test\n"
        )
        worker = Thread(target=http.serve_forever, daemon=True)
        worker.start()
        try:
            answer = investigate.investigate(
                state, "private fan question", False, True, api_key="test-provider-key"
            )
            client, _ = tracing._connection()
            client.flush()
        finally:
            http.shutdown()
            worker.join()

    receipt = answer["trace"]
    assert receipt["langfuse_url"] == f"{base}/project/replay/traces/{receipt['langfuse_id']}"
    spans = []
    for path, body in batches:
        assert path == "/api/public/otel/v1/traces"
        for secret in (
            b"private fan question",
            b"test-provider-key",
            b"local-only-test",
            b"Private verdict example",
        ):
            assert secret not in body
        request = ExportTraceServiceRequest.FromString(body)
        spans.extend(
            s
            for resource in request.resource_spans
            for scope in resource.scope_spans
            for s in scope.spans
        )
    assert {s.trace_id.hex() for s in spans} == {receipt["langfuse_id"]}
    (root,) = (s for s in spans if not s.parent_span_id)
    assert root.name == "Ask the Cottage"
    assert {s.name for s in spans if s.parent_span_id == root.span_id} == {
        "Choose evidence",
        "keeper",
        "finishing",
        "sequence",
        "Explain verdict",
        "Check citations",
    }
    keeper = next(s for s in spans if s.name == "keeper")
    attributes = {a.key: a.value.string_value for a in keeper.attributes}
    assert json.loads(attributes["langfuse.observation.output"])["indices"] == [2409]
