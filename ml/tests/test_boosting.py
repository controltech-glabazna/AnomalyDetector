"""Gradient boosting: no model sees its own quantity, temperature waits for its history, both algorithms are independent."""

import hashlib
import subprocess
import time

import numpy as np
import pytest
from fastapi.testclient import TestClient

from anomaly import boosting, data, storage
from anomaly.algorithms import AUTOENCODER, BOOSTING, MAX_HISTORY
from anomaly.config import BOOSTING_DEFAULT, DEFAULT_CONFIG
from anomaly.evaluate import analyze_with
from anomaly.features import QUANTITIES, Normalizer
from anomaly.model import Autoencoder
from anomaly.scoring import model_sizes
from anomaly.service import create_app

GENERATOR = storage.PROJECT_ROOT / "simulator" / "src" / "generate.js"
CONFIG = {**BOOSTING_DEFAULT, "trees": 20, "training_start_hours": 0}  # small models without the series of starts are enough for these tests
T = QUANTITIES.index("temperature")


@pytest.fixture(scope="module")
def csv(tmp_path_factory):
    out = tmp_path_factory.mktemp("data") / "train.csv"
    subprocess.run(["node", str(GENERATOR), "--hours", "8", "--seed", "101", "--out", str(out)], check=True, capture_output=True)
    return out


@pytest.fixture(scope="module")
def values(csv):
    return data.only_quantities(data.load_csv(csv))


@pytest.fixture(scope="module")
def trained(csv):
    return boosting.train_from_csv(csv, CONFIG)


def last(values, seconds, end=20_000):
    return {name: x[end - seconds : end] for name, x in values.items()}


@pytest.mark.parametrize("target", QUANTITIES)
@pytest.mark.parametrize("temperature_input", [False, True])
def test_no_model_gets_its_own_quantity(values, trained, target, temperature_input):
    part = last(values, 2000)
    random = {**part, target: np.random.default_rng(1).normal(500, 300, 2000)}  # now and the whole past replaced
    names = boosting.input_names(target, {**CONFIG, "temperature_input": temperature_input})
    np.testing.assert_array_equal(boosting.compute_inputs(target, part, names), boosting.compute_inputs(target, random, names))
    a, b = (boosting.estimate(trained.models[target], target, v, trained.inputs[target]) for v in (part, random))
    np.testing.assert_array_equal(a, b)
    assert not np.isnan(a[-1])


def test_input_from_own_quantity_is_an_error(values):
    for target, name in (("speed", "speed change 10 s"), ("current", "current squared mean 5 min"), ("temperature", "temperature mean 10 s")):
        with pytest.raises(ValueError):
            boosting.compute_inputs(target, last(values, 1000), [name])


def test_speed_model_does_not_get_vibration():
    assert not any(name.startswith("rms") for name in boosting.input_names("speed", BOOSTING_DEFAULT))


@pytest.mark.parametrize("ratios, expected", [
    # speed, pressure, current, temperature, rms
    ([5, 1.2, 0.5, 0.1, 3], ["rms", "pressure", "speed", "current", "temperature"]),  # speed behind all others over the limit
    ([5, 0.9, 0.5, 0.1, 0.8], ["speed", "pressure", "rms", "current", "temperature"]),  # over the limit alone
    ([5, 1.0, 0.5, 0.1, 0.8], ["speed", "pressure", "rms", "current", "temperature"]),  # exactly at the limit is not over it
    ([0.9, 0.2, 0.5, 0.1, 0.8], ["speed", "rms", "current", "pressure", "temperature"]),  # nothing over the limit
    ([2, 1.5, 0.5, 0.1, 3], ["rms", "pressure", "speed", "current", "temperature"]),
])
def test_speed_is_the_main_quantity_only_when_over_the_limit_alone(ratios, expected):
    assert boosting.quantity_order(np.array(ratios, dtype=float)) == expected


