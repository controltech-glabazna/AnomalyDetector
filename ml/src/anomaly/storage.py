"""Saving and loading the trained models. Each algorithm has its own folder:

    data/model/autoencoder/        model.pt (network weights) + model.json
    data/model/gradient-boosting/  models.joblib (five models) + model.json
"""

from __future__ import annotations

import json
import os
from dataclasses import dataclass
from pathlib import Path

import joblib
import sklearn
import torch

from .algorithms import AUTOENCODER, BOOSTING
from .boosting import BoostingModel, input_names
from .config import FIRST_VERSION, with_current_name
from .features import QUANTITIES, Normalizer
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
    algorithm: str = AUTOENCODER


AnyModel = TrainedModel | BoostingModel


def model_dir(data_dir: Path = DATA_DIR, algorithm: str = AUTOENCODER) -> Path:
    return data_dir / MODEL_DIR_NAME / algorithm


def move_old_model(data_dir: Path = DATA_DIR) -> None:
    """Before gradient boosting was added, the autoencoder was saved directly in data/model/. Moves it to its own folder."""
    old, new = data_dir / MODEL_DIR_NAME, model_dir(data_dir, AUTOENCODER)
    names = ("model.pt", "model.json")
    if (new / "model.json").exists() or not all((old / name).exists() for name in names):
        return
    new.mkdir(parents=True, exist_ok=True)
    for name in names:
        (old / name).replace(new / name)


def save(trained: AnyModel, data_dir: Path = DATA_DIR, folder: Path | None = None) -> Path:
    """Saves the model and the configuration, normalisation, limits and training description (model.json)."""
    folder = folder or model_dir(data_dir, trained.algorithm)
    folder.mkdir(parents=True, exist_ok=True)
    # first to temporary files, then rename, so that a half-written model is never left behind
    boosting = trained.algorithm == BOOSTING
    model_name = "models.joblib" if boosting else "model.pt"
    weights_tmp, info_tmp = folder / f"{model_name}.tmp", folder / "model.json.tmp"
    if boosting:
        joblib.dump(trained.models, weights_tmp)
    else:
        torch.save(trained.model.state_dict(), weights_tmp)
    info = {
        "config": trained.config,
        "thresholds": trained.thresholds,
        "normalizer": trained.normalizer.to_dict(),
        "meta": trained.meta,
    }
    if boosting:
        info["inputs"] = trained.inputs
        info["sklearn"] = sklearn.__version__
    info_tmp.write_text(json.dumps(info, indent=2, ensure_ascii=False), encoding="utf-8")
    weights_tmp.replace(folder / model_name)
    info_tmp.replace(folder / "model.json")
    return folder


def load_boosting(folder: Path) -> BoostingModel | None:
    models_path, info_path = folder / "models.joblib", folder / "model.json"
    if not models_path.exists() or not info_path.exists():
        return None
    info = json.loads(info_path.read_text(encoding="utf-8"))
    if info["sklearn"] != sklearn.__version__:
        # the library does not guarantee that models saved by another version work the same
        print(f"Gradient boosting was saved by scikit-learn {info['sklearn']}, now {sklearn.__version__} is installed. Train it again.")
        return None
    # the saved inputs must be exactly those the code computes now (and never the estimated quantity)
    if info["inputs"] != {name: input_names(name, info["config"]) for name in QUANTITIES}:
        print("Gradient boosting was saved with other inputs than this version uses. Train it again.")
        return None
    # joblib can run code stored in the file, so only our own file from data/ is loaded
    return BoostingModel(joblib.load(models_path), info["inputs"], Normalizer.from_dict(info["normalizer"]),
                         info["config"], info["thresholds"], info["meta"])


def load(data_dir: Path = DATA_DIR, folder: Path | None = None, algorithm: str = AUTOENCODER) -> AnyModel | None:
    """Loads the saved model of the given algorithm. Returns None when there is none."""
    if folder is None:
        move_old_model(data_dir)
        folder = model_dir(data_dir, algorithm)
    if algorithm == BOOSTING:
        return load_boosting(folder)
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
