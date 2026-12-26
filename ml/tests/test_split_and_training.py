"""Data split (continuous blocks, all regimes in both parts) and repeatability of training."""

import subprocess
from pathlib import Path

import numpy as np
import pytest
import torch

from anomaly import data, storage
from anomaly.config import STEP4_M3
from anomaly.data import BLOCK_SECONDS, choose_split, coverage_ok, window_starts
from anomaly.features import WINDOW
from anomaly.scoring import analyze
from anomaly.train import train_from_csv

GENERATOR = storage.PROJECT_ROOT / "simulator" / "src" / "generate.js"


@pytest.fixture(scope="module")
def training_csv(tmp_path_factory) -> Path:
    """8 h of healthy data with the training seed (101), generated the same way as by the Learn button."""
    out = tmp_path_factory.mktemp("data") / "train_seed101.csv"
    subprocess.run(["node", str(GENERATOR), "--hours", "8", "--seed", "101", "--out", str(out)], check=True, capture_output=True)
    return out


def test_split_has_all_operating_modes_in_both_parts(training_csv):
    cols = data.load_csv(training_csv)
    split = choose_split(cols["speed"], cols["temperature"])
    assert len(split.validation_blocks) == 4
    assert len(split.train_blocks) == 12
    assert set(split.train_blocks).isdisjoint(split.validation_blocks)
    assert coverage_ok(split.train_coverage)
    assert coverage_ok(split.validation_coverage)
    for cov in (split.train_coverage, split.validation_coverage):
        assert cov["steady run at 1800"] >= 600
        assert cov["run-ups"] >= 1
        assert cov["stopped"] >= 300


def test_windows_never_cross_between_parts():
    train_blocks, val_blocks = [0, 1, 4, 5, 6], [2, 3]
    train, val = window_starts(train_blocks), window_starts(val_blocks)
    val_seconds = set()
    for b in val_blocks:
        val_seconds.update(range(b * BLOCK_SECONDS, (b + 1) * BLOCK_SECONDS))
    for start in train:
        window = set(range(start, start + WINDOW))
        assert window.isdisjoint(val_seconds)
    # validation windows entirely inside blocks 2 and 3 (they form one continuous piece)
    assert val.min() == 2 * BLOCK_SECONDS
    assert val.max() == 4 * BLOCK_SECONDS - WINDOW


def test_split_fails_clearly_when_modes_are_missing():
    speed = np.full(16 * BLOCK_SECONDS, 1000.0)  # never stops, never 1800
    temperature = np.full_like(speed, 40.0)
    with pytest.raises(data.SplitError):
        choose_split(speed, temperature)


def test_training_is_repeatable_with_fixed_seed(training_csv):
    a = train_from_csv(training_csv, config=STEP4_M3, epochs=2)
    b = train_from_csv(training_csv, config=STEP4_M3, epochs=2)
    assert a.threshold == b.threshold
    for (name, wa), (_, wb) in zip(a.model.state_dict().items(), b.model.state_dict().items()):
        assert torch.equal(wa, wb), name


def test_autoencoder_gives_the_same_results_as_before_gradient_boosting_was_added(training_csv):
    """The numbers were computed by the code from before block 6 (commit 253b748) with the same data and seed.

    The configuration is the one used then, block 7 changed only the margin and the training data.
    """
    values = data.only_quantities(data.load_csv(training_csv))
    t = train_from_csv(training_csv, config=STEP4_M3, epochs=2)
    np.testing.assert_allclose(t.thresholds["per_regime"], [
        [0.138267, 0.0985152, 9.71082, 6.77186, 0.137315],
        [6.22707, 7.75508, 15.9203, 7.40442, 7.26548],
    ], rtol=1e-3)
    score = analyze(t.model, t.normalizer, t.config, t.thresholds, {name: x[:12000] for name, x in values.items()}).score
    np.testing.assert_allclose(score[[0, 500, 2000, 5000, 9000, 11940]],
                               [0.317552, 0.295665, 0.529909, 0.371544, 0.343448, 0.313537], rtol=1e-3)
