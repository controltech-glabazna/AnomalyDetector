"""Uložení a načtení naučeného modelu (složka data/model/)."""

from __future__ import annotations

import json
import os
from dataclasses import dataclass
from pathlib import Path

import torch

from .config import FIRST_VERSION
from .features import Normalizer
from .model import Autoencoder
from .scoring import model_sizes

PROJECT_ROOT = Path(__file__).resolve().parents[3]
# složka s daty jde změnit proměnnou prostředí DATA_DIR
DATA_DIR = Path(os.environ.get("DATA_DIR", PROJECT_ROOT / "data")).resolve()
MODEL_DIR_NAME = "model"


@dataclass
class TrainedModel:
    model: Autoencoder
    normalizer: Normalizer
    config: dict  # nastavení detektoru (config.py)
    thresholds: dict  # hranice určené z odložené části
    meta: dict  # informace o učení (seed, počty oken, rozdělení, ...)

    # skóre je vždy poměr k hranici, hranice je tedy 1
    threshold: float = 1.0


def model_dir(data_dir: Path = DATA_DIR) -> Path:
    return data_dir / MODEL_DIR_NAME


def save(trained: TrainedModel, data_dir: Path = DATA_DIR, folder: Path | None = None) -> Path:
    """Uloží váhy sítě (model.pt) a nastavení, normalizaci, hranice a popis učení (model.json)."""
    folder = folder or model_dir(data_dir)
    folder.mkdir(parents=True, exist_ok=True)
    # nejdřív do dočasných souborů a pak přejmenovat, aby nikdy nezůstal napůl zapsaný model
    weights_tmp, info_tmp = folder / "model.pt.tmp", folder / "model.json.tmp"
    torch.save(trained.model.state_dict(), weights_tmp)
    info = {
        "config": trained.config,
        "thresholds": trained.thresholds,
        "normalizer": trained.normalizer.to_dict(),
        "meta": trained.meta,
    }
    info_tmp.write_text(json.dumps(info, indent=2, ensure_ascii=False), encoding="utf-8")
    weights_tmp.replace(folder / "model.pt")
    info_tmp.replace(folder / "model.json")
    return folder


def load(data_dir: Path = DATA_DIR, folder: Path | None = None) -> TrainedModel | None:
    """Načte uložený model. Když žádný není, vrátí None."""
    folder = folder or model_dir(data_dir)
    weights, info_path = folder / "model.pt", folder / "model.json"
    if not weights.exists() or not info_path.exists():
        return None
    info = json.loads(info_path.read_text(encoding="utf-8"))
    config = info.get("config", FIRST_VERSION)
    if "volatility_band" in config and isinstance(config["volatility_band"], list):
        config["volatility_band"] = tuple(config["volatility_band"])
    # model uložený první verzí měl jen jednu hranici pod klíčem "threshold"
    thresholds = info.get("thresholds") or {"global": float(info["threshold"])}
    model = Autoencoder(*model_sizes(config))
    model.load_state_dict(torch.load(weights, weights_only=True))
    model.eval()
    return TrainedModel(model, Normalizer.from_dict(info["normalizer"]), config, thresholds, info["meta"])
