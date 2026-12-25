"""Test of the trained model on seeds other than the training one (101).

    uv run python -m anomaly.evaluate              # final test: seeds 606, 707, 808
    uv run python -m anomaly.evaluate --set dev    # development data for tuning: 501, 502, 505
    uv run python -m anomaly.evaluate --set first  # sets from the first version: 202, 303, 404
    uv run python -m anomaly.evaluate --model model_first   # another saved model (a folder in data/)

Each set has three parts of 8 hours:
- healthy operation -> false alarms per hour (the main number),
- random faults with a severity of 50 to 100 %,
- the same fault mode, but always at full severity, 100 %.

The detector gets only the five quantities. The columns fault_type and fault_level are used
only for evaluation (when a fault was really running).

Evaluation rules:
- a fault is caught DURING THE FAULT when an alarm starts between its start and end;
  for a spike (it lasts only 2 to 3 s and stays in the window) up to 60 s after its end,
- faults reported only after repair (within 60 s after the end) are listed separately;
  this is usually caused by values jumping back at the repair, not by the fault itself,
- when an alarm is already running from the previous fault, the fault is "covered",
- a fault "while running" = the machine ran for most of the fault (speed above 30 rpm), otherwise "while stopped",
- an alarm that starts within 15 min after the end of a fault (+60 s) only lingers after the repair; it is not false,
- other alarms are false.
The limits are not tuned here in any way, the ones saved with the model are used.
"""

from __future__ import annotations

import argparse
import json
import subprocess
import sys
from dataclasses import dataclass, field
from pathlib import Path

import numpy as np

from . import data, storage
from .detector import AlarmState, ZScoreDetector
from .features import QUANTITIES, WINDOW
from .scoring import analyze

GENERATOR = storage.PROJECT_ROOT / "simulator" / "src" / "generate.js"
HOURS = 8
SETS = {
    "final": {"folder": "evaluation_final", "seeds": (606, 707, 808)},
    "dev": {"folder": "dev", "seeds": (501, 502, 505)},
    "first": {"folder": "evaluation", "seeds": (202, 303, 404)},
}
PARTS = [
    {"key": "healthy", "title": "healthy operation", "args": []},
    {"key": "faults", "title": "faults, severity 50–100 %", "args": ["--faults"]},
    {"key": "faults_full", "title": "faults at full severity", "args": ["--faults", "--fault-severity", "100"]},
]
DETECTION_MARGIN = 60  # s after the end of the fault
LINGER_SECONDS = 15 * 60  # lingering after repair
RUNNING_SPEED = 30  # rpm
SPIKE = 1
FAULT_NAMES = {1: "sensor spike", 2: "bearing wear", 3: "clogged intake", 4: "frozen sensor"}


def generate(folder: Path, key: str, seed: int, args: list[str]) -> Path:
    """Generates a CSV with the simulator (the same model as live mode). An existing file is reused."""
    out = folder / f"{key}_seed{seed}.csv"
    if not out.exists():
        folder.mkdir(parents=True, exist_ok=True)
        cmd = ["node", str(GENERATOR), "--hours", str(HOURS), "--seed", str(seed), "--out", str(out), *args]
        subprocess.run(cmd, check=True, capture_output=True)
    return out


def run_detectors(columns: dict[str, np.ndarray], trained: storage.TrainedModel) -> dict[str, np.ndarray]:
    """For each second: is the alarm of the detector / z-score on? (the first alarm is possible at second 60)."""
    values = data.only_quantities(columns)  # only the 5 quantities go to the detectors
    n = len(values["speed"])
    result = analyze(trained.model, trained.normalizer, trained.config, trained.thresholds, values)

    net = np.zeros(n, dtype=bool)
    alarm = AlarmState()
    for i, score in enumerate(result.score):
        net[i + WINDOW - 1] = alarm.update(bool(score > 1.0))

    z = np.zeros(n, dtype=bool)
    zdet = ZScoreDetector()
    zdet.prime({name: values[name][: WINDOW - 1].tolist() for name in QUANTITIES})  # same as live
    for i in range(WINDOW - 1, n):
        z[i] = zdet.update({name: float(values[name][i]) for name in QUANTITIES})["alarm"]

    scores = np.full(n, np.nan)
    scores[WINDOW - 1 :] = result.score
    return {"net": net, "zscore": z, "scores": scores}


def intervals(mask: np.ndarray) -> list[tuple[int, int]]:
    """Continuous runs of True -> list of (start, end), both included."""
    padded = np.concatenate([[False], mask, [False]]).astype(np.int8)
    edges = np.diff(padded)
    starts = np.where(edges == 1)[0]
    ends = np.where(edges == -1)[0] - 1
    return list(zip(starts.tolist(), ends.tolist()))


@dataclass
class Fault:
    type: int
    start: int
    end: int
    running: bool


def fault_events(columns: dict[str, np.ndarray]) -> list[Fault]:
    types = columns["fault_type"].astype(int)
    events = []
    for start, end in intervals(types != 0):
        running = float(np.mean(columns["speed"][start : end + 1] > RUNNING_SPEED)) >= 0.5
        events.append(Fault(int(types[start]), start, end, running))
    return events


@dataclass
class FaultResult:
    total: int = 0
    during: int = 0  # caught during the fault
    after_repair: int = 0  # reported only after repair
    covered: int = 0  # the alarm was already running from the previous fault
    delays: list[int] = field(default_factory=list)  # delays of the faults caught during the fault


