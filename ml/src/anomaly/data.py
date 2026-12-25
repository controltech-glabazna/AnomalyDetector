"""Načtení CSV ze simulátoru a rozdělení dat na učení a určení hranice.

Data se nedělí náhodně po oknech: sousední okna se překrývají o 59 sekund,
takže by se do obou částí dostala skoro stejná data a výsledek by vypadal
lépe, než je. Místo toho se 8 hodin rozdělí na 16 souvislých úseků po 30 min,
12 jde na učení a 4 na hranici. Vybere se taková čtveřice úseků, aby obě
části obsahovaly všechny režimy provozu.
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
    """Načte CSV ze simulátoru. Vrací dict sloupec -> numpy array.

    Sloupce fault_type a fault_level (jen v testovacích datech) se načtou taky,
    ale síť je nikdy nedostane: do sítě jdou jen veličiny z QUANTITIES.
    """
    path = Path(path)
    with path.open(encoding="utf-8") as f:
        header = f.readline().strip().split(",")
    data = np.loadtxt(path, delimiter=",", skiprows=1, ndmin=2)
    return {name: data[:, i] for i, name in enumerate(header)}


def only_quantities(columns: dict[str, np.ndarray]) -> dict[str, np.ndarray]:
    """Vybere jen pět veličin pro síť. Nic jiného (čas, poruchy) dál nepustí."""
    return {name: columns[name] for name in QUANTITIES}


# --- kontrola, že část dat obsahuje všechny režimy provozu ---

SPEED_BANDS = [(1, 600), (600, 1200), (1200, 1650), (1750, 10_000)]  # ot/min
MIN_BAND_SECONDS = 5 * 60
MIN_STOP_SECONDS = 5 * 60
MIN_HOT_HIGH_SECONDS = 10 * 60  # ustálený dlouhý běh: nad 1750 ot/min a nad 80 °C


def coverage(speed: np.ndarray, temperature: np.ndarray, blocks: list[int]) -> dict[str, int]:
    """Kolik sekund / událostí jednotlivých režimů je v daných úsecích."""
    result = {"stání": 0, "rozjezdy": 0, "ustálený běh 1800": 0}
    for band in SPEED_BANDS:
        result[f"otáčky {band[0]}–{band[1]}"] = 0
    for b in blocks:
        s = speed[b * BLOCK_SECONDS : (b + 1) * BLOCK_SECONDS]
        t = temperature[b * BLOCK_SECONDS : (b + 1) * BLOCK_SECONDS]
        result["stání"] += int(np.sum(s < 1))
        result["rozjezdy"] += int(np.sum((s[:-1] < 1) & (s[1:] >= 1)))
        result["ustálený běh 1800"] += int(np.sum((s >= 1750) & (t >= 80)))
        for low, high in SPEED_BANDS:
            result[f"otáčky {low}–{high}"] += int(np.sum((s >= low) & (s < high)))
    return result


def coverage_ok(cov: dict[str, int]) -> bool:
    return (
        cov["stání"] >= MIN_STOP_SECONDS
        and cov["rozjezdy"] >= 1
        and cov["ustálený běh 1800"] >= MIN_HOT_HIGH_SECONDS
        and all(cov[f"otáčky {low}–{high}"] >= MIN_BAND_SECONDS for low, high in SPEED_BANDS)
    )


@dataclass
class Split:
    train_blocks: list[int]
    validation_blocks: list[int]
    train_coverage: dict[str, int]
    validation_coverage: dict[str, int]


class SplitError(Exception):
    """Data nejdou rozdělit tak, aby obě části měly všechny režimy."""


def choose_split(speed: np.ndarray, temperature: np.ndarray) -> Split:
    """Vybere 4 úseky na hranici tak, aby obě části obsahovaly všechny režimy.

    Zkouší čtveřice postupně (vždy ve stejném pořadí), takže výsledek je opakovatelný.
    """
    n_blocks = len(speed) // BLOCK_SECONDS
    if n_blocks < VALIDATION_BLOCKS + 4:
        raise SplitError(f"Málo dat: {n_blocks} úseků po 30 min, potřeba aspoň {VALIDATION_BLOCKS + 4}.")
    all_blocks = list(range(n_blocks))
    if n_blocks > 16:
        # delší data (např. 24 h = 48 úseků): kombinací je příliš mnoho, každý 4. úsek jde na hranici
        # (4 možná posunutí), takže hranice pokrývá celou dobu rovnoměrně
        for offset in range(4):
            val = [b for b in all_blocks if b % 4 == offset]
            train = [b for b in all_blocks if b % 4 != offset]
            val_cov, train_cov = coverage(speed, temperature, val), coverage(speed, temperature, train)
            if coverage_ok(val_cov) and coverage_ok(train_cov):
                return Split(train, val, train_cov, val_cov)
        raise SplitError(f"Data nejdou rozdělit tak, aby obě části obsahovaly všechny režimy (celkem: {coverage(speed, temperature, all_blocks)}).")
    for val in combinations(all_blocks, VALIDATION_BLOCKS):
        train = [b for b in all_blocks if b not in val]
        val_cov = coverage(speed, temperature, list(val))
        if not coverage_ok(val_cov):
            continue
        train_cov = coverage(speed, temperature, train)
        if coverage_ok(train_cov):
            return Split(train, list(val), train_cov, val_cov)
    raise SplitError(
        "Data nejdou rozdělit tak, aby učení i hranice obsahovaly všechny režimy "
        f"(celkem: {coverage(speed, temperature, all_blocks)})."
    )


def window_starts(blocks: list[int]) -> np.ndarray:
    """Začátky oken (index sekundy), která leží celá uvnitř vybraných úseků.

    Sousední vybrané úseky tvoří jeden souvislý kus, okno tedy může přes jejich hranici.
    Přes hranici mezi učením a hranicí ale nikdy nevede.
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
        last = (previous + 1) * BLOCK_SECONDS - WINDOW  # poslední začátek, kdy se okno vejde
        starts.extend(range(first, last + 1))
        if b is not None:
            run_start = previous = b
    return np.array(starts, dtype=np.int64)
