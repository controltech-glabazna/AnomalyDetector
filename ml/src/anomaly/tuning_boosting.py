"""Tuning of gradient boosting on development data (seeds 501, 502, 505).

    uv run python -m anomaly.tuning_boosting

Two decisions are made here:
1. do the models of speed, pressure, current and RMS get the temperature?
2. the safety margin of the limits: the smallest of MARGINS without a false alarm on healthy data (seed 501).

The models do not depend on the margin, so each variant is trained only once. The table is saved to
data/dev/tuning_boosting.json. The seeds of the final test are not used here.
"""

from __future__ import annotations

import json
import sys
from dataclasses import replace

import numpy as np

from . import storage
from .boosting import train_from_csv
from .config import BOOSTING_DEFAULT
from .evaluate import evaluate_set
from .tuning import print_table, training_csv

MARGINS = (1.0, 1.5, 2.0, 3.0, 4.0)
TABLE = storage.DATA_DIR / "dev" / "tuning_boosting.json"


def main() -> None:
    sys.stdout.reconfigure(encoding="utf-8")
    rows = []
    for with_temperature in (False, True):
        config = {**BOOSTING_DEFAULT, "temperature_input": with_temperature, "threshold_margin": 1.0}
        base = train_from_csv(training_csv(config["training_hours"], config["training_start_hours"]), config)
        label = "with temperature" if with_temperature else "without temperature"
        print(f"{label}: training {base.meta['seconds']} s, held-out error (normalised units) "
              + ", ".join(f"{name} {value:.4f}" for name, value in base.meta["held_out_rmse"].items()), flush=True)
        for margin in MARGINS:
            limits = (np.asarray(base.thresholds["per_regime"]) * margin).tolist()
            trained = replace(base, config={**config, "threshold_margin": margin}, thresholds={**base.thresholds, "per_regime": limits})
            rows.append({"name": f"{label}, margin {margin:g}×", "config": trained.config,
                         "summary": evaluate_set(trained, "dev", verbose=False, with_zscore=False, with_starts=False), "held_out_rmse": base.meta["held_out_rmse"]})
    TABLE.write_text(json.dumps(rows, indent=2, ensure_ascii=False), encoding="utf-8")
    print()
    print_table(rows)


if __name__ == "__main__":
    main()
