"""Paired 2D keeper-reach scenarios. Not a post-shot xG or a medical model."""

from importlib import import_module

import numpy as np

SAMPLES = 65_536
SEED = 3749192


def policy(shot: dict) -> float:
    """Place the keeper on the angle bisector at their observed depth, in metres."""
    # Self-contained: this exact policy also runs in the networkless Modal Sandbox.
    import math

    keeper = shot["keeper"]
    distance = (120 - shot["x"]) * 105 / 120
    lateral = (shot["y"] - 40) * 68 / 80
    angles = [math.atan2(post - lateral, distance) for post in (-3.66, 3.66)]
    to_keeper = (keeper["x"] - shot["x"]) * 105 / 120
    target = lateral + to_keeper * math.tan(sum(angles) / 2)
    return target - (keeper["y"] - 40) * 68 / 80


def simulate(shot: dict, shift: float, delay: int, reference: float, *, gpu=False) -> dict:
    """Compare the same on-frame paths across observed, shifted and bisector positions.

    Positive offsets follow StatsBomb y. Only the user's scenario gets the extra
    delay. A path counts as reachable if it crosses the keeper's plane close
    enough for a standing reach plus a capped lateral dive after reaction.
    """
    keeper = shot["keeper"]
    if not keeper or not shot["x"] < keeper["x"] <= 120:
        raise ValueError("Keeper must be between shooter and goal")
    depth = (120 - shot["x"]) * 105 / 120
    fraction = (keeper["x"] - shot["x"]) / (120 - shot["x"])
    origin = (shot["y"] - 40) * 68 / 80
    centre = (keeper["y"] - 40) * 68 / 80
    seed = SEED + shot["index"]
    rng = np.random.default_rng(seed)
    draws = rng.random((3, SAMPLES), dtype=np.float32)
    # Sweep the full slider as well as the requested comparison on the same draws.
    offsets = np.linspace(-2, 2, 81, dtype=np.float32)
    positions = np.array([0, shift, reference, *offsets], dtype=np.float32)[:, None]
    delays = np.zeros_like(positions)
    delays[1] = delay / 1000
    device = "CPU"
    if gpu:
        torch = import_module("torch")
        device = torch.cuda.get_device_name()
        draws, positions, delays = (
            torch.as_tensor(a, device="cuda") for a in (draws, positions, delays)
        )

    target = (draws[0] - 0.5) * 7.32
    speed = 18 + draws[1] * 12
    reaction = 0.15 + draws[2] * 0.10
    crossing = origin + (target - origin) * fraction
    flight = fraction * (depth**2 + (target - origin) ** 2) ** 0.5 / speed
    reach = 0.65 + ((flight - reaction - delays) * 4.5).clip(0, 3)
    covered = abs(crossing - (centre + positions)) <= reach
    rates = (covered.sum(1) / SAMPLES).tolist()
    return {
        "index": shot["index"],
        "shift": shift,
        "delay": delay,
        "seed": seed,
        "samples": SAMPLES,
        "version": "flat-reach-v1",
        "device": device,
        "baseline": rates[0],
        "alternate": rates[1],
        "reference": rates[2],
        "reference_shift": reference,
        "curve": rates[3:],
    }
