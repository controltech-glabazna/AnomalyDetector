"""Hlášení anomálie se zpožděním (aby neblikalo) a z-score pro srovnání.

Obojí se používá stejně při živém hlídání (service.py) i v testu (evaluate.py),
aby test měřil přesně to, co běží naživo.
"""

from __future__ import annotations

from collections import deque

import numpy as np

from .features import QUANTITIES

ALARM_ON_SECONDS = 3  # hlášení začne po 3 sekundách po sobě nad hranicí
ALARM_OFF_SECONDS = 10  # a skončí po 10 sekundách po sobě pod hranicí


class AlarmState:
    """Hlášení se zpožděním začátku i konce.

    update(nad_hranici) se volá jednou za sekundu a vrací, jestli hlášení právě platí.
    """

    def __init__(self, on_seconds: int = ALARM_ON_SECONDS, off_seconds: int = ALARM_OFF_SECONDS):
        self.on_seconds = on_seconds
        self.off_seconds = off_seconds
        self.reset()

    def reset(self) -> None:
        self.active = False
        self.above_count = 0  # kolik sekund po sobě je skóre nad hranicí
        self.below_count = 0  # kolik sekund po sobě je pod hranicí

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


# --- z-score s klouzavým oknem (pro srovnání se sítí) ---

ZSCORE_WINDOW = 300  # posledních 5 minut
ZSCORE_LIMIT = 4.0  # hlásí, když je hodnota dál než 4 směrodatné odchylky
# spodní mez odchylky = šum snímače; u stojícího stroje je odchylka jinak nula
# a první pohyb by dal nekonečné z-score
ZSCORE_MIN_STD = {"speed": 1.0, "pressure": 0.01, "current": 0.05, "temperature": 0.05, "rms": 0.02}


class ZScoreDetector:
    """Pro každou veličinu: z = (nová hodnota - průměr posledních 5 min) / směrodatná odchylka."""

    def __init__(self, window: int = ZSCORE_WINDOW, limit: float = ZSCORE_LIMIT):
        self.window = window
        self.limit = limit
        self.alarm = AlarmState()
        self.reset()

    def reset(self) -> None:
        self.history = {name: deque(maxlen=self.window) for name in QUANTITIES}
        self.alarm.reset()

    def prime(self, values: dict[str, list[float]]) -> None:
        """Naplní historii hodnotami z okna (po startu nebo po výpadku dat)."""
        for name in QUANTITIES:
            self.history[name].extend(values[name])

    def update(self, latest: dict[str, float]) -> dict:
        """Přidá nejnovější hodnoty. Vrací z-score veličin, jestli je některá za mezí a stav hlášení."""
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
