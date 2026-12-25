"""Test naučeného modelu na jiných seedech než učení (101).

    uv run python -m anomaly.evaluate

Vygeneruje simulátorem tři sady po 8 hodinách a vyhodnotí síť i z-score:
- seed 202: zdravý provoz -> plané poplachy za hodinu (hlavní číslo),
- seed 303: náhodné poruchy se sílou 50 až 100 %,
- seed 404: stejný režim poruch, ale vždy na plnou sílu 100 %.

Síť dostává jen pět veličin. Sloupce fault_type a fault_level se použijí
výhradně k vyhodnocení (kdy porucha opravdu běžela).

Pravidla vyhodnocení:
- porucha je zachycená, když hlášení ZAČNE mezi jejím začátkem a 60 s po jejím konci
  (okno má 60 s, porucha v něm ještě chvíli zůstává); zpoždění = začátek hlášení - začátek poruchy,
- zvlášť se vykazuje, kolik z nich se ohlásilo až po opravě (hlášení začalo po konci poruchy);
  to obvykle vyvolá skok hodnot zpět při opravě, ne porucha sama,
- když hlášení běží už od předchozí poruchy, je porucha „překrytá“ (nejde říct, jestli ji detektor poznal),
- porucha „za běhu“ = stroj většinu doby poruchy běžel (otáčky nad 30 ot/min), jinak „na stojícím stroji“,
- hlášení, které začne do 15 min po konci poruchy (+60 s), jen doznívá po opravě
  (např. stroj po poruše ložiska ještě chladne); není to planý poplach ani nový nález,
- ostatní hlášení jsou planá.
Hranice se tu nijak neladí, použije se ta uložená s modelem.
"""

from __future__ import annotations

import json
import subprocess
import sys
from dataclasses import dataclass, field
from pathlib import Path

import numpy as np

from . import data, storage
from .detector import AlarmState, ZScoreDetector
from .features import QUANTITIES, WINDOW, series_to_vectors
from .model import evaluate_vectors

GENERATOR = storage.PROJECT_ROOT / "simulator" / "src" / "generate.js"
EVAL_DIR = storage.DATA_DIR / "evaluation"
DATASETS = [
    {"key": "healthy", "title": "zdravý provoz", "seed": 202, "args": []},
    {"key": "faults", "title": "poruchy, síla 50–100 %", "seed": 303, "args": ["--faults"]},
    {"key": "faults_full", "title": "poruchy na plnou sílu", "seed": 404, "args": ["--faults", "--fault-severity", "100"]},
]
HOURS = 8
DETECTION_MARGIN = 60  # s po konci poruchy, kdy se hlášení ještě počítá jako nález
LINGER_SECONDS = 15 * 60  # doznívání po opravě
RUNNING_SPEED = 30  # ot/min
FAULT_NAMES = {1: "špička", 2: "ložisko", 3: "ucpané sání", 4: "zamrzlý senzor"}


def generate(dataset: dict) -> Path:
    """Vygeneruje CSV simulátorem (stejný model jako živý režim)."""
    out = EVAL_DIR / f"{dataset['key']}_seed{dataset['seed']}.csv"
    cmd = ["node", str(GENERATOR), "--hours", str(HOURS), "--seed", str(dataset["seed"]), "--out", str(out), *dataset["args"]]
    subprocess.run(cmd, check=True, capture_output=True)
    return out


def run_detectors(columns: dict[str, np.ndarray], trained: storage.TrainedModel) -> dict[str, np.ndarray]:
    """Pro každou sekundu: platí hlášení sítě / z-score? (první hlášení možné v 60. sekundě)."""
    values = data.only_quantities(columns)  # do detektorů jen 5 veličin
    n = len(values["speed"])
    vectors = series_to_vectors(values, trained.normalizer)
    _, _, scores = evaluate_vectors(trained.model, vectors)

    net = np.zeros(n, dtype=bool)
    alarm = AlarmState()
    for i, score in enumerate(scores):
        net[i + WINDOW - 1] = alarm.update(bool(score > trained.threshold))

    z = np.zeros(n, dtype=bool)
    zdet = ZScoreDetector()
    zdet.prime({name: values[name][: WINDOW - 1].tolist() for name in QUANTITIES})  # jako naživo
    for i in range(WINDOW - 1, n):
        z[i] = zdet.update({name: float(values[name][i]) for name in QUANTITIES})["alarm"]

    full_scores = np.full(n, np.nan)
    full_scores[WINDOW - 1 :] = scores
    return {"net": net, "zscore": z, "scores": full_scores}


def intervals(mask: np.ndarray) -> list[tuple[int, int]]:
    """Souvislé úseky True -> list (začátek, konec) včetně."""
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
    detected: int = 0
    total: int = 0
    covered: int = 0  # hlášení běželo už od předchozí poruchy
    after_repair: int = 0  # zachyceno, ale hlášení začalo až po konci poruchy
    delays: list[int] = field(default_factory=list)


