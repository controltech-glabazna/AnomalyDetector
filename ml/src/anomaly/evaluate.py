"""Test naučeného modelu na jiných seedech než učení (101).

    uv run python -m anomaly.evaluate              # závěrečný test: seedy 606, 707, 808
    uv run python -m anomaly.evaluate --set dev    # vývojová data pro ladění: 501, 502, 505
    uv run python -m anomaly.evaluate --set first  # sady z první verze: 202, 303, 404
    uv run python -m anomaly.evaluate --model model_first   # jiný uložený model (složka v data/)

Každá sada má tři části po 8 hodinách:
- zdravý provoz -> plané poplachy za hodinu (hlavní číslo),
- náhodné poruchy se silou 50 až 100 %,
- stejný režim poruch, ale vždy na plnou sílu 100 %.

Síť dostává jen pět veličin. Sloupce fault_type a fault_level se použijí
výhradně k vyhodnocení (kdy porucha opravdu běžela).

Pravidla vyhodnocení:
- porucha je zachycená BĚHEM PORUCHY, když hlášení začne mezi jejím začátkem a koncem;
  u špičky (trvá jen 2 až 3 s a zůstává v okně) až 60 s po konci,
- zvlášť se vykazuje, kolik poruch se ohlásilo až po opravě (do 60 s po konci);
  to obvykle vyvolá skok hodnot zpět při opravě, ne porucha sama,
- když hlášení běží už od předchozí poruchy, je porucha „překrytá“,
- porucha „za běhu“ = stroj většinu doby poruchy běžel (otáčky nad 30 ot/min), jinak „na stojícím stroji“,
- hlášení, které začne do 15 min po konci poruchy (+60 s), jen doznívá po opravě; není plané,
- ostatní hlášení jsou planá.
Hranice se tu nijak neladí, použijí se ty uložené s modelem.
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
    {"key": "healthy", "title": "zdravý provoz", "args": []},
    {"key": "faults", "title": "poruchy, síla 50–100 %", "args": ["--faults"]},
    {"key": "faults_full", "title": "poruchy na plnou sílu", "args": ["--faults", "--fault-severity", "100"]},
]
DETECTION_MARGIN = 60  # s po konci poruchy
LINGER_SECONDS = 15 * 60  # doznívání po opravě
RUNNING_SPEED = 30  # ot/min
SPIKE = 1
FAULT_NAMES = {1: "špička", 2: "ložisko", 3: "ucpané sání", 4: "zamrzlý senzor"}


def generate(folder: Path, key: str, seed: int, args: list[str]) -> Path:
    """Vygeneruje CSV simulátorem (stejný model jako živý režim). Existující soubor použije znovu."""
    out = folder / f"{key}_seed{seed}.csv"
    if not out.exists():
        folder.mkdir(parents=True, exist_ok=True)
        cmd = ["node", str(GENERATOR), "--hours", str(HOURS), "--seed", str(seed), "--out", str(out), *args]
        subprocess.run(cmd, check=True, capture_output=True)
    return out


def run_detectors(columns: dict[str, np.ndarray], trained: storage.TrainedModel) -> dict[str, np.ndarray]:
    """Pro každou sekundu: platí hlášení sítě / z-score? (první hlášení možné v 60. sekundě)."""
    values = data.only_quantities(columns)  # do detektorů jen 5 veličin
    n = len(values["speed"])
    result = analyze(trained.model, trained.normalizer, trained.config, trained.thresholds, values)

    net = np.zeros(n, dtype=bool)
    alarm = AlarmState()
    for i, score in enumerate(result.score):
        net[i + WINDOW - 1] = alarm.update(bool(score > 1.0))

    z = np.zeros(n, dtype=bool)
    zdet = ZScoreDetector()
    zdet.prime({name: values[name][: WINDOW - 1].tolist() for name in QUANTITIES})  # jako naživo
    for i in range(WINDOW - 1, n):
        z[i] = zdet.update({name: float(values[name][i]) for name in QUANTITIES})["alarm"]

    scores = np.full(n, np.nan)
    scores[WINDOW - 1 :] = result.score
    return {"net": net, "zscore": z, "scores": scores}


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
    total: int = 0
    during: int = 0  # zachyceno během poruchy
    after_repair: int = 0  # ohlášeno až po opravě
    covered: int = 0  # hlášení běželo už od předchozí poruchy
    delays: list[int] = field(default_factory=list)  # zpoždění zachycených během poruchy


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
    print("    porucha          | za běhu během | po opravě | zpoždění medián / max | stojící během | po opravě | překryto")
    for t, label in FAULT_NAMES.items():
        run = result["table"].get((t, True), FaultResult())
        stop = result["table"].get((t, False), FaultResult())
        print(f"    {label:<16} | {run.during:>2} z {run.total:<8} | {run.after_repair:<9} | {fmt_delays(run.delays):<21} | "
              f"{stop.during:>2} z {stop.total:<8} | {stop.after_repair:<9} | {run.covered + stop.covered}")
    print(f"    hlášení: {result['in_fault']} během poruch, {result['lingering']} doznívání po opravě, {result['false']} planých")


def summarize(result: dict) -> dict:
    """Shrnutí pro tabulku: za každý typ (běh + stání dohromady) během poruchy / celkem."""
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
            for key, label in (("net", "Síť"), ("zscore", "Z-score")):
                alarms = intervals(result[key])
                seconds = sum(e - s + 1 for s, e in alarms)
                summary[f"healthy_{key}"] = {"false_alarms": len(alarms), "per_hour": len(alarms) / hours, "alarm_seconds": seconds}
                if verbose:
                    print(f"  {label:<8} plané poplachy: {len(alarms)} ({len(alarms) / hours:.2f} za hodinu), celkem {seconds} s hlášení")
            if verbose:
                s = result["scores"]
                print(f"  skóre sítě (hranice 1): medián {np.nanmedian(s):.3f}, 99,9. percentil {np.nanpercentile(s, 99.9):.3f}, max {np.nanmax(s):.3f}")
        else:
            faults = fault_events(columns)
            for key, label in (("net", "Síť"), ("zscore", "Z-score")):
                r = evaluate_faults(result[key], faults)
                summary[f"{part['key']}_{key}"] = summarize(r)
                if verbose:
                    print_fault_table(label, r)
        if verbose:
            print()
    return summary


def main() -> None:
    sys.stdout.reconfigure(encoding="utf-8")
    parser = argparse.ArgumentParser(description="Test naučeného detektoru")
    parser.add_argument("--set", choices=list(SETS), default="final")
    parser.add_argument("--model", default=storage.MODEL_DIR_NAME, help="složka s modelem uvnitř data/")
    args = parser.parse_args()
    trained = storage.load(folder=storage.DATA_DIR / args.model)
    if trained is None:
        print("Model není naučený. Nejdřív spusť učení (tlačítko Naučit nebo python -m anomaly.train).")
        sys.exit(1)
    print(f"Model: {trained.config['name']}, naučen {trained.meta.get('created')} (data pro učení seed 101)\n")
    summary = evaluate_set(trained, args.set)
    out = storage.DATA_DIR / SETS[args.set]["folder"] / f"results_{args.model}.json"
    out.write_text(json.dumps({"config": trained.config, "summary": summary}, indent=2, ensure_ascii=False), encoding="utf-8")
    print(f"Výsledky uloženy do {out}")


if __name__ == "__main__":
    main()
