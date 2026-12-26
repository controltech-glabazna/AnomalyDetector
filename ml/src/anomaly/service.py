"""Detection service (FastAPI), listens only on 127.0.0.1:8100.

Endpoints:
- GET  /status  which algorithm is being trained, progress, and for each algorithm: state, error, model
- POST /train   starts training of one algorithm from a CSV in data/ (runs in the background, progress is in /status)
- POST /score   the algorithm + the uninterrupted history of five quantities (60 s to 15 min 59 s)
               -> score, limit, alarm, estimated values, shares
               (score = the largest ratio of a deviation to its limit, so the limit is always 1)
- POST /reset   resets the alarm and z-score (the backend calls it after a data outage)

/score accepts ONLY the five quantities and the choice of the algorithm. Any other field (such as faultActive
from the Simulation folder) is rejected with error 422, so it cannot reach the detector.

Run:  uv run python -m anomaly.service   (environment variables PORT, DATA_DIR)
"""

from __future__ import annotations

import os
import threading
import traceback
from pathlib import Path
from typing import Annotated, Literal

import numpy as np
import torch
import uvicorn
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel, ConfigDict, Field, model_validator

from . import storage
from .algorithms import ALGORITHMS, LABELS, MAX_HISTORY
from .detector import AlarmState, ZScoreDetector
from .evaluate import analyze_with, quantity_order
from .features import QUANTITIES, WINDOW
from .train import train_algorithm

HOST = "127.0.0.1"  # this computer only, not the whole network
DEFAULT_PORT = 8100

Series = Annotated[list[float], Field(min_length=WINDOW, max_length=MAX_HISTORY)]
AlgorithmName = Literal[ALGORITHMS]


class ScoreRequest(BaseModel):
    """The algorithm and the uninterrupted history, one value per second. Only these five quantities, nothing else (extra = forbid)."""

    model_config = ConfigDict(extra="forbid")
    algorithm: AlgorithmName
    speed: Series
    pressure: Series
    current: Series
    temperature: Series
    rms: Series

    @model_validator(mode="after")
    def same_length(self):
        if len({len(getattr(self, name)) for name in QUANTITIES}) != 1:
            raise ValueError("All quantities must have the same length")
        return self


class TrainRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    algorithm: AlgorithmName
    csv: str  # path to a CSV inside the data/ folder, e.g. "training/train_seed101.csv"


def number(value) -> float | None:
    """NaN (no estimate yet) is sent as null."""
    return None if np.isnan(value) else float(value)