def test_order_changes_neither_the_score_nor_the_shares(values, trained, tmp_path):
    """The service sends the order next to the unchanged score and shares. The autoencoder keeps the plain order by ratio."""
    storage.save(small_autoencoder(), tmp_path)
    storage.save(trained, tmp_path)
    client = TestClient(create_app(tmp_path))
    speed = values["speed"]
    end = next(e for e in range(1000, len(speed)) if speed[e - 100 : e].min() > 1400 and np.ptp(speed[e - 100 : e]) < 30)
    part = last(values, 100, end)  # steady operation
    part["pressure"] = part["pressure"] * 0.3  # as with a clogged intake: speed looks wrong too
    for algorithm in (BOOSTING, AUTOENCODER):
        reply = client.post("/score", json={"algorithm": algorithm, **{n: x.tolist() for n, x in part.items()}}).json()
        ratios = reply["ratios"]
        assert reply["score"] == max(ratios.values())
        for name in QUANTITIES:
            assert reply["contributions"][name] == pytest.approx(ratios[name] / sum(ratios.values()))
        if algorithm == BOOSTING:
            assert ratios["speed"] > 1 and ratios["pressure"] > 1
            assert reply["order"][0] != "speed"
        else:
            assert reply["order"] == sorted(QUANTITIES, key=lambda n: -ratios[n])


def test_regime_looks_70_seconds_back():
    speed = np.concatenate([np.full(200, 0.0), np.full(200, 300.0)])  # the change is between seconds 199 and 200
    whole = boosting.speed_regime(speed, len(speed), 70)  # item i belongs to the window ending at second i + 59
    assert len(whole) == len(speed) - 59
    changing = np.where(whole == 1)[0] + 59
    assert (changing.min(), changing.max()) == (200, 268)  # the last 70 s still contain second 199
    assert np.where(boosting.speed_regime(speed, len(speed), 60) == 1)[0].max() + 59 == 258
    for end in (60, 65, 210, 262, 269, 400):  # the live service sees only the newest window
        assert boosting.speed_regime(speed[:end], 60, 70).tolist() == [whole[end - 60]]


def test_temperature_counts_only_from_a_complete_minute_of_estimates(values, trained):
    before = analyze_with(trained, last(values, MAX_HISTORY - 1), last_only=True)
    assert np.isnan(before.value_ratios[0, T])
    assert np.isnan(before.expected[0, :, T]).all()  # no estimate is shown either
    assert before.ratios[0, T] == before.volatility_ratios[0, T]  # the fluctuation check works from the start
    assert np.isfinite(np.delete(before.value_ratios[0], T)).all()
    after = analyze_with(trained, last(values, MAX_HISTORY), last_only=True)
    assert np.isfinite(after.value_ratios[0, T])
    assert np.isfinite(after.expected[0, :, T]).all()


def test_wrong_temperature_raises_the_score_only_with_full_history(values, trained):
    def hot(seconds):
        part = last(values, seconds)
        return analyze_with(trained, {**part, "temperature": part["temperature"] + 60}, last_only=True)

    assert hot(MAX_HISTORY).ratios[0].argmax() == T and hot(MAX_HISTORY).score[0] > 1
    assert hot(MAX_HISTORY).value_direction[0, T] == 1  # measured above the estimate
    assert hot(600).ratios[0, T] < 1


def test_live_window_gives_the_same_score_as_the_whole_series(values, trained):
    """The test runs on whole files, the live service on the last 15 min 59 s. Both must agree."""
    whole = analyze_with(trained, last(values, 6000, end=12_000))
    for end in (959, 1500, 3333, 6000):
        live = analyze_with(trained, {n: x[6000:12_000][max(0, end - MAX_HISTORY) : end] for n, x in values.items()}, last_only=True)
        np.testing.assert_allclose(live.score[0], whole.score[end - 60], rtol=1e-6)


def test_training_uses_only_rows_with_full_history(trained):
    pieces = 1 + sum(b - a > 1 for a, b in zip(trained.meta["train_blocks"], trained.meta["train_blocks"][1:]))
    rows = len(trained.meta["train_blocks"]) * data.BLOCK_SECONDS
    assert trained.meta["train_rows"]["temperature"] == rows - pieces * 899
    assert trained.meta["train_rows"]["speed"] == rows - pieces * 9  # complete 10 s averages


def test_temperature_limit_uses_four_separate_splits(trained):
    folds = boosting.temperature_folds(16)
    assert sorted(b for _, held in folds for b in held) == list(range(16))  # each block is held out exactly once
    assert all(set(train).isdisjoint(held) for train, held in folds)
    # 16 separate blocks, in each of them the windows with all 60 s estimated
    assert trained.meta["limit_windows"]["temperature"] == 16 * (data.BLOCK_SECONDS - MAX_HISTORY + 1)


