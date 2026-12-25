"""Files saved by an earlier version carry other names of configurations and faults. They must still load."""

import json

from anomaly import config as cfg
from anomaly import tuning
from anomaly.evaluate import FAULT_NAMES


def test_configuration_is_recognised_by_parameters_not_by_name():
    for known in cfg.ALL_CONFIGS:
        saved = json.loads(json.dumps({**known, "name": "old name"}))  # the same round trip as in model.json
        assert cfg.with_current_name(saved)["name"] == known["name"]


def test_missing_parameter_counts_as_default_and_unknown_configuration_keeps_its_name():
    saved = {**cfg.STEP1, "name": "old name"}
    del saved["threshold_margin"]
    assert cfg.with_current_name(saved)["name"] == cfg.STEP1["name"]
    assert cfg.with_current_name({**cfg.STEP1, "name": "own", "threshold_margin": 7.0})["name"] == "own"


def test_tuning_table_with_old_names_loads(tmp_path, monkeypatch):
    item = {"during": 1, "total": 2, "after_repair": 0, "median_delay": 5}
    part = {"old 1": item, "old 2": item, "old 3": item, "old 4": item, "lingering": 3, "false": 0}
    row = {"name": "old name", "config": {**cfg.STEP2, "name": "old name"}, "train_seconds": 1,
           "summary": {"healthy_net": {"per_hour": 0.0}, "faults_net": part, "faults_full_net": part}}
    table = tmp_path / "tuning.json"
    table.write_text(json.dumps([row]), encoding="utf-8")
    monkeypatch.setattr(tuning, "TABLE", table)
    rows = tuning.load_rows()
    assert rows[0]["name"] == cfg.STEP2["name"]
    assert list(rows[0]["summary"]["faults_net"]) == [*FAULT_NAMES.values(), "lingering", "false"]
    tuning.print_table(rows)
