"""Computing deviations, limits and the score for all detector variants (see config.py).

The same code is used by training (setting the limits), the test and the live service, so the test
measures exactly what runs live.

The score is always a "ratio to the limit": 1 = exactly at the limit, more than 1 = anomaly.
"""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np
import torch

from .config import REGIME_SPEED_RANGE, TEMPERATURE_VISIBLE_SECONDS
from .features import QUANTITIES, WINDOW, Normalizer, inverse_transform, make_windows, transform, volatility
from .model import N_Q, VALUES_SIZE, Autoencoder, contributions_from_groups, group_errors

SPEED = QUANTITIES.index("speed")
TEMPERATURE = QUANTITIES.index("temperature")


# --- masking ---

def _mask_positions(q: int) -> np.ndarray:
    """Which of the 300 values are hidden when quantity q is masked (the vector is ordered by quantity)."""
    mask = np.zeros(VALUES_SIZE, dtype=bool)
    start = q * WINDOW
    if q == TEMPERATURE:
        start += TEMPERATURE_VISIBLE_SECONDS  # the start of the temperature window stays visible
    mask[start : (q + 1) * WINDOW] = True
    return mask


MASKS = np.stack([_mask_positions(q) for q in range(N_Q)])  # (5, 300)


def masked_input(values: torch.Tensor, qs: torch.Tensor) -> tuple[torch.Tensor, torch.Tensor]:
    """Input with a hidden quantity: hidden values = 0 (= the mean after normalisation) + 5 numbers "what is hidden".

    values: (N, 300) normalised values, qs: (N,) index of the hidden quantity for each window.
    Returns (network input (N, 305), mask of hidden positions (N, 300)).
    """
    mask = torch.from_numpy(MASKS)[qs]  # (N, 300)
    flags = torch.nn.functional.one_hot(qs, N_Q).to(values.dtype)
    return torch.cat([values * (~mask), flags], dim=1), mask


def model_sizes(config: dict) -> tuple[int, int]:
    """Size of the network input and output for the given configuration."""
    vol = N_Q if config["volatility"] == "network" else 0
    flags = N_Q if config["masked"] else 0
    return VALUES_SIZE + vol + flags, VALUES_SIZE + vol


def training_loss(model: Autoencoder, config: dict, batch: torch.Tensor, generator: torch.Generator) -> torch.Tensor:
    """Training error (batch = normalised vectors, including the fluctuation if it goes to the network)."""
    if config["masked"]:
        # each window gets one randomly hidden quantity; the error is computed only at the hidden positions
        qs = torch.randint(0, N_Q, (len(batch),), generator=generator)
        x, mask = masked_input(batch, qs)
        sq = (model(x) - batch) ** 2
        return ((sq * mask).sum(dim=1) / mask.sum(dim=1)).mean()
    return group_errors(batch, model(batch)).mean(dim=1).mean()


# --- deviations of windows ---

@dataclass
class Prepared:
    windows: np.ndarray  # (N, 60, 5) transformed values (after the logarithm)
    vols: np.ndarray  # (N, 5) fluctuation (log)
    net_input: np.ndarray  # (N, 300 or 305) normalised vectors for the network
    regime: np.ndarray  # (N,) 0 = steady operation, 1 = speed change


def window_regime(windows: np.ndarray) -> np.ndarray:
    """Regime of each window from the measured speed: 0 = steady operation, 1 = speed change."""
    speed = windows[:, :, SPEED]  # speed is not put through the logarithm, it is in rpm
    return ((speed.max(axis=1) - speed.min(axis=1)) > REGIME_SPEED_RANGE).astype(np.int64)


def prepare(values: dict[str, np.ndarray], normalizer: Normalizer, config: dict) -> Prepared:
    """Long series of five quantities -> all windows, fluctuation, network input and regime."""
    windows = make_windows(transform(values))
    vols = volatility(windows)
    vectors = normalizer.to_vectors(windows, vols)  # (N, 305)
    net_input = vectors if config["volatility"] == "network" else vectors[:, :VALUES_SIZE]
    return Prepared(windows, vols, np.ascontiguousarray(net_input), window_regime(windows))


@torch.no_grad()
def network_errors(model: Autoencoder, config: dict, net_input: np.ndarray, batch: int = 4096):
    """Deviations of the network.

    Returns (E (N, 5) value error of each quantity, Evol (N, 5) or None, estimated values (N, 300) normalised).
    With masking: each quantity is hidden separately and E is the error of filling it in.
    """
    model.eval()
    E_parts, Evol_parts, recon_parts = [], [], []
    for start in range(0, len(net_input), batch):
        x = torch.from_numpy(net_input[start : start + batch])
        if config["masked"]:
            values = x[:, :VALUES_SIZE]
            E = torch.zeros(len(x), N_Q)
            recon = values.clone()  # parts that are not hidden (start of temperature) stay as measured
            for q in range(N_Q):
                qs = torch.full((len(x),), q, dtype=torch.long)
                inp, mask = masked_input(values, qs)
                out = model(inp)
                sq = (out - values) ** 2
                E[:, q] = (sq * mask).sum(dim=1) / mask.sum(dim=1)
                recon[mask] = out[mask]
            E_parts.append(E.numpy())
            recon_parts.append(recon.numpy())
        else:
            out = model(x)
            groups = group_errors(x, out).numpy()
            E_parts.append(groups[:, :N_Q])
            if groups.shape[1] > N_Q:
                Evol_parts.append(groups[:, N_Q:])
            recon_parts.append(out[:, :VALUES_SIZE].numpy())
    E = np.concatenate(E_parts) if E_parts else np.zeros((0, N_Q))
    Evol = np.concatenate(Evol_parts) if Evol_parts else None
    recon = np.concatenate(recon_parts) if recon_parts else np.zeros((0, VALUES_SIZE))
    return E, Evol, recon


