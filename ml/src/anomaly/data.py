"""Loading the CSV from the simulator and splitting the data into a training and a limit-setting part.

The data is not split randomly by windows: neighbouring windows overlap by 59 seconds,
so almost the same data would end up in both parts and the result would look
better than it is. Instead, the data is divided into continuous blocks of 30 min and about
a quarter of them goes to setting the limits. The blocks are chosen so that both parts
contain all operating regimes.
"""

from __future__ import annotations

from dataclasses import dataclass
from itertools import combinations
from pathlib import Path

import numpy as np

from .features import QUANTITIES, WINDOW

BLOCK_SECONDS = 30 * 60
VALIDATION_BLOCKS = 4


def load_csv(path: str | Path) -> dict[str, np.ndarray]:
    """Loads a CSV from the simulator. Returns a dict column -> numpy array.

    The columns fault_type and fault_level (only in test data) are loaded too,
    but the detector never gets them: only the quantities in QUANTITIES go to it.
    """
    path = Path(path)
    with path.open(encoding="utf-8") as f:
        header = f.readline().strip().split(",")
    data = np.loadtxt(path, delimiter=",", skiprows=1, ndmin=2)
    return {name: data[:, i] for i, name in enumerate(header)}


def only_quantities(columns: dict[str, np.ndarray]) -> dict[str, np.ndarray]:
    """Selects only the five quantities for the detector. Lets nothing else through (time, faults)."""
    return {name: columns[name] for name in QUANTITIES}


# --- check that a part of the data contains all operating regimes ---

SPEED_BANDS = [(1, 600), (600, 1200), (1200, 1650), (1750, 10_000)]  # rpm
MIN_BAND_SECONDS = 5 * 60
MIN_STOP_SECONDS = 5 * 60
MIN_HOT_HIGH_SECONDS = 10 * 60  # settled long run: above 1750 rpm and above 80 °C
# starts required in both parts when the data contains the series of starts (block 7)
START_KINDS = ("cold starts", "hot starts", "starts to 300", "starts to 1800")
COLD_START, HOT_START = 30.0, 60.0  # °C at the moment of the start: below / above
START_SETTLE_SECONDS = 30  # after this time the speed has settled at its target


def coverage(speed: np.ndarray, temperature: np.ndarray, blocks: list[int]) -> dict[str, int]:
    """How many seconds / events of each regime are in the given blocks."""
    result = {"stopped": 0, "run-ups": 0, "steady run at 1800": 0, **{kind: 0 for kind in START_KINDS}}
    for band in SPEED_BANDS:
        result[f"speed {band[0]}–{band[1]}"] = 0
    for b in blocks:
        s = speed[b * BLOCK_SECONDS : (b + 1) * BLOCK_SECONDS]
        t = temperature[b * BLOCK_SECONDS : (b + 1) * BLOCK_SECONDS]
        result["stopped"] += int(np.sum(s < 1))
        result["run-ups"] += int(np.sum((s[:-1] < 1) & (s[1:] >= 1)))
        result["steady run at 1800"] += int(np.sum((s >= 1750) & (t >= 80)))
        for i in np.where((s[:-1] < 1) & (s[1:] >= 1))[0]:
            reached = s[min(i + START_SETTLE_SECONDS, len(s) - 1)]
            result["cold starts"] += int(t[i] < COLD_START)
            result["hot starts"] += int(t[i] > HOT_START)
            result["starts to 300"] += int(abs(reached - 300) < 5)
            result["starts to 1800"] += int(abs(reached - 1800) < 5)
        for low, high in SPEED_BANDS:
            result[f"speed {low}–{high}"] += int(np.sum((s >= low) & (s < high)))
    return result


