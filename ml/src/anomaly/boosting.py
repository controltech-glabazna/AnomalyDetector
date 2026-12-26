"""Gradient boosting: five models, each estimates one quantity from the other four.

Gradient boosting = many small decision trees. Each tree corrects a little of the error that
the trees before it left. The result for one second is the sum of all trees.

How it differs from the autoencoder:
- the autoencoder gets a whole 60 s window at once and one network estimates everything,
- here each quantity has its own model, which estimates every second separately from a few
  prepared numbers (the inputs in INPUTS below).

The rest is shared with the autoencoder (see scoring.py): transformation and normalisation of values,
error over 60 s, limits per quantity and regime, the fluctuation check and the alarm delay.

THE MAIN RULE: a model never gets the quantity it estimates, not even its past. It could just copy it
and would never notice a fault. compute_inputs() therefore removes that quantity first,
and an input that would need it ends with an error.
"""

from __future__ import annotations

import time
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Callable

import numpy as np
from sklearn.ensemble import HistGradientBoostingRegressor

from . import data
from .algorithms import BOOSTING, LOAD_SECONDS
from .config import BOOSTING_DEFAULT, REGIME_SPEED_RANGE
from .features import QUANTITIES, WINDOW, Normalizer, inverse_transform, make_windows, transform, transform_one, volatility
from .scoring import SPEED, TEMPERATURE, Analysis, fit_volatility_band, volatility_ratio

TRAIN_SEED = 42
N_Q = len(QUANTITIES)
SHORT_SECONDS = 10  # length of the short average and of the speed change
LOAD_WINDOWS = (60, 5 * 60, LOAD_SECONDS)  # averages of the load for temperature: 1, 5 and 15 minutes

# How many of the 60 seconds must have an estimate, so that the deviation is computed.
# The first 10 s of a freshly filled window have no complete 10 s average, so 50 are enough.
# Temperature is counted only from all 60 seconds, a partial average is not used.
MIN_ESTIMATED_SECONDS = {name: (WINDOW if name == "temperature" else WINDOW - SHORT_SECONDS) for name in QUANTITIES}


# --- inputs of the models ---

def _trailing_mean(x: np.ndarray, seconds: int, rows: int) -> np.ndarray:
    """Average of the last `seconds` values for each of the last `rows` seconds; NaN where the history is too short."""
    out = np.full(rows, np.nan)
    tail = x[max(0, len(x) - rows - seconds + 1):]
    if len(tail) >= seconds:
        means = np.lib.stride_tricks.sliding_window_view(tail, seconds).mean(axis=-1)
        out[rows - len(means):] = means
    return out


def _change(x: np.ndarray, seconds: int, rows: int) -> np.ndarray:
    """Difference between the value now and `seconds` ago, for the last `rows` seconds."""
    out = np.full(rows, np.nan)
    tail = x[max(0, len(x) - rows - seconds):]
    if len(tail) > seconds:
        diffs = tail[seconds:] - tail[:-seconds]
        out[rows - len(diffs):] = diffs
    return out


# name of the input -> (the quantity it is computed from, the computation)
_INPUTS: dict[str, tuple[str, Callable[[np.ndarray, int], np.ndarray]]] = {}
for _name in QUANTITIES:
    _INPUTS[f"{_name} now"] = (_name, lambda x, rows, n=_name: transform_one(n, x[len(x) - rows:]))
    _INPUTS[f"{_name} mean 10 s"] = (_name, lambda x, rows, n=_name: _trailing_mean(transform_one(n, x), SHORT_SECONDS, rows))
_INPUTS["speed change 10 s"] = ("speed", lambda x, rows: _change(x, SHORT_SECONDS, rows))
for _s in LOAD_WINDOWS:
    _INPUTS[f"speed mean {_s // 60} min"] = ("speed", lambda x, rows, s=_s: _trailing_mean(x, s, rows))
    # the motor is heated roughly by the square of the current
    _INPUTS[f"current squared mean {_s // 60} min"] = ("current", lambda x, rows, s=_s: _trailing_mean(x * x, s, rows))


