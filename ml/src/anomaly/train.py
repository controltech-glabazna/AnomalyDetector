"""Training the network and setting the limits.

Steps:
1. load healthy data (a CSV from the simulator),
2. split it into continuous blocks: 3/4 for training, 1/4 for the limits (data.choose_split),
3. compute the normalisation from the training part only,
4. train the network (fixed seed -> the same result when repeated),
5. set the limits on the held-out part (scoring.fit_thresholds),
6. return the model, normalisation and limits (saving is done by storage.save).

Running from the command line (for experiments):
    uv run python -m anomaly.train --csv ../data/training/train_seed101_24h_starts24h.csv
"""

from __future__ import annotations

import argparse
import sys
import time
from datetime import datetime, timezone
from typing import Callable

import numpy as np
import torch

from . import boosting, data, storage
from . import config as config_module
from .algorithms import ALGORITHMS, AUTOENCODER, BOOSTING
from .config import DEFAULT_CONFIG
from .features import QUANTITIES, Normalizer, make_windows, transform, volatility
from .model import Autoencoder
from .scoring import analyze, fit_thresholds, model_sizes, network_errors, prepare, training_loss

TRAIN_SEED = 42  # fixed training seed (initial weights, order of windows, masking)
EPOCHS = 40
BATCH_SIZE = 256
LEARNING_RATE = 1e-3
THREADS = 4  # fixed number of threads: the computations then always come out the same

# progress(phase, done 0..1, message) – sends the progress to the service, which passes it to the web
ProgressFn = Callable[[str, float, str], None]


def _no_progress(phase: str, fraction: float, message: str) -> None:
    pass


def _subset(values: dict[str, np.ndarray], starts: np.ndarray) -> list[dict[str, np.ndarray]]:
    """Continuous pieces of the series that hold the chosen windows (so that no window crosses the boundary between parts)."""
    pieces = []
    run_start = starts[0]
    previous = starts[0]
    for s in list(starts[1:]) + [None]:
        if s is not None and s == previous + 1:
            previous = s
            continue
        end = previous + 60  # the last window starts at previous and has 60 s
        pieces.append({name: values[name][run_start:end] for name in QUANTITIES})
        if s is not None:
            run_start = previous = s
    return pieces