def volatility_ratio(vols: np.ndarray, band: dict) -> np.ndarray:
    """Ratio of the fluctuation to its healthy range (N, 5): 1 = at the edge of the range, more = outside.

    The fluctuation is a logarithm, so exp(lower bound - fluctuation) says how many times the fluctuation is
    smaller than the smallest healthy one (frozen sensor), and exp(fluctuation - upper bound) how many times larger.
    """
    lo, hi = np.asarray(band["lo"]), np.asarray(band["hi"])
    return np.maximum(np.exp(lo - vols), np.exp(vols - hi))


# --- limits (during training) ---

def fit_volatility_band(config: dict, vols: np.ndarray) -> dict:
    """Healthy range of the fluctuation of each quantity, widened by the safety margin (shared by both algorithms)."""
    low, high = config["volatility_band"]
    margin = np.log(config.get("volatility_margin", 1.0))  # the fluctuation is a logarithm
    return {
        "lo": (np.percentile(vols, low, axis=0) - margin).tolist(),
        "hi": (np.percentile(vols, high, axis=0) + margin).tolist(),
    }


def fit_thresholds(config: dict, prepared: Prepared, E: np.ndarray, Evol: np.ndarray | None) -> dict:
    """Sets the limits from the held-out (validation) part of healthy data."""
    p = config["value_percentile"]
    thresholds: dict = {}
    if config["volatility"] == "separate":
        thresholds["volatility_band"] = fit_volatility_band(config, prepared.vols)
    if config["thresholds"] == "global":
        score = E.mean(axis=1) if Evol is None else np.concatenate([E, Evol], axis=1).mean(axis=1)
        thresholds["global"] = float(np.percentile(score, p)) * config.get("threshold_margin", 1.0)
    else:
        per_regime = []
        for regime in (0, 1):
            rows = E[prepared.regime == regime]
            if len(rows) < 100:
                raise ValueError(f"Too few windows in the regime {'speed change' if regime else 'steady operation'} ({len(rows)}).")
            per_regime.append((np.percentile(rows, p, axis=0) * config.get("threshold_margin", 1.0)).tolist())
        thresholds["per_regime"] = per_regime  # [steady, change] × 5 quantities
    return thresholds


# --- score (in monitoring and in the test) ---

@dataclass
class Analysis:
    score: np.ndarray  # (N,) overall score as a ratio to the limit (limit = 1)
    ratios: np.ndarray  # (N, 5) ratio of each quantity to its limit
    contributions: np.ndarray  # (N, 5) share of each quantity in the deviation
    regime: np.ndarray  # (N,)
    value_ratios: np.ndarray  # (N, 5) ratio of the value deviation to the limit
    volatility_ratios: np.ndarray | None  # (N, 5) ratio of the fluctuation to its healthy range (when evaluated separately)
    value_direction: np.ndarray  # (N, 5) +1 = measured above the estimate, -1 = below the estimate
    volatility_low: np.ndarray  # (N, 5) True = fluctuation below the healthy range (e.g. a frozen sensor)
    expected: np.ndarray | None = None  # (N, 60, 5) estimated values in units


def analyze(model: Autoencoder, normalizer: Normalizer, config: dict, thresholds: dict,
            values: dict[str, np.ndarray], with_expected: bool = False) -> Analysis:
    prepared = prepare(values, normalizer, config)
    E, Evol, recon = network_errors(model, config, prepared.net_input)

    if config["thresholds"] == "global":
        thr = thresholds["global"]
        if Evol is None:
            groups = E
        else:
            groups = np.concatenate([E, Evol], axis=1)
        score = groups.mean(axis=1) / thr
        value_ratios = E / thr  # for the shares of quantities
    else:
        thr = np.asarray(thresholds["per_regime"])[prepared.regime]  # (N, 5) limits by the regime of the window
        value_ratios = E / thr
        score = value_ratios.max(axis=1)

    vol_ratios = None
    if config["volatility"] == "separate":
        vol_ratios = volatility_ratio(prepared.vols, thresholds["volatility_band"])
        ratios = np.maximum(value_ratios, vol_ratios)
        score = np.maximum(score, vol_ratios.max(axis=1))
        contributions = ratios / np.maximum(ratios.sum(axis=1, keepdims=True), 1e-12)
    elif config["thresholds"] == "global":
        ratios = value_ratios
        contributions = contributions_from_groups(np.concatenate([E, Evol], axis=1) if Evol is not None else E)
    else:
        ratios = value_ratios
        contributions = ratios / np.maximum(ratios.sum(axis=1, keepdims=True), 1e-12)

    # direction of the value deviation: mean of (measured - estimate) at the positions the network estimated
    n = len(recon)
    diff = (prepared.net_input[:, :VALUES_SIZE] - recon).reshape(n, N_Q, WINDOW)
    weights = MASKS.reshape(N_Q, N_Q, WINDOW)[np.arange(N_Q), np.arange(N_Q)]  # (5, 60) estimated positions
    value_direction = np.where((diff * weights).sum(axis=2) >= 0, 1, -1)
    if "volatility_band" in thresholds:
        volatility_low = prepared.vols < np.asarray(thresholds["volatility_band"]["lo"])
    else:
        volatility_low = np.zeros((n, N_Q), dtype=bool)

    expected = None
    if with_expected:
        expected = inverse_transform(normalizer.values_from_vectors(recon))
    return Analysis(score, ratios, contributions, prepared.regime, value_ratios, vol_ratios,
                    value_direction, volatility_low, expected)
