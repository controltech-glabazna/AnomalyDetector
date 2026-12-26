"""Tuning on development data (seeds 501, 502, 505), step by step.

    uv run python -m anomaly.tuning first step1 step2 step3

For each step it trains the detector on the training data (seed 101) and evaluates
the development data. It adds the result as a row to the table data/dev/tuning.json
and prints the table. The test seeds (606, 707, 808) are not used here.
"""

from __future__ import annotations

import json
import subprocess
import sys

from . import config as cfg
from . import storage
from .evaluate import FAULT_NAMES, GENERATOR, evaluate_set
from .train import train_from_csv

STEPS = {"first": cfg.FIRST_VERSION, "step1": cfg.STEP1, "step1b": cfg.STEP1B, "step2": cfg.STEP2, "step3": cfg.STEP3, "step4": cfg.STEP4, "step4m2": cfg.STEP4_M2, "step4m3": cfg.STEP4_M3, "nomask": cfg.STEP4_M3_NO_MASK, "block7": cfg.BLOCK7}
TABLE = storage.DATA_DIR / "dev" / "tuning.json"


def training_csv(hours: int, start_hours: int = 0):
    """Training data as made by the Learn button. An existing file is reused."""
    name = "train_seed101.csv" if hours == 8 else f"train_seed101_{hours}h{f'_starts{start_hours}h' if start_hours else ''}.csv"
    out = storage.DATA_DIR / "training" / name
    if not out.exists():
        out.parent.mkdir(parents=True, exist_ok=True)
        subprocess.run(["node", str(GENERATOR), "--hours", str(hours), "--starts", str(start_hours), "--seed", "101", "--out", str(out)], check=True, capture_output=True)
    return out


def row(name: str, config: dict, summary: dict, meta: dict) -> dict:
    return {"name": name, "config": config, "summary": summary, "train_seconds": meta["seconds"]}


def load_rows() -> list[dict]:
    """Loads the saved table. Rows saved earlier may use older names of steps and faults, so they are renamed here."""
    if not TABLE.exists():
        return []
    rows = json.loads(TABLE.read_text(encoding="utf-8"))
    names = list(FAULT_NAMES.values())
    for r in rows:
        r["config"] = cfg.with_current_name(r["config"])
        r["name"] = r["config"]["name"]
        for key, part in r["summary"].items():
            if key.startswith("faults"):
                # the first four items are the fault types, always in the order of FAULT_NAMES
                r["summary"][key] = {(names[i] if i < len(names) else k): v for i, (k, v) in enumerate(part.items())}
    return rows


def cell(item: dict) -> str:
    text = f"{item['during']} of {item['total']}"
    if item["median_delay"] is not None:
        text += f" ({item['median_delay']} s)"
    return text


def print_table(rows: list[dict]) -> None:
    head = ["step", "false/h 501", *[f"{n} 505" for n in FAULT_NAMES.values()], "faults 502 total", "lingering 505"]
    print(" | ".join(head))
    for r in rows:
        s = r["summary"]
        full, part = s["faults_full_net"], s["faults_net"]
        part_during = sum(part[n]["during"] for n in FAULT_NAMES.values())
        part_total = sum(part[n]["total"] for n in FAULT_NAMES.values())
        cells = [r["name"], f"{s['healthy_net']['per_hour']:.2f}", *[cell(full[n]) for n in FAULT_NAMES.values()],
                 f"{part_during} of {part_total}", str(full["lingering"])]
        print(" | ".join(cells))


def main() -> None:
    sys.stdout.reconfigure(encoding="utf-8")
    rows = load_rows()
    for key in sys.argv[1:]:
        config = STEPS[key]
        print(f"--- {config['name']} ---")
        trained = train_from_csv(training_csv(config["training_hours"], config["training_start_hours"]), config=config)
        summary = evaluate_set(trained, "dev", verbose=False, with_starts=False)
        rows = [r for r in rows if r["name"] != config["name"]] + [row(config["name"], config, summary, trained.meta)]
        TABLE.parent.mkdir(parents=True, exist_ok=True)
        TABLE.write_text(json.dumps(rows, indent=2, ensure_ascii=False), encoding="utf-8")
        print(f"training {trained.meta['seconds']} s, held-out score: median {trained.meta['validation_score_median']:.3f}, "
              f"share above the limit {trained.meta['validation_above_fraction'] * 100:.2f} %")
    print()
    print_table(rows)


if __name__ == "__main__":
    main()
