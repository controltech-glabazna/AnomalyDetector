"""Uložení a načtení naučeného modelu (složka data/model/)."""

from __future__ import annotations

import json
import os
from dataclasses import dataclass
from pathlib import Path

import torch

from .features import Normalizer
from .model import Autoencoder

PROJECT_ROOT = Path(__file__).resolve().parents[3]
# složka s daty jde změnit proměnnou prostředí DATA_DIR
DATA_DIR = Path(os.environ.get("DATA_DIR", PROJECT_ROOT / "data")).resolve()
MODEL_DIR_NAME = "model"


@dataclass
class TrainedModel:
    model: Autoencoder
    normalizer: Normalizer
    threshold: float
    meta: dict  # informace o učení (seed, počty oken, rozdělení, ...)


def model_dir(data_dir: Path = DATA_DIR) -> Path:
    return data_dir / MODEL_DIR_NAME


def save(trained: TrainedModel, data_dir: Path = DATA_DIR) -> Path:
    """Uloží váhy sítě (model.pt) a normalizaci, hranici a popis učení (model.json)."""
    folder = model_dir(data_dir)
    folder.mkdir(parents=True, exist_ok=True)
    # nejdřív do dočasných souborů a pak přejmenovat, aby nikdy nezůstal napůl zapsaný model
    weights_tmp = folder / "model.pt.tmp"
    info_tmp = folder / "model.json.tmp"
    torch.save(trained.model.state_dict(), weights_tmp)
    info = {"threshold": trained.threshold, "normalizer": trained.normalizer.to_dict(), "meta": trained.meta}
    info_tmp.write_text(json.dumps(info, indent=2, ensure_ascii=False), encoding="utf-8")
    weights_tmp.replace(folder / "model.pt")
    info_tmp.replace(folder / "model.json")
    return folder


def load(data_dir: Path = DATA_DIR) -> TrainedModel | None:
    """Načte uložený model. Když žádný není, vrátí None."""
    folder = model_dir(data_dir)
    weights, info_path = folder / "model.pt", folder / "model.json"
    if not weights.exists() or not info_path.exists():
        return None
    info = json.loads(info_path.read_text(encoding="utf-8"))
    model = Autoencoder()
    model.load_state_dict(torch.load(weights, weights_only=True))
    model.eval()
    return TrainedModel(model, Normalizer.from_dict(info["normalizer"]), float(info["threshold"]), info["meta"])
