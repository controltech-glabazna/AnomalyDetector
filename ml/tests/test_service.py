"""Service API: /score accepts only the five quantities, nothing from the Simulation folder."""

import numpy as np
import pytest
from fastapi.testclient import TestClient

from anomaly import storage
from anomaly.config import DEFAULT_CONFIG
from anomaly.features import QUANTITIES, Normalizer
from anomaly.model import Autoencoder
from anomaly.scoring import model_sizes
from anomaly.service import HOST, create_app


@pytest.fixture
def client(tmp_path):
    # a small "trained" model with random weights is enough to check the API
    normalizer = Normalizer(np.zeros(5), np.ones(5), np.zeros(5), np.ones(5))
    thresholds = {"per_regime": [[1.0] * 5, [1.0] * 5], "volatility_band": {"lo": [-100.0] * 5, "hi": [100.0] * 5}}
    model = Autoencoder(*model_sizes(DEFAULT_CONFIG))
    storage.save(storage.TrainedModel(model, normalizer, dict(DEFAULT_CONFIG), thresholds, {"created": "test"}), tmp_path)
    return TestClient(create_app(tmp_path))


def window(algorithm="autoencoder", seconds=60):
    return {"algorithm": algorithm, **{name: [1.0] * seconds for name in QUANTITIES}}


def test_service_listens_only_on_localhost():
    assert HOST == "127.0.0.1"


def test_model_is_loaded_after_restart(client):
    assert client.get("/status").json()["algorithms"]["autoencoder"]["state"] == "ready"


def test_score_accepts_exactly_five_quantities(client):
    response = client.post("/score", json=window())
    assert response.status_code == 200
    body = response.json()
    assert set(body["contributions"]) == set(QUANTITIES)
    assert set(body["expected"]) == set(QUANTITIES)
    assert set(body["ratios"]) == set(QUANTITIES)
    assert body["score"] == pytest.approx(max(body["ratios"].values()))  # score = the largest ratio
    # details for describing the deviation: value ratio, fluctuation ratio and direction of each quantity
    assert set(body["details"]) == set(QUANTITIES)
    for d in body["details"].values():
        assert d["direction"] in ("above", "below")
        assert d["volatility"] in ("low", "high")
        assert d["valueRatio"] >= 0 and d["volatilityRatio"] >= 0
    assert abs(sum(body["contributions"].values()) - 1) < 1e-6
    assert body["threshold"] == 1.0


@pytest.mark.parametrize("extra", ["faultActive", "faultLevel", "faultType", "faultSeverity", "faultMode", "programActive", "t"])
def test_score_rejects_simulation_tags(client, extra):
    payload = window()
    payload[extra] = [1.0] * 60
    response = client.post("/score", json=payload)
    assert response.status_code == 422, f"{extra} must not pass"


def test_score_rejects_wrong_history_length_and_unknown_algorithm(client):
    assert client.post("/score", json=window(seconds=59)).status_code == 422
    assert client.post("/score", json=window(seconds=960)).status_code == 422  # more than 15 min 59 s
    payload = window()
    payload["speed"] = [1.0] * 61  # each quantity has a different length
    assert client.post("/score", json=payload).status_code == 422
    assert client.post("/score", json=window("other")).status_code == 422


def test_score_without_model_is_refused(tmp_path):
    client = TestClient(create_app(tmp_path / "empty"))
    assert {a["state"] for a in client.get("/status").json()["algorithms"].values()} == {"untrained"}
    assert client.post("/score", json=window()).status_code == 409


def test_train_refuses_paths_outside_data(client):
    assert client.post("/train", json={"algorithm": "autoencoder", "csv": "../../etc/passwd"}).status_code == 400
