"""Test of the trained model on seeds other than the training one (101).

    uv run python -m anomaly.evaluate               # final test of both algorithms: seeds 1212, 1313, 1414, starts 3101 to 3110
    uv run python -m anomaly.evaluate --set dev     # development data for tuning: 501, 502, 505, starts 2101 to 2104
    uv run python -m anomaly.evaluate --set dev2    # more development data: 506, 507, 508
    uv run python -m anomaly.evaluate --set block6  # final test of block 6: 909, 1010, 1111
    uv run python -m anomaly.evaluate --set block3  # final test of the autoencoder in block 3: 606, 707, 808
    uv run python -m anomaly.evaluate --set first   # sets from the first version: 202, 303, 404
    uv run python -m anomaly.evaluate --algorithm autoencoder              # only one algorithm
    uv run python -m anomaly.evaluate --algorithm autoencoder --model model_block6/autoencoder   # another saved model (a folder in data/)

Each part of a set has 8 hours:
- healthy operation -> false alarms,
- random faults with a severity of 50 to 100 %,
- the same fault mode, but always at full severity, 100 %.
The set may also contain single cold and warm starts of a healthy machine, where every alarm is false.

THE HEALTHY TWIN: for each part with faults the same operation is generated once more without faults (the same
seed). Speed, load and noise are the same, so an alarm raised on the twin too was not caused by a fault.

The detector gets only the five quantities. The columns fault_type and fault_level are used
only for evaluation (when a fault was really running).

Evaluation rules:
- an alarm that also happens on the healthy twin is false, no matter when it comes: it neither catches a fault
  nor lingers after a repair. "Also happens" = the twin has an alarm at that moment or within the next 5 s,
- a fault is caught DURING THE FAULT when an alarm starts between its start and end;
  for a spike (it lasts only 2 to 3 s and stays in the window) up to 60 s after its end,
- faults reported only after repair (within 60 s after the end) are listed separately;
  this is usually caused by values jumping back at the repair, not by the fault itself,
- when an alarm is already running from the previous fault, the fault is "covered",
- a fault "while running" = the machine ran for most of the fault (speed above 30 rpm), otherwise "while stopped",
- an alarm that starts within 15 min after the end of a fault (+60 s) and is not on the twin only lingers after the repair,
- other alarms are false,
- false alarms per hour are counted on the healthy part and all the twins together.
The limits are not tuned here in any way, the ones saved with the model are used.
"""

from __future__ import annotations

import argparse
import json
import subprocess
import sys
import time
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from functools import cache
from pathlib import Path

import numpy as np

from . import boosting, data, storage
from .algorithms import ALGORITHMS, BOOSTING, LABELS, MAX_HISTORY
from .detector import AlarmState, ZScoreDetector
from .features import QUANTITIES, WINDOW
from .scoring import analyze

GENERATOR = storage.PROJECT_ROOT / "simulator" / "src" / "generate.js"
START_GENERATOR = GENERATOR.with_name("generateStarts.js")
GENERATOR_PROCESSES = 6  # how many generators may run at the same time
HOURS = 8
PARTS = {
    "healthy": {"title": "healthy operation", "args": []},
    "faults": {"title": "faults, severity 50–100 %", "args": ["--faults"]},
    "faults_full": {"title": "faults at full severity", "args": ["--faults", "--fault-severity", "100"]},
}
# parts: (kind of the part, seed); start_seeds: seeds of the single healthy starts
SETS = {
    "final": {"folder": "evaluation_block7", "parts": [("healthy", 1212), ("faults", 1313), ("faults_full", 1414)],
              "start_seeds": list(range(3101, 3111))},
    "block6": {"folder": "evaluation_block6", "parts": [("healthy", 909), ("faults", 1010), ("faults_full", 1111)]},
    "block3": {"folder": "evaluation_final", "parts": [("healthy", 606), ("faults", 707), ("faults_full", 808)]},
    "dev": {"folder": "dev", "parts": [("healthy", 501), ("faults", 502), ("faults_full", 505)],
            "start_seeds": [2101, 2102, 2103, 2104]},
    "dev2": {"folder": "dev", "parts": [("faults", 506), ("faults_full", 507), ("faults", 508)]},
    "first": {"folder": "evaluation", "parts": [("healthy", 202), ("faults", 303), ("faults_full", 404)]},
}
TWIN_MARGIN = 5  # s, how much earlier than on the healthy twin an alarm may come to be the same alarm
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