def evaluate_faults(alarm: np.ndarray, faults: list[Fault]) -> dict:
    alarm_starts = [s for s, _ in intervals(alarm)]
    table: dict[tuple[int, bool], FaultResult] = {}
    for f in faults:
        r = table.setdefault((f.type, f.running), FaultResult())
        r.total += 1
        during_end = f.end + DETECTION_MARGIN if f.type == SPIKE else f.end
        during = [s for s in alarm_starts if f.start <= s <= during_end]
        after = [s for s in alarm_starts if during_end < s <= f.end + DETECTION_MARGIN]
        if during:
            r.during += 1
            r.delays.append(during[0] - f.start)
        elif after:
            r.after_repair += 1
        elif alarm[f.start]:
            r.covered += 1

    in_fault = lingering = false = 0
    for s in alarm_starts:
        if any(f.start <= s <= f.end + DETECTION_MARGIN for f in faults):
            in_fault += 1
        elif any(f.end + DETECTION_MARGIN < s <= f.end + DETECTION_MARGIN + LINGER_SECONDS for f in faults):
            lingering += 1
        else:
            false += 1
    return {"table": table, "in_fault": in_fault, "lingering": lingering, "false": false}


def fmt_delays(delays: list[int]) -> str:
    return "–" if not delays else f"{int(np.median(delays))} s / {max(delays)} s"


def print_fault_table(name: str, result: dict) -> None:
    print(f"  {name}")
    print("    fault            | running: during | after repair | delay median / max | stopped: during | after repair | covered")
    for t, label in FAULT_NAMES.items():
        run = result["table"].get((t, True), FaultResult())
        stop = result["table"].get((t, False), FaultResult())
        print(f"    {label:<16} | {run.during:>2} of {run.total:<9} | {run.after_repair:<12} | {fmt_delays(run.delays):<18} | "
              f"{stop.during:>2} of {stop.total:<9} | {stop.after_repair:<12} | {run.covered + stop.covered}")
    print(f"    alarms: {result['in_fault']} during faults, {result['lingering']} lingering after repair, {result['false']} false")


def summarize(result: dict) -> dict:
    """Summary for the table: for each type (running + stopped together) caught during the fault / total."""
    out = {}
    for t, label in FAULT_NAMES.items():
        rs = [result["table"].get((t, running), FaultResult()) for running in (True, False)]
        delays = rs[0].delays + rs[1].delays
        out[label] = {"during": rs[0].during + rs[1].during, "total": rs[0].total + rs[1].total,
                      "after_repair": rs[0].after_repair + rs[1].after_repair,
                      "median_delay": int(np.median(delays)) if delays else None}
    out["lingering"] = result["lingering"]
    out["false"] = result["false"]
    return out


def evaluate_set(trained: storage.TrainedModel, set_name: str, verbose: bool = True) -> dict:
    spec = SETS[set_name]
    folder = storage.DATA_DIR / spec["folder"]
    summary = {}
    for part, seed in zip(PARTS, spec["seeds"]):
        columns = data.load_csv(generate(folder, part["key"], seed, part["args"]))
        result = run_detectors(columns, trained)
        if verbose:
            print(f"== {part['title']} (seed {seed}, {HOURS} h) ==")
        if part["key"] == "healthy":
            hours = (len(columns["speed"]) - WINDOW + 1) / 3600
            for key, label in (("net", "Detector"), ("zscore", "Z-score")):
                alarms = intervals(result[key])
                seconds = sum(e - s + 1 for s, e in alarms)
                summary[f"healthy_{key}"] = {"false_alarms": len(alarms), "per_hour": len(alarms) / hours, "alarm_seconds": seconds}
                if verbose:
                    print(f"  {label:<8} false alarms: {len(alarms)} ({len(alarms) / hours:.2f} per hour), {seconds} s of alarm in total")
            if verbose:
                s = result["scores"]
                print(f"  detector score (limit 1): median {np.nanmedian(s):.3f}, 99.9th percentile {np.nanpercentile(s, 99.9):.3f}, max {np.nanmax(s):.3f}")
        else:
            faults = fault_events(columns)
            for key, label in (("net", "Detector"), ("zscore", "Z-score")):
                r = evaluate_faults(result[key], faults)
                summary[f"{part['key']}_{key}"] = summarize(r)
                if verbose:
                    print_fault_table(label, r)
        if verbose:
            print()
    return summary


def main() -> None:
    sys.stdout.reconfigure(encoding="utf-8")
    parser = argparse.ArgumentParser(description="Test of the trained detector")
    parser.add_argument("--set", choices=list(SETS), default="final")
    parser.add_argument("--model", default=storage.MODEL_DIR_NAME, help="model folder inside data/")
    args = parser.parse_args()
    trained = storage.load(folder=storage.DATA_DIR / args.model)
    if trained is None:
        print("The model is not trained. Run the training first (the Learn button or python -m anomaly.train).")
        sys.exit(1)
    print(f"Model: {trained.config['name']}, trained {trained.meta.get('created')} (training data seed 101)\n")
    summary = evaluate_set(trained, args.set)
    out = storage.DATA_DIR / SETS[args.set]["folder"] / f"results_{args.model}.json"
    out.write_text(json.dumps({"config": trained.config, "summary": summary}, indent=2, ensure_ascii=False), encoding="utf-8")
    print(f"Results saved to {out}")


if __name__ == "__main__":
    main()
