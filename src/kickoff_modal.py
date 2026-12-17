"""Ephemeral Modal execution for keeper scenarios — no deploys, no secrets.

Two steps per call: a network-blocked Sandbox recomputes the pure positioning
policy from the frozen shot dict (provenance for the reference reach), then one
GPU function runs the paired batch. At most one remote run is in flight.
"""

from __future__ import annotations

import inspect
import json
import threading

import modal

from src.keeper import policy

app = modal.App("panna-kickoff")

image = (
    modal.Image.from_registry("pytorch/pytorch:2.6.0-cuda12.4-cudnn9-runtime")
    .pip_install("numpy>=2,<3")
    .add_local_python_source("src")
)


class BusyError(RuntimeError):
    """A remote simulation is already in flight."""


_lock = threading.Lock()


@app.function(image=image, gpu="T4", timeout=90)
def batch(shot: dict, shift: float, delay: int, reference: float) -> dict:
    from src.keeper import simulate

    return simulate(shot, shift, delay, reference, gpu=True)


def remote_run(shot: dict, shift: float, delay: int) -> dict:
    if not _lock.acquire(blocking=False):
        raise BusyError("remote simulation already in progress")
    try:
        with app.run():
            code = (
                "import json,sys\n"
                + inspect.getsource(policy)
                + "\nprint(json.dumps(policy(json.loads(sys.argv[1]))))"
            )
            sb = modal.Sandbox.create(
                "python",
                "-c",
                code,
                json.dumps(shot),
                app=app,
                image=modal.Image.debian_slim(python_version="3.12"),
                block_network=True,
                timeout=20,
            )
            sb.wait()
            if sb.returncode != 0:
                raise RuntimeError("Policy failed")
            reference = json.loads(sb.stdout.read())
            return {
                **batch.remote(shot, shift, delay, reference),
                "sandbox_id": sb.object_id,
            }
    finally:
        _lock.release()