def evaluate_faults(alarm: np.ndarray, faults: list[Fault]) -> dict:
    alarm_starts = [s for s, _ in intervals(alarm)]
    table: dict[tuple[int, bool], FaultResult] = {}
    for f in faults:
        r = table.setdefault((f.type, f.running), FaultResult())
        r.total += 1
        found = [s for s in alarm_starts if f.start <= s <= f.end + DETECTION_MARGIN]
        if found:
            r.detected += 1
            r.delays.append(found[0] - f.start)
            if found[0] > f.end:
                r.after_repair += 1
        elif alarm[f.start]:
            r.covered += 1

    # rozdělení všech začátků hlášení
    during = lingering = false = 0
    for s in alarm_starts:
        if any(f.start <= s <= f.end + DETECTION_MARGIN for f in faults):
            during += 1
        elif any(f.end + DETECTION_MARGIN < s <= f.end + DETECTION_MARGIN + LINGER_SECONDS for f in faults):
            lingering += 1
        else:
            false += 1

    # čas bez vlivu poruch (ani doznívání) pro planá hlášení za hodinu
    affected = np.zeros(len(alarm), dtype=bool)
    for f in faults:
        affected[f.start : f.end + DETECTION_MARGIN + LINGER_SECONDS + 1] = True
    affected[: WINDOW - 1] = True
    clean_hours = float(np.sum(~affected)) / 3600
    return {"table": table, "during": during, "lingering": lingering, "false": false, "clean_hours": clean_hours}


def fmt_delays(delays: list[int]) -> str:
    if not delays:
        return "–"
    return f"{int(np.median(delays))} s / {max(delays)} s"


def print_fault_table(name: str, result: dict) -> list[str]:
    lines = [f"  {name}", "    porucha          | za běhu  | z toho po opravě | zpoždění medián / max | stojící stroj | z toho po opravě | zpoždění medián / max | překryto"]
    for t, label in FAULT_NAMES.items():
        run = result["table"].get((t, True), FaultResult())
        stop = result["table"].get((t, False), FaultResult())
        lines.append(
            f"    {label:<16} | {run.detected:>2} z {run.total:<3} | {run.after_repair:<16} | {fmt_delays(run.delays):<21} | "
            f"{stop.detected:>2} z {stop.total:<9} | {stop.after_repair:<16} | {fmt_delays(stop.delays):<21} | {run.covered + stop.covered}"
        )
    rate = result["false"] / result["clean_hours"] if result["clean_hours"] > 0 else float("nan")
    lines.append(
        f"    hlášení: {result['during']} během poruch, {result['lingering']} doznívání po opravě, "
        f"{result['false']} planých ({rate:.2f} za hodinu z {result['clean_hours']:.1f} h bez vlivu poruch)"
    )
    return lines


def main() -> None:
    sys.stdout.reconfigure(encoding="utf-8")
    trained = storage.load()
    if trained is None:
        print("Model není naučený. Nejdřív spusť učení (tlačítko Naučit nebo python -m anomaly.train).")
        sys.exit(1)
    EVAL_DIR.mkdir(parents=True, exist_ok=True)
    print(f"Model: naučen {trained.meta.get('created')}, hranice {trained.threshold:.4f} (seed učení dat 101)\n")

    summary = {}
    for dataset in DATASETS:
        path = generate(dataset)
        columns = data.load_csv(path)
        result = run_detectors(columns, trained)
        print(f"== {dataset['title']} (seed {dataset['seed']}, {HOURS} h) ==")
        if dataset["key"] == "healthy":
            hours = (len(columns["speed"]) - WINDOW + 1) / 3600
            for key, label in (("net", "Síť"), ("zscore", "Z-score")):
                alarms = intervals(result[key])
                seconds = sum(e - s + 1 for s, e in alarms)
                print(f"  {label:<8} plané poplachy: {len(alarms)} ({len(alarms) / hours:.2f} za hodinu), celkem {seconds} s hlášení")
                summary[f"healthy_{key}"] = {"false_alarms": len(alarms), "per_hour": len(alarms) / hours, "alarm_seconds": seconds}
            print(f"  skóre sítě: medián {np.nanmedian(result['scores']):.4f}, 99,9. percentil {np.nanpercentile(result['scores'], 99.9):.4f}, max {np.nanmax(result['scores']):.4f}")
        else:
            faults = fault_events(columns)
            for key, label in (("net", "Síť"), ("zscore", "Z-score")):
                r = evaluate_faults(result[key], faults)
                print("\n".join(print_fault_table(label, r)))
                summary[f"{dataset['key']}_{key}"] = {
                    "faults": {f"{FAULT_NAMES[t]} {'běh' if run else 'stání'}": {"detected": v.detected, "after_repair": v.after_repair, "total": v.total, "covered": v.covered, "delays": v.delays}
                               for (t, run), v in sorted(r["table"].items())},
                    "during": r["during"], "lingering": r["lingering"], "false": r["false"], "clean_hours": r["clean_hours"],
                }
        print()

    (EVAL_DIR / "results.json").write_text(json.dumps(summary, indent=2, ensure_ascii=False), encoding="utf-8")
    print(f"Výsledky uloženy do {EVAL_DIR / 'results.json'}")


if __name__ == "__main__":
    main()