def coverage_ok(cov: dict[str, int], with_starts: bool = False) -> bool:
    if with_starts and any(cov[kind] < 1 for kind in START_KINDS):
        return False
    return (
        cov["stopped"] >= MIN_STOP_SECONDS
        and cov["run-ups"] >= 1
        and cov["steady run at 1800"] >= MIN_HOT_HIGH_SECONDS
        and all(cov[f"speed {low}–{high}"] >= MIN_BAND_SECONDS for low, high in SPEED_BANDS)
    )


@dataclass
class Split:
    train_blocks: list[int]
    validation_blocks: list[int]
    train_coverage: dict[str, int]
    validation_coverage: dict[str, int]


class SplitError(Exception):
    """The data cannot be split so that both parts have all regimes."""


def choose_split(speed: np.ndarray, temperature: np.ndarray, with_starts: bool = False) -> Split:
    """Chooses the blocks for the limits so that both parts contain all regimes.

    with_starts = both parts must also contain a cold and a hot start and a start to exactly 300 and 1800 rpm.

    Tries the groups of four one by one (always in the same order), so the result is repeatable.
    """
    n_blocks = len(speed) // BLOCK_SECONDS
    if n_blocks < VALIDATION_BLOCKS + 4:
        raise SplitError(f"Not enough data: {n_blocks} blocks of 30 min, at least {VALIDATION_BLOCKS + 4} needed.")
    all_blocks = list(range(n_blocks))
    if n_blocks > 16:
        # longer data (e.g. 24 h = 48 blocks): there are too many combinations, every 4th block goes to the limits
        # (4 possible offsets), so the limits cover the whole period evenly
        for offset in range(4):
            val = [b for b in all_blocks if b % 4 == offset]
            train = [b for b in all_blocks if b % 4 != offset]
            val_cov, train_cov = coverage(speed, temperature, val), coverage(speed, temperature, train)
            if coverage_ok(val_cov, with_starts) and coverage_ok(train_cov, with_starts):
                return Split(train, val, train_cov, val_cov)
        raise SplitError(f"The data cannot be split so that both parts contain all regimes (total: {coverage(speed, temperature, all_blocks)}).")
    for val in combinations(all_blocks, VALIDATION_BLOCKS):
        train = [b for b in all_blocks if b not in val]
        val_cov = coverage(speed, temperature, list(val))
        if not coverage_ok(val_cov, with_starts):
            continue
        train_cov = coverage(speed, temperature, train)
        if coverage_ok(train_cov, with_starts):
            return Split(train, list(val), train_cov, val_cov)
    raise SplitError(
        "The data cannot be split so that both training and limits contain all regimes "
        f"(total: {coverage(speed, temperature, all_blocks)})."
    )


def block_pieces(values: dict[str, np.ndarray], blocks: list[int]) -> list[dict[str, np.ndarray]]:
    """The series cut into continuous pieces made of the chosen blocks (neighbouring blocks form one piece)."""
    runs: list[list[int]] = []
    for b in sorted(blocks):
        if runs and b == runs[-1][-1] + 1:
            runs[-1].append(b)
        else:
            runs.append([b])
    return [{name: x[run[0] * BLOCK_SECONDS : (run[-1] + 1) * BLOCK_SECONDS] for name, x in values.items()} for run in runs]


def window_starts(blocks: list[int]) -> np.ndarray:
    """Starts of windows (index of the second) that lie completely inside the chosen blocks.

    Neighbouring chosen blocks form one continuous piece, so a window may cross their boundary.
    It never crosses the boundary between the training and the limit-setting part, though.
    """
    starts = []
    blocks = sorted(blocks)
    run_start = blocks[0]
    previous = blocks[0]
    for b in blocks[1:] + [None]:
        if b is not None and b == previous + 1:
            previous = b
            continue
        first = run_start * BLOCK_SECONDS
        last = (previous + 1) * BLOCK_SECONDS - WINDOW  # the last start at which the window still fits
        starts.extend(range(first, last + 1))
        if b is not None:
            run_start = previous = b
    return np.array(starts, dtype=np.int64)
