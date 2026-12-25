"""Anomaly alarm with a delay (so that it does not flicker) and z-score for comparison.

Both are used the same way in live monitoring (service.py) and in the test (evaluate.py),
so the test measures exactly what runs live.
"""

from __future__ import annotations

from collections import deque

import numpy as np

from .features import QUANTITIES

ALARM_ON_SECONDS = 3  # the alarm starts after 3 consecutive seconds above the limit
ALARM_OFF_SECONDS = 10  # and ends after 10 consecutive seconds below the limit


class AlarmState:
    """Alarm with a delayed start and end.

    update(above_limit) is called once per second and returns whether the alarm is on right now.
    """

    def __init__(self, on_seconds: int = ALARM_ON_SECONDS, off_seconds: int = ALARM_OFF_SECONDS):
        self.on_seconds = on_seconds
        self.off_seconds = off_seconds
        self.reset()

    def reset(self) -> None:
        self.active = False
        self.above_count = 0  # how many seconds in a row the score is above the limit
        self.below_count = 0  # how many seconds in a row it is below the limit

    def update(self, above: bool) -> bool:
        if above:
            self.above_count += 1
            self.below_count = 0
            if not self.active and self.above_count >= self.on_seconds:
                self.active = True
        else:
            self.below_count += 1
            self.above_count = 0
            if self.active and self.below_count >= self.off_seconds:
                self.active = False
        return self.active


# --- z-score with a sliding window (for comparison with the detector) ---

ZSCORE_WINDOW = 300  # the last 5 minutes
ZSCORE_LIMIT = 4.0  # reports when the value is more than 4 standard deviations away
# lower bound of the deviation = sensor noise; for a stopped machine the deviation is otherwise zero
# and the first movement would give an infinite z-score
ZSCORE_MIN_STD = {"speed": 1.0, "pressure": 0.01, "current": 0.05, "temperature": 0.05, "rms": 0.02}


class ZScoreDetector:
    """For each quantity: z = (new value - mean of the last 5 min) / standard deviation."""

    def __init__(self, window: int = ZSCORE_WINDOW, limit: float = ZSCORE_LIMIT):
        self.window = window
        self.limit = limit
        self.alarm = AlarmState()
        self.reset()

    def reset(self) -> None:
        self.history = {name: deque(maxlen=self.window) for name in QUANTITIES}
        self.alarm.reset()

    def prime(self, values: dict[str, list[float]]) -> None:
        """Fills the history with values from the window (after a start or a data outage)."""
        for name in QUANTITIES:
            self.history[name].extend(values[name])

    def update(self, latest: dict[str, float]) -> dict:
        """Adds the newest values. Returns the z-scores, whether any is over the limit, and the alarm state."""
        z = {}
        for name in QUANTITIES:
            past = np.asarray(self.history[name], dtype=np.float64)
            if len(past) >= 10:
                std = max(float(past.std()), ZSCORE_MIN_STD[name])
                z[name] = (latest[name] - float(past.mean())) / std
            else:
                z[name] = 0.0
            self.history[name].append(latest[name])
        above = any(abs(v) > self.limit for v in z.values())
        return {"z": z, "above": above, "alarm": self.alarm.update(above)}