def input_names(target: str, config: dict) -> list[str]:
    """Inputs of the model that estimates `target`."""
    others = [q for q in QUANTITIES if q != target]
    if not config["temperature_input"] and target != "temperature":
        others = [q for q in others if q != "temperature"]
    if target == "speed":
        # with vibration among its inputs a worn bearing would look like a wrong speed
        others = [q for q in others if q != "rms"]
    names = [f"{q} {kind}" for q in others for kind in ("now", "mean 10 s")]
    if target != "speed":  # it would reveal the speed to its own model
        names.append("speed change 10 s")
    if target == "temperature":
        for s in LOAD_WINDOWS:
            names += [f"speed mean {s // 60} min", f"current squared mean {s // 60} min"]
    return names


def compute_inputs(target: str, values: dict[str, np.ndarray], names: list[str], rows: int | None = None) -> np.ndarray:
    """Inputs of the model of `target` for the last `rows` seconds: array (rows, number of inputs).

    The estimated quantity is removed before anything is computed.
    Where the history is too short, the input is NaN and the second gets no estimate.
    """
    visible = {name: np.asarray(values[name], dtype=np.float64) for name in QUANTITIES if name != target}
    rows = rows if rows is not None else len(next(iter(visible.values())))
    columns = []
    for name in names:
        source, compute = _INPUTS[name]
        if source not in visible:
            raise ValueError(f"The model of {target} must not get the input '{name}': it is computed from {source}")
        columns.append(compute(visible[source], rows))
    return np.stack(columns, axis=1)


# --- trained detector ---

@dataclass
class BoostingModel:
    models: dict[str, HistGradientBoostingRegressor]
    inputs: dict[str, list[str]]  # names of the inputs of each model, saved with it
    normalizer: Normalizer
    config: dict
    thresholds: dict
    meta: dict
    threshold: float = 1.0  # the score is a ratio to the limit
    algorithm: str = BOOSTING


def estimate(model, target: str, values: dict[str, np.ndarray], names: list[str], rows: int | None = None) -> np.ndarray:
    """Normalised estimate of `target` for the last `rows` seconds, NaN where the history is too short."""
    x = compute_inputs(target, values, names, rows)
    ready = ~np.isnan(x).any(axis=1)
    out = np.full(len(x), np.nan)
    if ready.any():
        out[ready] = model.predict(x[ready])
    return out


def normalized(values: dict[str, np.ndarray], normalizer: Normalizer, name: str) -> np.ndarray:
    i = QUANTITIES.index(name)
    return (transform_one(name, values[name]) - normalizer.value_mean[i]) / normalizer.value_std[i]


def window_errors(differences: np.ndarray, minimum: int) -> np.ndarray:
    """Mean squared difference over each 60 s window; NaN when fewer than `minimum` seconds have an estimate."""
    windows = np.lib.stride_tricks.sliding_window_view(differences, WINDOW)  # (N, 60)
    ready = ~np.isnan(windows)
    count = ready.sum(axis=1)
    total = np.where(ready, windows**2, 0.0).sum(axis=1)
    return np.where(count >= minimum, total / np.maximum(count, 1), np.nan)


def speed_regime(speed: np.ndarray, rows: int, seconds: int) -> np.ndarray:
    """Regime of the 60 s windows in the last `rows` seconds: 0 = steady operation, 1 = speed change.

    The speed is watched over the last `seconds`. It is more than 60, because the 10 s averages of the oldest
    estimate in the window look further back. With 60 s, the end of a run-up was measured by the strict limit
    of steady operation. With a shorter history (just after monitoring starts) the available part is used.
    """
    before = min(len(speed) - rows, seconds - WINDOW)  # seconds available before the first window
    tail = np.asarray(speed, dtype=np.float64)[len(speed) - rows - before:]
    padded = np.concatenate([np.full(seconds - WINDOW - before, np.nan), tail])  # NaN = not available
    windows = np.lib.stride_tricks.sliding_window_view(padded, seconds)
    return ((np.nanmax(windows, axis=1) - np.nanmin(windows, axis=1)) > REGIME_SPEED_RANGE).astype(np.int64)