def train_from_csv(csv_path, config: dict = DEFAULT_CONFIG, epochs: int = EPOCHS, seed: int = TRAIN_SEED,
                   progress: ProgressFn = _no_progress) -> storage.TrainedModel:
    started = time.time()
    progress("data", 0.0, "Loading data")
    columns = data.load_csv(csv_path)
    values = data.only_quantities(columns)  # only the 5 quantities

    # 1) split into training and limits (raises SplitError when it is not possible)
    split = data.choose_split(values["speed"], values["temperature"], with_starts=config.get("training_start_hours", 0) > 0)
    train_starts = data.window_starts(split.train_blocks)
    val_starts = data.window_starts(split.validation_blocks)

    # 2) normalisation from the training part only
    windows = make_windows(transform(values))
    vols = volatility(windows)
    normalizer = Normalizer.fit(windows[train_starts], vols[train_starts])

    def prepared_for(starts):
        parts = [prepare(piece, normalizer, config) for piece in _subset(values, starts)]
        return type(parts[0])(
            np.concatenate([p.windows for p in parts]), np.concatenate([p.vols for p in parts]),
            np.concatenate([p.net_input for p in parts]), np.concatenate([p.regime for p in parts]),
        )

    train_p, val_p = prepared_for(train_starts), prepared_for(val_starts)
    train_x = torch.from_numpy(train_p.net_input)

    # 3) training
    torch.manual_seed(seed)
    torch.set_num_threads(THREADS)
    generator = torch.Generator().manual_seed(seed)  # order of windows and masking
    model = Autoencoder(*model_sizes(config))
    optimizer = torch.optim.Adam(model.parameters(), lr=LEARNING_RATE)
    losses = []
    for epoch in range(epochs):
        model.train()
        order = torch.randperm(len(train_x), generator=generator)
        total = 0.0
        for start in range(0, len(order), BATCH_SIZE):
            batch = train_x[order[start : start + BATCH_SIZE]]
            loss = training_loss(model, config, batch, generator)
            optimizer.zero_grad()
            loss.backward()  # computes in which direction to move the weights
            optimizer.step()  # moves the weights
            total += loss.item() * len(batch)
        losses.append(total / len(train_x))
        progress("training", (epoch + 1) / epochs, f"Training: pass {epoch + 1} of {epochs}")

    # 4) limits from the held-out part
    progress("threshold", 1.0, "Setting the limits")
    E, Evol, _ = network_errors(model, config, val_p.net_input)
    thresholds = fit_thresholds(config, val_p, E, Evol)

    # check: score on the held-out part (limit = 1)
    val_scores = np.concatenate([
        analyze(model, normalizer, config, thresholds, piece).score for piece in _subset(values, val_starts)
    ])

    meta = {
        "created": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "csv": str(csv_path),
        "train_seed": seed,
        "epochs": epochs,
        "quantities": list(QUANTITIES),
        "train_blocks": split.train_blocks,
        "validation_blocks": split.validation_blocks,
        "train_coverage": split.train_coverage,
        "validation_coverage": split.validation_coverage,
        "train_windows": int(len(train_x)),
        "validation_windows": int(len(val_p.net_input)),
        "validation_change_windows": int(val_p.regime.sum()),
        "final_train_loss": losses[-1],
        "validation_score_median": float(np.median(val_scores)),
        "validation_score_max": float(np.max(val_scores)),
        "validation_above_fraction": float(np.mean(val_scores > 1)),
        "seconds": round(time.time() - started, 1),
    }
    return storage.TrainedModel(model, normalizer, dict(config), thresholds, meta)


def train_algorithm(algorithm: str, csv_path, progress: ProgressFn = _no_progress) -> storage.AnyModel:
    """Trains the chosen algorithm with its default configuration (used by the Learn button)."""
    if algorithm == BOOSTING:
        return boosting.train_from_csv(csv_path, progress=progress)
    return train_from_csv(csv_path, progress=progress)


def main() -> None:
    sys.stdout.reconfigure(encoding="utf-8")
    parser = argparse.ArgumentParser(description="Trains the detector from a CSV and saves it to data/model/")
    parser.add_argument("--csv", required=True)
    parser.add_argument("--algorithm", choices=ALGORITHMS, default=AUTOENCODER)
    parser.add_argument("--epochs", type=int, default=EPOCHS)
    parser.add_argument("--seed", type=int, default=TRAIN_SEED, help="seed of the training of the autoencoder (experiments only)")
    parser.add_argument("--config", default="DEFAULT_CONFIG", help="configuration of the autoencoder from config.py, e.g. FIRST_VERSION")
    parser.add_argument("--model", help="save it to another folder in data/")
    args = parser.parse_args()
    folder = storage.DATA_DIR / args.model if args.model else None
    if args.algorithm == BOOSTING:
        boosted = train_algorithm(BOOSTING, args.csv, progress=lambda p, f, m: print(m))
        print(f"Done in {boosted.meta['seconds']} s, saved to {storage.save(boosted, folder=folder)}")
        return
    config = getattr(config_module, args.config)
    trained = train_from_csv(args.csv, config=config, epochs=args.epochs, seed=args.seed, progress=lambda p, f, m: print(m) if p != "training" else None)
    folder = storage.save(trained, folder=folder)
    m = trained.meta
    print(f"Done in {m['seconds']} s ({trained.config['name']}), saved to {folder}")
    print(f"Blocks for the limits: {m['validation_blocks']}, training windows {m['train_windows']}, limit windows {m['validation_windows']}")
    print(f"Score on the held-out part (limit 1): median {m['validation_score_median']:.3f}, max {m['validation_score_max']:.3f}")


if __name__ == "__main__":
    main()
