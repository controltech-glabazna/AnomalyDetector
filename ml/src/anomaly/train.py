"""Učení sítě a určení hranice anomálie.

Postup:
1. načíst 8 h zdravých dat (CSV ze simulátoru),
2. rozdělit na souvislé úseky: 12 na učení, 4 na hranici (data.choose_split),
3. normalizaci spočítat jen z učební části,
4. naučit síť (40 průchodů daty, pevný seed -> stejný výsledek při opakování),
5. na odložené části spočítat skóre a hranici = 99,9. percentil,
6. vrátit model, normalizaci a hranici (uložení řeší storage.save).

Spuštění z příkazové řádky (pro zkoušení):
    uv run python -m anomaly.train --csv ../data/training/train_seed101.csv
"""

from __future__ import annotations

import argparse
import time
from datetime import datetime, timezone
from typing import Callable

import numpy as np
import torch

from . import data, storage
from .features import QUANTITIES, Normalizer, make_windows, transform, volatility
from .model import Autoencoder, evaluate_vectors, group_errors, score_from_groups

TRAIN_SEED = 42  # pevný seed učení (počáteční váhy a pořadí oken)
EPOCHS = 40
BATCH_SIZE = 256
LEARNING_RATE = 1e-3
THRESHOLD_PERCENTILE = 99.9
THREADS = 4  # pevný počet vláken: výpočty pak dopadnou vždy stejně

# progress(fáze, hotovo 0..1, zpráva) – posílá průběh službě a ta webu
ProgressFn = Callable[[str, float, str], None]


def _no_progress(phase: str, fraction: float, message: str) -> None:
    pass


def train_from_csv(csv_path, epochs: int = EPOCHS, seed: int = TRAIN_SEED, progress: ProgressFn = _no_progress) -> storage.TrainedModel:
    started = time.time()
    progress("data", 0.0, "Načítám data")
    columns = data.load_csv(csv_path)
    values = data.only_quantities(columns)  # jen 5 veličin

    # 1) rozdělení na učení a hranici (vyhodí SplitError, když to nejde)
    split = data.choose_split(values["speed"], values["temperature"])
    train_starts = data.window_starts(split.train_blocks)
    val_starts = data.window_starts(split.validation_blocks)

    # 2) okna a kolísání pro celou řadu, pak výběr podle začátků
    windows = make_windows(transform(values))  # (T-59, 60, 5)
    vols = volatility(windows)  # (T-59, 5)
    train_w, train_v = windows[train_starts], vols[train_starts]
    val_w, val_v = windows[val_starts], vols[val_starts]

    # 3) normalizace jen z učební části
    normalizer = Normalizer.fit(train_w, train_v)
    train_x = torch.from_numpy(normalizer.to_vectors(train_w, train_v))
    val_x = normalizer.to_vectors(val_w, val_v)

    # 4) učení
    torch.manual_seed(seed)
    torch.set_num_threads(THREADS)
    shuffle = torch.Generator().manual_seed(seed)  # pořadí oken v každém průchodu
    model = Autoencoder()
    optimizer = torch.optim.Adam(model.parameters(), lr=LEARNING_RATE)
    losses = []
    for epoch in range(epochs):
        model.train()
        order = torch.randperm(len(train_x), generator=shuffle)
        total = 0.0
        for start in range(0, len(order), BATCH_SIZE):
            batch = train_x[order[start : start + BATCH_SIZE]]
            # chyba = stejné skóre jako při hlídání (průměr 10 skupin)
            loss = score_from_groups(group_errors(batch, model(batch))).mean()
            optimizer.zero_grad()
            loss.backward()  # spočítá, kterým směrem posunout váhy
            optimizer.step()  # posune váhy
            total += loss.item() * len(batch)
        losses.append(total / len(train_x))
        progress("training", (epoch + 1) / epochs, f"Učení: průchod {epoch + 1} z {epochs}")

    # 5) hranice z odložené části
    progress("threshold", 1.0, "Určuji hranici")
    _, _, val_scores = evaluate_vectors(model, val_x)
    _, _, train_scores = evaluate_vectors(model, train_x.numpy())
    threshold = float(np.percentile(val_scores, THRESHOLD_PERCENTILE))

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
        "validation_windows": int(len(val_x)),
        "final_train_loss": losses[-1],
        "train_score_median": float(np.median(train_scores)),
        "validation_score_median": float(np.median(val_scores)),
        "validation_score_max": float(np.max(val_scores)),
        "threshold_percentile": THRESHOLD_PERCENTILE,
        "seconds": round(time.time() - started, 1),
    }
    return storage.TrainedModel(model, normalizer, threshold, meta)


def main() -> None:
    parser = argparse.ArgumentParser(description="Naučí autoencoder z CSV a uloží ho do data/model/")
    parser.add_argument("--csv", required=True)
    parser.add_argument("--epochs", type=int, default=EPOCHS)
    args = parser.parse_args()
    trained = train_from_csv(args.csv, epochs=args.epochs, progress=lambda p, f, m: print(m))
    folder = storage.save(trained)
    m = trained.meta
    print(f"Hotovo za {m['seconds']} s. Hranice {trained.threshold:.4f}, uloženo do {folder}")
    print(f"Úseky pro hranici: {m['validation_blocks']}, oken učení {m['train_windows']}, hranice {m['validation_windows']}")
    print(f"Medián skóre: učení {m['train_score_median']:.4f}, odložená část {m['validation_score_median']:.4f}, max {m['validation_score_max']:.4f}")


if __name__ == "__main__":
    main()
