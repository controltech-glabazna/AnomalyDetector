"""Masking, operating regime and ratios to the limits."""

import numpy as np
import torch

from anomaly.config import DEFAULT_CONFIG, TEMPERATURE_VISIBLE_SECONDS
from anomaly.features import QUANTITIES, WINDOW, Normalizer
from anomaly.model import Autoencoder
from anomaly.scoring import MASKS, analyze, masked_input, model_sizes, prepare, volatility_ratio

T = QUANTITIES.index("temperature")


def test_masking_hides_one_whole_quantity_except_start_of_temperature():
    for q in range(5):
        hidden = np.where(MASKS[q])[0]
        if q == T:
            # temperature: the first 15 s stay visible
            assert hidden.min() == q * WINDOW + TEMPERATURE_VISIBLE_SECONDS
            assert len(hidden) == WINDOW - TEMPERATURE_VISIBLE_SECONDS
        else:
            assert hidden.min() == q * WINDOW and len(hidden) == WINDOW
        assert hidden.max() == (q + 1) * WINDOW - 1


def test_masked_input_zeros_hidden_values_and_says_what_is_hidden():
    values = torch.ones(2, 300)
    x, mask = masked_input(values, torch.tensor([1, 3]))
    assert x.shape == (2, 305)
    assert torch.all(x[0, 60:120] == 0) and torch.all(x[0, :60] == 1)
    assert x[0, 300:].tolist() == [0, 1, 0, 0, 0]  # hidden pressure
    assert x[1, 300:].tolist() == [0, 0, 0, 1, 0]  # hidden temperature
    assert torch.all(x[1, 180:195] == 1)  # start of temperature visible


def series(speed):
    n = len(speed)
    return {"speed": np.asarray(speed, float), "pressure": np.full(n, 4.0), "current": np.full(n, 14.0),
            "temperature": np.full(n, 60.0), "rms": np.full(n, 1.5)}


def test_regime_is_decided_only_from_measured_speed():
    norm = Normalizer(np.zeros(5), np.ones(5), np.zeros(5), np.ones(5))
    steady = prepare(series(1500 + np.random.default_rng(0).normal(0, 0.5, 60)), norm, DEFAULT_CONFIG)
    ramp = prepare(series(np.linspace(1000, 1200, 60)), norm, DEFAULT_CONFIG)
    assert steady.regime[0] == 0
    assert ramp.regime[0] == 1


def test_volatility_ratio_is_one_at_band_edge():
    band = {"lo": [-5.0] * 5, "hi": [-1.0] * 5}
    vols = np.array([[-5.0, -1.0, -3.0, -5.0 - np.log(4), -1.0 + np.log(2)]])
    r = volatility_ratio(vols, band)[0]
    assert np.allclose(r[:2], 1.0)
    assert r[2] < 1  # inside the range
    assert np.isclose(r[3], 4.0)  # 4× smaller fluctuation than the smallest healthy one (frozen sensor)
    assert np.isclose(r[4], 2.0)


def test_score_is_largest_ratio_and_contributions_use_same_ratios():
    config = DEFAULT_CONFIG
    model = Autoencoder(*model_sizes(config))
    norm = Normalizer(np.zeros(5), np.ones(5), np.zeros(5), np.ones(5))
    thresholds = {"per_regime": [[0.5, 1, 2, 4, 8], [1] * 5], "volatility_band": {"lo": [-100.0] * 5, "hi": [100.0] * 5}}
    result = analyze(model, norm, config, thresholds, series(np.full(60, 1500.0)), with_expected=True)
    assert np.isclose(result.score[0], result.ratios[0].max())
    assert np.isclose(result.contributions[0].sum(), 1.0)
    assert np.allclose(result.contributions[0], result.ratios[0] / result.ratios[0].sum())
    assert result.expected.shape == (1, 60, 5)