def analyze(trained: BoostingModel, values: dict[str, np.ndarray], last_only: bool = False) -> Analysis:
    """The same result as scoring.analyze. last_only = just the newest window, with estimated values (live service).

    Until there is enough history, the value deviation of temperature is NaN in value_ratios
    and counts as zero in the score. The fluctuation check of temperature works from the start.
    """
    n_rows = WINDOW if last_only else len(values["speed"])
    recent = {name: np.asarray(values[name], dtype=np.float64)[-n_rows:] for name in QUANTITIES}
    windows = make_windows(transform(recent))
    vols = volatility(windows)
    # a model from block 6 has no regime_seconds, its limits were set with 60 s
    regime = speed_regime(values["speed"], n_rows, trained.config.get("regime_seconds", WINDOW))
    n = len(windows)

    E = np.empty((n, N_Q))
    direction = np.empty((n, N_Q), dtype=np.int64)
    estimates = np.empty((n_rows, N_Q))
    for q, name in enumerate(QUANTITIES):
        estimates[:, q] = estimate(trained.models[name], name, values, trained.inputs[name], n_rows)
        diff = normalized(recent, trained.normalizer, name) - estimates[:, q]
        E[:, q] = window_errors(diff, MIN_ESTIMATED_SECONDS[name])
        sums = np.lib.stride_tricks.sliding_window_view(np.nan_to_num(diff), WINDOW).sum(axis=1)
        direction[:, q] = np.where(sums >= 0, 1, -1)

    value_ratios = E / np.asarray(trained.thresholds["per_regime"])[regime]
    band = trained.thresholds["volatility_band"]
    vol_ratios = volatility_ratio(vols, band)
    ratios = np.maximum(np.nan_to_num(value_ratios), vol_ratios)
    contributions = ratios / np.maximum(ratios.sum(axis=1, keepdims=True), 1e-12)

    expected = None
    if last_only:
        # a quantity without a valid deviation shows no estimate at all
        estimates[:, np.isnan(E[-1])] = np.nan
        expected = inverse_transform(estimates * trained.normalizer.value_std + trained.normalizer.value_mean)[None]
    return Analysis(ratios.max(axis=1), ratios, contributions, regime, value_ratios, vol_ratios,
                    direction, vols < np.asarray(band["lo"]), expected)


def quantity_order(ratios: np.ndarray) -> list[str]:
    """Quantities for the description of a deviation, the main one first. It changes neither the score nor the shares.

    Sorted by the ratio to the limit, with one exception: speed over the limit goes behind the other quantities
    over the limit. The speed model works out the speed from pressure and current, so a fault that changes
    them makes the speed look wrong too. Speed is the main quantity only when it is over the limit alone.
    """
    by_ratio = [QUANTITIES[i] for i in np.argsort(-ratios, kind="stable")]
    over = [name for name in by_ratio if ratios[QUANTITIES.index(name)] > 1]
    if "speed" not in over:
        return by_ratio
    first = [name for name in over if name != "speed"] + ["speed"]
    return first + [name for name in by_ratio if name not in first]


# --- training ---

def _fit_model(target: str, pieces: list[dict], normalizer: Normalizer, config: dict, names: list[str]):
    """Trains one model. Inputs are computed for each continuous piece separately, so none crosses its edge."""
    xs, ys = [], []
    for piece in pieces:
        x = compute_inputs(target, piece, names)
        ready = ~np.isnan(x).any(axis=1)  # rows without the full history are not used
        xs.append(x[ready])
        ys.append(normalized(piece, normalizer, target)[ready])
    model = HistGradientBoostingRegressor(
        max_iter=config["trees"], learning_rate=config["learning_rate"], max_leaf_nodes=config["leaves"],
        min_samples_leaf=config["min_samples_leaf"],
        early_stopping=False,  # it would hold out random rows, and neighbouring seconds are almost the same
        random_state=TRAIN_SEED,
    )
    return model.fit(np.concatenate(xs), np.concatenate(ys)), int(sum(len(x) for x in xs))


def _held_out(model, target: str, pieces: list[dict], normalizer: Normalizer, names: list[str], regime_seconds: int):
    """Deviations of complete windows (all 60 s estimated) in the held-out pieces, and their regime."""
    errors, regimes = [], []
    for piece in pieces:
        diff = normalized(piece, normalizer, target) - estimate(model, target, piece, names)
        e = window_errors(diff, WINDOW)
        ready = ~np.isnan(e)
        errors.append(e[ready])
        regimes.append(speed_regime(piece["speed"], len(piece["speed"]), regime_seconds)[ready])
    return np.concatenate(errors), np.concatenate(regimes)


