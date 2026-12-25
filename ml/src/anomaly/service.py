"""Služba neuronové sítě (FastAPI), poslouchá jen na 127.0.0.1:8100.

Endpointy:
- GET  /status  stav služby (untrained, training, ready, error), průběh učení, chyba
- POST /train   spustí učení z CSV v data/ (běží na pozadí, průběh je v /status)
- POST /score   jedno okno 60 s pěti veličin -> skóre, hranice, hlášení, odhad hodnot, podíly
               (skóre = největší poměr odchylky k její hranici, hranice je tedy vždy 1)
- POST /reset   vynuluje hlášení a z-score (backend ho volá po výpadku dat)

/score přijme JEN pět veličin. Jakékoli jiné pole (třeba faultActive ze složky
Simulation) odmítne chybou 422, takže se k síti nemůže dostat.

Spuštění:  uv run python -m anomaly.service   (proměnné prostředí PORT, DATA_DIR)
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

HOST = "127.0.0.1"  # jen tento počítač, ne celá síť
DEFAULT_PORT = 8100

Window60 = Annotated[list[float], Field(min_length=WINDOW, max_length=WINDOW)]


class ScoreRequest(BaseModel):
    """Okno posledních 60 s. Jen tyto pět veličin, nic jiného (extra = forbid)."""

    model_config = ConfigDict(extra="forbid")
    speed: Window60
    pressure: Window60
    current: Window60
    temperature: Window60
    rms: Window60


class TrainRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    csv: str  # cesta k CSV uvnitř složky data/, např. "training/train_seed101.csv"


class Service:
    """Stav služby. Učení běží ve vlastním vlákně, aby služba mezitím odpovídala na /status."""

    def __init__(self, data_dir: Path):
        self.data_dir = data_dir
        self.lock = threading.Lock()
        self.trained = storage.load(data_dir)  # po restartu se uložený model načte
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

    # --- učení ---
    def start_training(self, csv_relative: str) -> None:
        path = (self.data_dir / csv_relative).resolve()
        # jen soubory uvnitř data/, žádné cesty mimo
        if self.data_dir not in path.parents or not path.is_file():
            raise HTTPException(400, f"Soubor {csv_relative} v data/ neexistuje")
        with self.lock:
            if self.state == "training":
                raise HTTPException(409, "Učení už běží")
            self.state = "training"
            self.error = None
            self.progress = {"phase": "data", "fraction": 0.0, "message": "Začínám"}
        threading.Thread(target=self._train, args=(path,), daemon=True).start()

    def _train(self, path: Path) -> None:
        def progress(phase, fraction, message):
            self.progress = {"phase": phase, "fraction": fraction, "message": message}

        try:
            trained = train_from_csv(path, progress=progress)
            progress("saving", 1.0, "Ukládám model")
            storage.save(trained, self.data_dir)
            with self.lock:
                self.trained = trained
                self.reset_monitoring()
                self.state = "ready"
                self.progress = {"phase": "done", "fraction": 1.0, "message": "Hotovo"}
        except Exception as error:  # chyba se ukáže na webu
            traceback.print_exc()
            with self.lock:
                self.error = str(error)
                self.state = "error" if self.trained is None else "ready"
                self.progress = {"phase": "error", "fraction": 0.0, "message": str(error)}

    # --- hlídání ---
    def score(self, request: ScoreRequest) -> dict:
        trained = self.trained
        if self.state == "training":
            raise HTTPException(409, "Probíhá učení")
        if trained is None:
            raise HTTPException(409, "Model není naučený")
        values = {name: np.asarray(getattr(request, name), dtype=np.float64) for name in QUANTITIES}

        # jedno okno -> skóre, poměry veličin k hranicím, podíly a odhad hodnot
        result = analyze(trained.model, trained.normalizer, trained.config, trained.thresholds, values, with_expected=True)
        score = float(result.score[0])
        above = score > trained.threshold
        alarm = self.alarm.update(above)
        expected = result.expected[0]  # (60, 5) v jednotkách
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
            # podrobnosti pro popis odchylky na webu (čeho se týká, ne co je za poruchu)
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
    torch.set_num_threads(2)  # hlídání je malé, víc vláken nepotřebuje
    service = Service(data_dir)
    app = FastAPI(title="Detektor anomálií čerpadla")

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
    print(f"Služba neuronové sítě: http://{HOST}:{port}, data {storage.DATA_DIR}")
    uvicorn.run(create_app(), host=HOST, port=port, log_level="warning")


if __name__ == "__main__":
    main()