def generate_set(set_name: str) -> None:
    """Generates all files of the set that do not exist yet, several at once."""
    spec = SETS[set_name]
    folder = storage.DATA_DIR / spec["folder"]
    files = {(key, seed) for key, seed in spec["parts"]} | {("healthy", seed) for _, seed in spec["parts"]}  # with the twins
    with ThreadPoolExecutor(GENERATOR_PROCESSES) as pool:
        list(pool.map(lambda item: generate(folder, *item, PARTS[item[0]]["args"]), sorted(files)))
        if "start_seeds" in spec:
            cmd = ["node", str(START_GENERATOR), "--seeds", ",".join(map(str, spec["start_seeds"])), "--out", str(folder / "starts")]
            list(pool.map(lambda i: subprocess.run([*cmd, "--part", str(i), "--parts", str(GENERATOR_PROCESSES)], check=True, capture_output=True),
                          range(GENERATOR_PROCESSES)))


def analyze_with(trained: storage.AnyModel, values: dict[str, np.ndarray], last_only: bool = False):
    """Deviations and score by the algorithm of the given model. last_only = one newest window with estimates (live)."""
    if trained.algorithm == BOOSTING:
        return boosting.analyze(trained, values, last_only=last_only)
    if last_only:
        values = {name: values[name][-WINDOW:] for name in QUANTITIES}
    return analyze(trained.model, trained.normalizer, trained.config, trained.thresholds, values, with_expected=last_only)


def quantity_order(trained: storage.AnyModel, ratios: np.ndarray) -> list[str]:
    """Quantities for the description of one window, the main one first (ratios = 5 ratios to the limits)."""
    if trained.algorithm == BOOSTING:
        return boosting.quantity_order(ratios)
    return [QUANTITIES[i] for i in np.argsort(-ratios, kind="stable")]


def seconds_per_evaluation(trained: storage.AnyModel, values: dict[str, np.ndarray], repeats: int = 200) -> float:
    """Median time to evaluate one second the way the live service does it (with the longest history)."""
    recent = {name: values[name][:MAX_HISTORY] for name in QUANTITIES}
    times = []
    for _ in range(repeats):
        start = time.perf_counter()
        analyze_with(trained, recent, last_only=True)
        times.append(time.perf_counter() - start)
    return float(np.median(times))


def alarms_of(score: np.ndarray) -> np.ndarray:
    """Score of the windows -> for each second: is the alarm on? (the first alarm is possible at second 60)."""
    alarm = AlarmState()
    on = [alarm.update(bool(value > 1.0)) for value in score]
    return np.concatenate([np.zeros(WINDOW - 1, dtype=bool), np.array(on, dtype=bool)])


@cache
def zscore_alarms(path: Path) -> np.ndarray:
    """The same for z-score. It does not depend on the model, so each file is computed only once."""
    values = data.only_quantities(data.load_csv(path))
    n = len(values["speed"])
    on = np.zeros(n, dtype=bool)
    detector = ZScoreDetector()
    detector.prime({name: values[name][: WINDOW - 1].tolist() for name in QUANTITIES})  # same as live
    for i in range(WINDOW - 1, n):
        on[i] = detector.update({name: float(values[name][i]) for name in QUANTITIES})["alarm"]
    return on