def test_saved_model_gives_the_same_result(values, trained, tmp_path):
    storage.save(trained, tmp_path)
    loaded = storage.load(tmp_path, algorithm=BOOSTING)
    a, b = (analyze_with(m, last(values, 1200)).score for m in (trained, loaded))
    np.testing.assert_array_equal(a, b)


def test_model_saved_with_other_inputs_is_not_used(trained, tmp_path):
    info = storage.save(trained, tmp_path) / "model.json"
    info.write_text(info.read_text(encoding="utf-8").replace('"speed now"', '"pressure now"', 1), encoding="utf-8")
    assert storage.load(tmp_path, algorithm=BOOSTING) is None


# --- two algorithms next to each other ---

def small_autoencoder():
    normalizer = Normalizer(np.zeros(5), np.ones(5), np.zeros(5), np.ones(5))
    thresholds = {"per_regime": [[1e9] * 5, [1e9] * 5], "volatility_band": {"lo": [-100.0] * 5, "hi": [100.0] * 5}}
    return storage.TrainedModel(Autoencoder(*model_sizes(DEFAULT_CONFIG)), normalizer, dict(DEFAULT_CONFIG), thresholds, {"created": "test"})


def hashes(folder):
    return {p.name: hashlib.sha256(p.read_bytes()).hexdigest() for p in folder.iterdir()}


def test_old_autoencoder_model_is_moved_to_its_folder(tmp_path):
    storage.save(small_autoencoder(), folder=tmp_path / "model")
    before = hashes(tmp_path / "model")
    assert storage.load(tmp_path) is not None
    assert hashes(tmp_path / "model" / AUTOENCODER) == before
    assert not (tmp_path / "model" / "model.pt").exists()


@pytest.mark.parametrize("learned, other", [(AUTOENCODER, BOOSTING), (BOOSTING, AUTOENCODER)])
def test_learning_one_algorithm_does_not_change_the_other(csv, trained, tmp_path, monkeypatch, learned, other):
    from anomaly import train

    # short training, only the saving is checked here
    monkeypatch.setattr(train, "train_from_csv", lambda path, progress: small_autoencoder())
    monkeypatch.setattr(boosting, "train_from_csv", lambda path, progress: trained)
    storage.save(small_autoencoder(), tmp_path)
    storage.save(trained, tmp_path)
    (tmp_path / "train.csv").write_bytes(csv.read_bytes())
    folder = tmp_path / "model" / other
    before = hashes(folder)
    stamp = (tmp_path / "model" / learned / "model.json").stat().st_mtime_ns
    client = TestClient(create_app(tmp_path))
    assert client.post("/train", json={"algorithm": learned, "csv": "train.csv"}).status_code == 200
    for _ in range(100):
        if client.get("/status").json()["training"] is None:
            break
        time.sleep(0.05)
    assert client.get("/status").json()["algorithms"][learned]["state"] == "ready"
    assert (tmp_path / "model" / learned / "model.json").stat().st_mtime_ns != stamp
    assert hashes(folder) == before


def test_service_sends_no_temperature_estimate_until_ready_and_resets_the_alarm_after_a_switch(values, trained, tmp_path):
    storage.save(small_autoencoder(), tmp_path)
    storage.save(trained, tmp_path)
    client = TestClient(create_app(tmp_path))

    def score(algorithm, seconds, offset=0.0):
        part = {n: x.tolist() for n, x in last(values, seconds).items()}
        part["rms"] = [v + offset for v in part["rms"]]
        response = client.post("/score", json={"algorithm": algorithm, **part})
        assert response.status_code == 200
        return response.json()

    early = score(BOOSTING, MAX_HISTORY - 1)
    assert early["expected"]["temperature"] is None and early["details"]["temperature"]["valueRatio"] is None
    assert early["expected"]["pressure"] is not None
    assert score(BOOSTING, MAX_HISTORY)["expected"]["temperature"] is not None

    alarms = [score(BOOSTING, 100, offset=5)["alarm"] for _ in range(3)]
    assert alarms == [False, False, True]
    assert score(AUTOENCODER, 60)["alarm"] is False  # would linger for 10 s without the reset
    assert score(BOOSTING, 100, offset=5)["alarm"] is False
