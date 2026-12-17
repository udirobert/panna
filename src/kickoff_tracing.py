"""Opt-in Langfuse export for the replay, isolated from broadcast telemetry."""

import logging
import os
import re
from contextlib import contextmanager
from functools import lru_cache
from pathlib import Path

try:
    from dotenv import dotenv_values
    from langfuse import Langfuse
    from opentelemetry.sdk.trace import TracerProvider
except ImportError:
    Langfuse = None

LOCAL_CONFIG = Path(__file__).resolve().parents[1] / ".env.langfuse.local"
CLOUDS = {"https://cloud.langfuse.com", "https://us.cloud.langfuse.com"}
logger = logging.getLogger(__name__)


@lru_cache(maxsize=1)
def _connection():
    # Never combine credentials from a local project with another environment.
    if Langfuse is None:
        return None, None
    config = (
        os.environ
        if "PANNA_LANGFUSE" in os.environ
        else dotenv_values(LOCAL_CONFIG, interpolate=False)
    )
    if config.get("PANNA_LANGFUSE") != "1":
        return None, None
    host = (config.get("LANGFUSE_BASE_URL") or "").rstrip("/")
    public = config.get("LANGFUSE_PUBLIC_KEY")
    secret = config.get("LANGFUSE_SECRET_KEY")
    if host not in CLOUDS or not public or not secret:
        logger.warning("Incomplete Langfuse configuration; using the local receipt only")
        return None, None
    project = config.get("LANGFUSE_PROJECT_ID") or ""
    url = f"{host}/project/{project}/traces" if re.fullmatch(r"[\w-]+", project) else None
    client = Langfuse(
        base_url=host,
        public_key=public,
        secret_key=secret,
        tracer_provider=TracerProvider(),
        environment="panna-kickoff",
        timeout=3,
        flush_interval=1,
    )
    return client, url


@contextmanager
def observation(name, kind, parent=None, **attributes):
    """Don't pass the SDK an exception, fan question, verdict or raw model output."""
    span = None
    output = {}
    try:
        if kind == "agent":
            parent, _ = _connection()
        if parent is not None:
            span = parent.start_observation(name=name, as_type=kind, **attributes)
    except Exception:
        logger.warning("Could not start Panna trace")
    try:
        yield span, output
    finally:
        if span is not None:
            try:
                if not output:
                    span.update(level="ERROR", status_message="Investigation interrupted")
                elif kind == "generation" and output.get("cost_usd") is not None:
                    span.update(output=output, cost_details={"total": output["cost_usd"]})
                else:
                    span.update(output=output)
            except Exception:
                logger.warning("Could not update Panna trace")
            try:
                span.end()
            except Exception:
                logger.warning("Could not complete Panna trace")


def trace_reference(root) -> dict:
    """A reference to the queued trace, not a claim of successful remote delivery."""
    if root is None:
        return {}
    try:
        trace_id = root.trace_id
        if not re.fullmatch(r"[0-9a-f]{32}", trace_id) or not int(trace_id, 16):
            return {}
        _, url = _connection()
        result = {"langfuse_id": trace_id}
        if url:
            result["langfuse_url"] = f"{url}/{trace_id}"
        return result
    except Exception:
        logger.warning("Could not resolve Panna trace reference")
        return {}
