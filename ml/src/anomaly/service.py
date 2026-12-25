"""Detection service (FastAPI), listens only on 127.0.0.1:8100.

Endpoints:
- GET  /status  state of the service (untrained, training, ready, error), training progress, error
- POST /train   starts training from a CSV in data/ (runs in the background, progress is in /status)
- POST /score   one 60 s window of five quantities -> score, limit, alarm, estimated values, shares
               (score = the largest ratio of a deviation to its limit, so the limit is always 1)
- POST /reset   resets the alarm and z-score (the backend calls it after a data outage)

/score accepts ONLY the five quantities. Any other field (such as faultActive from the
Simulation folder) is rejected with error 422, so it cannot reach the detector.

Run:  uv run python -m anomaly.service   (environment variables PORT, DATA_DIR)
"""

from __future__ import annotations

import os
import threading
import traceback
from pathlib import Path
from typing import Annotated

import numpy as np
import torch
import uvicorn
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel, ConfigDict, Field

from . import storage
from .detector import AlarmState, ZScoreDetector
from .features import QUANTITIES, WINDOW
from .scoring import analyze
from .train import train_from_csv

HOST = "127.0.0.1"  # this computer only, not the whole network
DEFAULT_PORT = 8100

Window60 = Annotated[list[float], Field(min_length=WINDOW, max_length=WINDOW)]


class ScoreRequest(BaseModel):
    """Window of the last 60 s. Only these five quantities, nothing else (extra = forbid)."""

    model_config = ConfigDict(extra="forbid")
    speed: Window60
    pressure: Window60
    current: Window60
    temperature: Window60
    rms: Window60


class TrainRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    csv: str  # path to a CSV inside the data/ folder, e.g. "training/train_seed101.csv"


class Service:
    """State of the service. Training runs in its own thread, so that the service keeps answering /status."""

    def __init__(self, data_dir: Path):
        self.data_dir = data_dir
        self.lock = threading.Lock()
        self.trained = storage.load(data_dir)  # after a restart the saved model is loaded
        self.state = "ready" if self.trained else "untrained"
        self.progress = {"phase": None, "fraction": 0.0, "message": ""}
        self.error = None
        self.alarm = AlarmState()
        self.zscore = ZScoreDetector()
        self.zscore_primed = False

    def status(self) -> dict:
        info = None
        if self.trained:
            m = self.trained.meta
            info = {"threshold": self.trained.threshold, "created": m.get("created"), "config": self.trained.config.get("name"),
                    "train_windows": m.get("train_windows"), "validation_windows": m.get("validation_windows")}
        return {"state": self.state, "progress": self.progress, "error": self.error, "model": info}

    def reset_monitoring(self) -> None:
        self.alarm.reset()
        self.zscore.reset()
        self.zscore_primed = False

    # --- training ---
    def start_training(self, csv_relative: str) -> None:
        path = (self.data_dir / csv_relative).resolve()
        # only files inside data/, no paths outside
        if self.data_dir not in path.parents or not path.is_file():
            raise HTTPException(400, f"File {csv_relative} does not exist in data/")
        with self.lock:
            if self.state == "training":
                raise HTTPException(409, "Training is already running")
            self.state = "training"
            self.error = None
            self.progress = {"phase": "data", "fraction": 0.0, "message": "Starting"}
        threading.Thread(target=self._train, args=(path,), daemon=True).start()

    def _train(self, path: Path) -> None:
        def progress(phase, fraction, message):
            self.progress = {"phase": phase, "fraction": fraction, "message": message}

        try:
            trained = train_from_csv(path, progress=progress)
            progress("saving", 1.0, "Saving the model")
            storage.save(trained, self.data_dir)
            with self.lock:
                self.trained = trained
                self.reset_monitoring()
                self.state = "ready"
                self.progress = {"phase": "done", "fraction": 1.0, "message": "Done"}
        except Exception as error:  # the error is shown on the web
            traceback.print_exc()
            with self.lock:
                self.error = str(error)
                self.state = "error" if self.trained is None else "ready"
                self.progress = {"phase": "error", "fraction": 0.0, "message": str(error)}

    # --- monitoring ---
    def score(self, request: ScoreRequest) -> dict:
        trained = self.trained
        if self.state == "training":
            raise HTTPException(409, "Training is in progress")
        if trained is None:
            raise HTTPException(409, "The model is not trained")
        values = {name: np.asarray(getattr(request, name), dtype=np.float64) for name in QUANTITIES}

        # one window -> score, ratios of quantities to their limits, shares and estimated values
        result = analyze(trained.model, trained.normalizer, trained.config, trained.thresholds, values, with_expected=True)
        score = float(result.score[0])
        above = score > trained.threshold
        alarm = self.alarm.update(above)
        expected = result.expected[0]  # (60, 5) in units
        contributions = result.contributions[0]

        if not self.zscore_primed:
            self.zscore.prime({name: values[name][:-1].tolist() for name in QUANTITIES})
            self.zscore_primed = True
        z = self.zscore.update({name: float(values[name][-1]) for name in QUANTITIES})

        return {
            "score": score,
            "threshold": trained.threshold,
            "above": above,
            "alarm": alarm,
            "expected": {name: float(expected[-1, i]) for i, name in enumerate(QUANTITIES)},
            "expectedWindow": {name: expected[:, i].round(4).tolist() for i, name in enumerate(QUANTITIES)},
            "contributions": {name: float(contributions[i]) for i, name in enumerate(QUANTITIES)},
            "ratios": {name: float(result.ratios[0, i]) for i, name in enumerate(QUANTITIES)},
            # details for describing the deviation on the web (what it concerns, not which fault it is)
            "details": {
                name: {
                    "valueRatio": float(result.value_ratios[0, i]),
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
        service.start_training(request.csv)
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