def run_detectors(path: Path, trained: storage.AnyModel, with_zscore: bool = True) -> tuple[dict, dict[str, np.ndarray], np.ndarray]:
    """One file -> its columns, alarms of the detector ("net") and of z-score for each second, score."""
    columns = data.load_csv(path)
    score = analyze_with(trained, data.only_quantities(columns)).score  # only the 5 quantities go to the detectors
    alarms = {"net": alarms_of(score)}
    if with_zscore:
        alarms["zscore"] = zscore_alarms(path)
    return columns, alarms, score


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


def on_twin(start: int, twin_alarms: list[tuple[int, int]]) -> bool:
    """Does the alarm that starts at this second happen on the healthy twin too?"""
    return any(a - TWIN_MARGIN <= start <= b for a, b in twin_alarms)


def evaluate_faults(alarm: np.ndarray, faults: list[Fault], twin_alarm: np.ndarray) -> dict:
    """alarm, twin_alarm: is the alarm on in each second of the part with faults / of its healthy twin?"""
    twin_alarms = intervals(twin_alarm)
    all_starts = [s for s, _ in intervals(alarm)]
    alarm_starts = [s for s in all_starts if not on_twin(s, twin_alarms)]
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

    in_fault = lingering = 0
    false = len(all_starts) - len(alarm_starts)  # those on the healthy twin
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


def evaluate_starts(trained: storage.AnyModel, folder: Path) -> dict:
    """Single starts of a healthy machine (file name: kind_speed before_pause in min_speed_seed). Every alarm is false."""
    result = {"cold": {"alarms": 0, "total": 0}, "warm": {"alarms": 0, "total": 0}, "outside": 0, "highest_score": 0.0}
    by_speed = Counter()
    for path in sorted(folder.glob("*.csv")):
        kind, _, _, target, _ = path.stem.split("_")
        columns, alarms, score = run_detectors(path, trained, with_zscore=False)
        speed = columns["speed"]
        start = int(np.where((speed[:-1] == 0) & (speed[1:] > 0))[0][-1]) + 1  # the last start is the tested one
        starts = [s for s, _ in intervals(alarms["net"])]
        result[kind]["total"] += 1
        if any(s >= start for s in starts):
            result[kind]["alarms"] += 1
            by_speed[f"{kind} {target}"] += 1
        result["outside"] += sum(s < start for s in starts)  # before the start: running, stopping and the pause
        result["highest_score"] = max(result["highest_score"], float(score[start - WINDOW + 1 :].max()))
    result["by_speed"] = dict(sorted(by_speed.items()))
    return result