def temperature_folds(n_blocks: int) -> list[tuple[list[int], list[int]]]:
    """Four ways of holding out every 4th block: list of (training blocks, held-out blocks)."""
    blocks = range(n_blocks)
    return [([b for b in blocks if b % 4 != k], [b for b in blocks if b % 4 == k]) for k in range(4)]


def train_from_csv(csv_path, config: dict = BOOSTING_DEFAULT, progress=lambda phase, fraction, message: None) -> BoostingModel:
    started = time.time()
    progress("data", 0.0, "Loading data")
    values = data.only_quantities(data.load_csv(csv_path))
    # the same split and normalisation as the autoencoder
    split = data.choose_split(values["speed"], values["temperature"], with_starts=config["training_start_hours"] > 0)
    train_starts = data.window_starts(split.train_blocks)
    windows = make_windows(transform(values))
    normalizer = Normalizer.fit(windows[train_starts], volatility(windows)[train_starts])
    train_pieces = data.block_pieces(values, split.train_blocks)
    val_pieces = data.block_pieces(values, split.validation_blocks)

    inputs = {name: input_names(name, config) for name in QUANTITIES}
    folds = temperature_folds(len(values["speed"]) // data.BLOCK_SECONDS)
    steps, done = N_Q + len(folds), 0

    def step(message):
        nonlocal done
        progress("training", done / steps, message)
        done += 1

    models, rows, errors = {}, {}, {}
    for name in QUANTITIES:
        step(f"Training: model of {name}")
        models[name], rows[name] = _fit_model(name, train_pieces, normalizer, config, inputs[name])
        if name != "temperature":
            errors[name] = _held_out(models[name], name, val_pieces, normalizer, inputs[name], config["regime_seconds"])

    # Limit of temperature: after 15 min of history are taken off, one held-out quarter has no cold start.
    # Each quarter is therefore held out in turn and measured by a model that has not seen it.
    # Monitoring uses the model trained on the same blocks as the other quantities.
    parts = []
    for i, (train_blocks, held_blocks) in enumerate(folds):
        step(f"Limit of temperature: split {i + 1} of {len(folds)}")
        if train_blocks == split.train_blocks:
            model = models["temperature"]
        else:
            model, _ = _fit_model("temperature", data.block_pieces(values, train_blocks), normalizer, config, inputs["temperature"])
        parts.append(_held_out(model, "temperature", data.block_pieces(values, held_blocks), normalizer, inputs["temperature"], config["regime_seconds"]))
    errors["temperature"] = tuple(np.concatenate(p) for p in zip(*parts))

    progress("threshold", 1.0, "Setting the limits")
    per_regime = []
    for regime in (0, 1):
        limits = []
        for name in QUANTITIES:
            e, r = errors[name]
            chosen = e[r == regime]
            if len(chosen) < 100:
                raise ValueError(f"Too few windows of {name} in the regime {'speed change' if regime else 'steady operation'} ({len(chosen)}).")
            limits.append(float(np.percentile(chosen, config["value_percentile"])) * config["threshold_margin"])
        per_regime.append(limits)
    val_vols = np.concatenate([volatility(make_windows(transform(p))) for p in val_pieces])
    thresholds = {"volatility_band": fit_volatility_band(config, val_vols), "per_regime": per_regime}

    meta = {
        "created": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "csv": str(csv_path),
        "train_seed": TRAIN_SEED,
        "quantities": list(QUANTITIES),
        "train_blocks": split.train_blocks,
        "validation_blocks": split.validation_blocks,
        "train_coverage": split.train_coverage,
        "validation_coverage": split.validation_coverage,
        "train_windows": rows["speed"],
        "validation_windows": int(len(errors["speed"][0])),
        "train_rows": rows,
        "limit_windows": {name: int(len(errors[name][0])) for name in QUANTITIES},
        "held_out_rmse": {name: float(np.sqrt(errors[name][0].mean())) for name in QUANTITIES},  # normalised units
        "seconds": round(time.time() - started, 1),
    }
    return BoostingModel(models, inputs, normalizer, dict(config), thresholds, meta)
