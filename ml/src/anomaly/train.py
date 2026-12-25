"""Učení sítě a určení hranic.

Postup:
1. načíst zdravá data (CSV ze simulátoru),
2. rozdělit na souvislé úseky: 3/4 na učení, 1/4 na hranice (data.choose_split),
3. normalizaci spočítat jen z učební části,
4. naučit síť (pevný seed -> stejný výsledek při opakování),
5. na odložené části určit hranice (scoring.fit_thresholds),
6. vrátit model, normalizaci a hranice (uložení řeší storage.save).

Spuštění z příkazové řádky (pro zkoušení):
    uv run python -m anomaly.train --csv ../data/training/train_seed101_24h.csv
"""

from __future__ import annotations

import argparse
import sys
import time
from datetime import datetime, timezone
from typing import Callable

import numpy as np
import torch

from . import data, storage
from . import config as config_module
from .config import DEFAULT_CONFIG
from .features import QUANTITIES, Normalizer, make_windows, transform, volatility
from .model import Autoencoder
from .scoring import analyze, fit_thresholds, model_sizes, network_errors, prepare, training_loss

TRAIN_SEED = 42  # pevný seed učení (počáteční váhy, pořadí oken, zakrývání)
EPOCHS = 40
BATCH_SIZE = 256
LEARNING_RATE = 1e-3
THREADS = 4  # pevný počet vláken: výpočty pak dopadnou vždy stejně

# progress(fáze, hotovo 0..1, zpráva) – posílá průběh službě a ta webu
ProgressFn = Callable[[str, float, str], None]


def _no_progress(phase: str, fraction: float, message: str) -> None:
    pass


def _subset(values: dict[str, np.ndarray], starts: np.ndarray) -> list[dict[str, np.ndarray]]:
    """Souvislé kusy řad, ze kterých jsou vybraná okna (aby se okna nepočítala přes hranici částí)."""
    pieces = []
    run_start = starts[0]
    previous = starts[0]
    for s in list(starts[1:]) + [None]:
        if s is not None and s == previous + 1:
            previous = s
            continue
        end = previous + 60  # poslední okno začíná v previous a má 60 s
        pieces.append({name: values[name][run_start:end] for name in QUANTITIES})
        if s is not None:
            run_start = previous = s
    return pieces


def train_from_csv(csv_path, config: dict = DEFAULT_CONFIG, epochs: int = EPOCHS, seed: int = TRAIN_SEED,
                   progress: ProgressFn = _no_progress) -> storage.TrainedModel:
    started = time.time()
    progress("data", 0.0, "Načítám data")
    columns = data.load_csv(csv_path)
    values = data.only_quantities(columns)  # jen 5 veličin

    # 1) rozdělení na učení a hranice (vyhodí SplitError, když to nejde)
    split = data.choose_split(values["speed"], values["temperature"])
    train_starts = data.window_starts(split.train_blocks)
    val_starts = data.window_starts(split.validation_blocks)

    # 2) normalizace jen z učební části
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

    # 3) učení
    torch.manual_seed(seed)
    torch.set_num_threads(THREADS)
    generator = torch.Generator().manual_seed(seed)  # pořadí oken a zakrývání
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
            loss.backward()  # spočítá, kterým směrem posunout váhy
            optimizer.step()  # posune váhy
            total += loss.item() * len(batch)
        losses.append(total / len(train_x))
        progress("training", (epoch + 1) / epochs, f"Učení: průchod {epoch + 1} z {epochs}")

    # 4) hranice z odložené části
    progress("threshold", 1.0, "Určuji hranice")
    E, Evol, _ = network_errors(model, config, val_p.net_input)
    thresholds = fit_thresholds(config, val_p, E, Evol)

    # kontrola: skóre na odložené části (hranice = 1)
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


def main() -> None:
    sys.stdout.reconfigure(encoding="utf-8")
    parser = argparse.ArgumentParser(description="Naučí detektor z CSV a uloží ho do data/model/")
    parser.add_argument("--csv", required=True)
    parser.add_argument("--epochs", type=int, default=EPOCHS)
    parser.add_argument("--config", default="DEFAULT_CONFIG", help="nastavení z config.py, např. FIRST_VERSION")
    parser.add_argument("--model", default=storage.MODEL_DIR_NAME, help="kam uložit (složka v data/)")
    args = parser.parse_args()
    config = getattr(config_module, args.config)
    trained = train_from_csv(args.csv, config=config, epochs=args.epochs, progress=lambda p, f, m: print(m) if p != "training" else None)
    folder = storage.save(trained, folder=storage.DATA_DIR / args.model)
    m = trained.meta
    print(f"Hotovo za {m['seconds']} s ({trained.config['name']}), uloženo do {folder}")
    print(f"Úseky pro hranice: {m['validation_blocks']}, oken učení {m['train_windows']}, hranice {m['validation_windows']}")
    print(f"Skóre na odložené části (hranice 1): medián {m['validation_score_median']:.3f}, max {m['validation_score_max']:.3f}")


if __name__ == "__main__":
    main()