def evaluate_set(trained: storage.AnyModel, set_name: str, verbose: bool = True, with_zscore: bool = True, with_starts: bool = True) -> dict:
    """with_zscore=False skips z-score, which does not depend on the model and is slow (tuning)."""
    detectors = [("net", LABELS[trained.algorithm])] + ([("zscore", "Z-score")] if with_zscore else [])
    spec = SETS[set_name]
    folder = storage.DATA_DIR / spec["folder"]
    generate_set(set_name)
    summary: dict = {}
    healthy = {key: {"false_alarms": 0, "alarm_seconds": 0, "hours": 0.0} for key, _ in detectors}  # healthy part + twins

    def add_healthy(alarms: dict[str, np.ndarray]) -> None:
        for key, _ in detectors:
            found = intervals(alarms[key])
            healthy[key]["false_alarms"] += len(found)
            healthy[key]["alarm_seconds"] += sum(e - s + 1 for s, e in found)
            healthy[key]["hours"] += (len(alarms[key]) - WINDOW + 1) / 3600

    for part, seed in spec["parts"]:
        name = part if f"{part}_net" not in summary else f"{part}_{seed}"  # a second part of the same kind
        title = f"== {PARTS[part]['title']} (seed {seed}, {HOURS} h) =="
        twin_columns, twin, score = run_detectors(folder / f"healthy_seed{seed}.csv", trained, with_zscore)
        add_healthy(twin)
        if verbose:
            print(title)
        if part == "healthy":
            hours = (len(twin_columns["speed"]) - WINDOW + 1) / 3600
            for key, label in detectors:
                found = intervals(twin[key])
                seconds = sum(e - s + 1 for s, e in found)
                summary[f"healthy_{key}"] = {"false_alarms": len(found), "per_hour": len(found) / hours, "alarm_seconds": seconds}
                if verbose:
                    print(f"  {label:<17} false alarms: {len(found)} ({len(found) / hours:.2f} per hour), {seconds} s of alarm in total")
            if verbose:
                print(f"  score (limit 1): median {np.median(score):.3f}, 99.9th percentile {np.percentile(score, 99.9):.3f}, max {np.max(score):.3f}")
        else:
            columns, alarms, _ = run_detectors(folder / f"{part}_seed{seed}.csv", trained, with_zscore)
            faults = fault_events(columns)
            for key, label in detectors:
                r = evaluate_faults(alarms[key], faults, twin[key])
                summary[f"{name}_{key}"] = {**summarize(r), "twin_false_alarms": len(intervals(twin[key]))}
                if verbose:
                    print_fault_table(label, r)
                    print(f"    the same operation without faults: {len(intervals(twin[key]))} false alarms")
        if verbose:
            print()

    for key, label in detectors:
        h = healthy[key]
        summary[f"all_healthy_{key}"] = {**h, "per_hour": h["false_alarms"] / h["hours"]}
        if verbose:
            print(f"{label}: {h['false_alarms']} false alarms in all {h['hours']:.0f} h without faults ({h['false_alarms'] / h['hours']:.2f} per hour), "
                  f"{h['alarm_seconds']} s of alarm")
    if with_starts and "start_seeds" in spec:
        r = summary["starts"] = evaluate_starts(trained, folder / "starts")
        if verbose:
            print(f"Healthy starts with a false alarm: cold {r['cold']['alarms']} of {r['cold']['total']}, warm {r['warm']['alarms']} of {r['warm']['total']}, "
                  f"highest score {r['highest_score']:.2f}, by speed {r['by_speed']}; alarms before the start: {r['outside']}")
    if verbose:
        print()
    return summary


def main() -> None:
    sys.stdout.reconfigure(encoding="utf-8")
    parser = argparse.ArgumentParser(description="Test of the trained detector")
    parser.add_argument("--set", choices=list(SETS), default="final")
    parser.add_argument("--algorithm", choices=ALGORITHMS, help="only this algorithm (otherwise both)")
    parser.add_argument("--model", help="another model folder inside data/ (needs --algorithm)")
    args = parser.parse_args()
    if args.model and not args.algorithm:
        parser.error("--model needs --algorithm")
    for algorithm in [args.algorithm] if args.algorithm else ALGORITHMS:
        trained = storage.load(folder=storage.DATA_DIR / args.model if args.model else None, algorithm=algorithm)
        if trained is None:
            print(f"{LABELS[algorithm]} is not trained. Run the training first (the Learn button or python -m anomaly.train).")
            sys.exit(1)
        print(f"##### {LABELS[algorithm]}: {trained.config['name']}, trained {trained.meta.get('created')} (training data seed 101)\n")
        summary = evaluate_set(trained, args.set)
        folder = storage.DATA_DIR / SETS[args.set]["folder"]
        columns = data.load_csv(folder / f"healthy_seed{SETS[args.set]['parts'][0][1]}.csv")
        ms = seconds_per_evaluation(trained, data.only_quantities(columns)) * 1000
        print(f"Training took {trained.meta.get('seconds')} s, evaluating one second takes {ms:.1f} ms\n")
        out = folder / f"results_{args.model.replace("/", "_") if args.model else algorithm}.json"
        out.write_text(json.dumps({"config": trained.config, "summary": summary, "train_seconds": trained.meta.get("seconds"),
                                   "evaluation_ms": ms}, indent=2, ensure_ascii=False), encoding="utf-8")
        print(f"Results saved to {out}\n")


if __name__ == "__main__":
    main()