class Service:
    """State of the service. Training runs in its own thread, so that the service keeps answering /status."""

    def __init__(self, data_dir: Path):
        self.data_dir = data_dir
        self.lock = threading.Lock()
        # after a restart the saved models are loaded (None = not trained)
        self.trained = {name: storage.load(data_dir, algorithm=name) for name in ALGORITHMS}
        self.errors = {name: None for name in ALGORITHMS}  # last training error of each algorithm
        self.training = None  # which algorithm is being trained right now
        self.progress = {"phase": None, "fraction": 0.0, "message": ""}
        self.active = None  # the algorithm that evaluated the last window
        self.alarm = AlarmState()
        self.zscore = ZScoreDetector()
        self.zscore_primed = False

    def algorithm_status(self, name: str) -> dict:
        trained, error = self.trained[name], self.errors[name]
        info = None
        if trained:
            m = trained.meta
            info = {"threshold": trained.threshold, "created": m.get("created"), "config": trained.config.get("name"),
                    "train_windows": m.get("train_windows"), "validation_windows": m.get("validation_windows")}
        # after a failed training the previous model stays in use
        state = "training" if self.training == name else "ready" if trained else "error" if error else "untrained"
        return {"state": state, "error": error, "model": info}

    def status(self) -> dict:
        return {"training": self.training, "progress": self.progress,
                "algorithms": {name: self.algorithm_status(name) for name in ALGORITHMS}}

    def reset_monitoring(self) -> None:
        self.alarm.reset()
        self.zscore.reset()
        self.zscore_primed = False

    # --- training ---
    def start_training(self, algorithm: str, csv_relative: str) -> None:
        path = (self.data_dir / csv_relative).resolve()
        # only files inside data/, no paths outside
        if self.data_dir not in path.parents or not path.is_file():
            raise HTTPException(400, f"File {csv_relative} does not exist in data/")
        with self.lock:
            if self.training:
                raise HTTPException(409, "Training is already running")
            self.training = algorithm
            self.errors[algorithm] = None
            self.progress = {"phase": "data", "fraction": 0.0, "message": "Starting"}
        threading.Thread(target=self._train, args=(algorithm, path), daemon=True).start()

    def _train(self, algorithm: str, path: Path) -> None:
        def progress(phase, fraction, message):
            self.progress = {"phase": phase, "fraction": fraction, "message": message}

        try:
            trained = train_algorithm(algorithm, path, progress=progress)
            progress("saving", 1.0, "Saving the model")
            storage.save(trained, self.data_dir)
            with self.lock:
                self.trained[algorithm] = trained
                self.reset_monitoring()
                self.training = None
                self.progress = {"phase": "done", "fraction": 1.0, "message": "Done"}
        except Exception as error:  # the error is shown on the web
            traceback.print_exc()
            with self.lock:
                self.errors[algorithm] = str(error)
                self.training = None
                self.progress = {"phase": "error", "fraction": 0.0, "message": str(error)}

    # --- monitoring ---
    def score(self, request: ScoreRequest) -> dict:
        trained = self.trained[request.algorithm]
        if self.training:
            raise HTTPException(409, "Training is in progress")
        if trained is None:
            raise HTTPException(409, f"{LABELS[request.algorithm]} is not trained")
        if request.algorithm != self.active:
            # after a switch the alarms start from zero; the z-score history does not depend on the algorithm and stays
            self.active = request.algorithm
            self.alarm.reset()
            self.zscore.alarm.reset()
        values = {name: np.asarray(getattr(request, name), dtype=np.float64) for name in QUANTITIES}

        # one window -> score, ratios of quantities to their limits, shares and estimated values
        result = analyze_with(trained, values, last_only=True)
        score = float(result.score[0])
        above = score > trained.threshold
        alarm = self.alarm.update(above)
        expected = result.expected[0]  # (60, 5) in units, NaN = no estimate
        contributions = result.contributions[0]

        if not self.zscore_primed:
            self.zscore.prime({name: values[name][-WINDOW:-1].tolist() for name in QUANTITIES})
            self.zscore_primed = True
        z = self.zscore.update({name: float(values[name][-1]) for name in QUANTITIES})

        return {
            "algorithm": request.algorithm,
            "score": score,
            "threshold": trained.threshold,
            "above": above,
            "alarm": alarm,
            "expected": {name: number(expected[-1, i]) for i, name in enumerate(QUANTITIES)},
            "expectedWindow": {name: [number(v) for v in expected[:, i].round(4)] for i, name in enumerate(QUANTITIES)},
            "contributions": {name: float(contributions[i]) for i, name in enumerate(QUANTITIES)},
            "ratios": {name: float(result.ratios[0, i]) for i, name in enumerate(QUANTITIES)},
            "order": quantity_order(trained, result.ratios[0]),  # for the description, the main quantity first
            # details for describing the deviation on the web (what it concerns, not which fault it is)
            "details": {
                name: {
                    "valueRatio": number(result.value_ratios[0, i]),
                    "volatilityRatio": float(result.volatility_ratios[0, i]) if result.volatility_ratios is not None else None,
                    "direction": "above" if result.value_direction[0, i] > 0 else "below",
                    "volatility": "low" if result.volatility_low[0, i] else "high",
                }
                for i, name in enumerate(QUANTITIES)
            },
            "regime": "change" if result.regime[0] else "steady",
            "zscore": z,
        }


def create_app(data_dir: Path = storage.DATA_DIR) -> FastAPI:
    torch.set_num_threads(2)  # monitoring is small, it needs no more threads
    service = Service(data_dir)
    app = FastAPI(title="Pump anomaly detector")

    @app.get("/status")
    def get_status():
        return service.status()

    @app.post("/train")
    def post_train(request: TrainRequest):
        service.start_training(request.algorithm, request.csv)
        return service.status()

    @app.post("/score")
    def post_score(request: ScoreRequest):
        return service.score(request)

    @app.post("/reset")
    def post_reset():
        service.reset_monitoring()
        return {"ok": True}

    app.state.service = service
    return app


def main() -> None:
    port = int(os.environ.get("PORT", DEFAULT_PORT))
    print(f"Detection service: http://{HOST}:{port}, data {storage.DATA_DIR}")
    uvicorn.run(create_app(), host=HOST, port=port, log_level="warning")


if __name__ == "__main__":
    main()
