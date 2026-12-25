"""Saving and loading the trained model (folder data/model/)."""

from __future__ import annotations

import json
import os
from dataclasses import dataclass
from pathlib import Path

import torch

from .config import FIRST_VERSION, with_current_name
from .features import Normalizer
from .model import Autoencoder
from .scoring import model_sizes

PROJECT_ROOT = Path(__file__).resolve().parents[3]
# the data folder can be changed with the environment variable DATA_DIR
DATA_DIR = Path(os.environ.get("DATA_DIR", PROJECT_ROOT / "data")).resolve()
MODEL_DIR_NAME = "model"


@dataclass
class TrainedModel:
    model: Autoencoder
    normalizer: Normalizer
    config: dict  # detector configuration (config.py)
    thresholds: dict  # limits set from the held-out part
    meta: dict  # information about the training (seed, numbers of windows, split, ...)

    # the score is always a ratio to the limit, so the limit is 1
    threshold: float = 1.0


def model_dir(data_dir: Path = DATA_DIR) -> Path:
    return data_dir / MODEL_DIR_NAME


def save(trained: TrainedModel, data_dir: Path = DATA_DIR, folder: Path | None = None) -> Path:
    """Saves the network weights (model.pt) and the configuration, normalisation, limits and training description (model.json)."""
    folder = folder or model_dir(data_dir)
    folder.mkdir(parents=True, exist_ok=True)
    # first to temporary files, then rename, so that a half-written model is never left behind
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
    """Loads the saved model. Returns None when there is none."""
    folder = folder or model_dir(data_dir)
    weights, info_path = folder / "model.pt", folder / "model.json"
    if not weights.exists() or not info_path.exists():
        return None
    info = json.loads(info_path.read_text(encoding="utf-8"))
    config = with_current_name(info.get("config", FIRST_VERSION))
    if "volatility_band" in config and isinstance(config["volatility_band"], list):
        config["volatility_band"] = tuple(config["volatility_band"])
    # a model saved by the first version had only one limit, under the key "threshold"
    thresholds = info.get("thresholds") or {"global": float(info["threshold"])}
    model = Autoencoder(*model_sizes(config))
    model.load_state_dict(torch.load(weights, weights_only=True))
    model.eval()
    return TrainedModel(model, Normalizer.from_dict(info["normalizer"]), config, thresholds, info["meta"])
