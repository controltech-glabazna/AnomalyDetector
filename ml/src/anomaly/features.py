"""Příprava vstupu pro síť: okna, logaritmy, kolísání a normalizace.

Síť dostává okno posledních 60 sekund pěti veličin. Z něj se tu udělá
vektor 305 čísel:

- 5 veličin × 60 sekund = 300 čísel (upravené hodnoty),
- 5 čísel „jak moc veličina kolísá“ (z posledních 15 sekund okna).

Všechno se nakonec normalizuje: od každé veličiny se odečte průměr
a vydělí se směrodatnou odchylkou (obojí spočítané jen z trénovacích dat).
Síť pak pracuje s čísly kolem nuly a žádná veličina nepřeváží jen proto,
že má větší jednotky (otáčky v tisících, tlak v jednotkách).
"""

from __future__ import annotations

import numpy as np

# Pořadí veličin je pevné. Jiné hodnoty (hlavně nic ze složky Simulation) síť nedostane.
QUANTITIES: tuple[str, ...] = ("speed", "pressure", "current", "temperature", "rms")

WINDOW = 60  # délka okna v sekundách (= počet hodnot)
VOLATILITY_SECONDS = 15  # kolísání se počítá z posledních 15 s okna
INPUT_SIZE = len(QUANTITIES) * WINDOW + len(QUANTITIES)  # 305

# Tlak, proud a RMS se převádějí na logaritmus log(x + c).
# Logaritmus dělá z „poklesu o polovinu“ stejně velkou změnu při nízkých
# i vysokých otáčkách. Konstanta c je nad úrovní šumu snímače: u stojícího
# stroje (hodnoty kolem nuly) pak šum nedělá velké skoky. Bez c by log(0,001)
# a log(0,02) vyšly hodně rozdílně, přestože jde jen o šum.
#   tlak:  šum 0,01 bar   -> c = 0,1 bar
#   proud: šum 0,05 A     -> c = 0,5 A
#   RMS:   šum stojícího stroje ~0,02 mm/s -> c = 0,1 mm/s
LOG_OFFSETS: dict[str, float] = {"pressure": 0.1, "current": 0.5, "rms": 0.1}

# Spodní mez kolísání (v upravených jednotkách). Logaritmus nuly je mínus
# nekonečno, proto se kolísání zdola omezí. Meze jsou hluboko pod běžným
# šumem, takže zamrzlý snímač (kolísání přesně 0) spadne až na ni.
VOLATILITY_FLOORS: dict[str, float] = {
    "speed": 0.05,  # ot/min (šum 0,5)
    "pressure": 1e-4,  # v logaritmu
    "current": 1e-4,  # v logaritmu
    "temperature": 0.005,  # °C (šum 0,05)
    "rms": 1e-4,  # v logaritmu
}


def transform(values: dict[str, np.ndarray]) -> np.ndarray:
    """Upraví surové hodnoty: tlak, proud a RMS na log(x + c), ostatní beze změny.

    values: dict veličina -> numpy array (libovolného tvaru, např. (N,) nebo (N, 60))
    Vrací array tvaru (..., 5): poslední rozměr jsou veličiny v pořadí QUANTITIES.
    """
    columns = []
    for name in QUANTITIES:
        x = np.asarray(values[name], dtype=np.float64)
        if name in LOG_OFFSETS:
            # záporné hodnoty nemají smysl (měření je od nuly), pro jistotu je oříznu
            x = np.log(np.maximum(x, 0.0) + LOG_OFFSETS[name])
        columns.append(x)
    return np.stack(columns, axis=-1)


def volatility(windows: np.ndarray) -> np.ndarray:
    """Kolísání v okně: log směrodatné odchylky rozdílů sousedních hodnot, zdola omezené.

    windows: array tvaru (N, 60, 5) s upravenými hodnotami (výstup transform)
    Vrací array tvaru (N, 5).
    """
    tail = windows[:, -VOLATILITY_SECONDS:, :]  # posledních 15 s
    diffs = np.diff(tail, axis=1)  # rozdíly sousedních sekund, tvar (N, 14, 5)
    std = diffs.std(axis=1)  # (N, 5)
    floors = np.array([VOLATILITY_FLOORS[name] for name in QUANTITIES])
    return np.log(np.maximum(std, floors))


def make_windows(transformed: np.ndarray) -> np.ndarray:
    """Z dlouhé řady (T, 5) udělá všechna okna po 60 s s posunem 1 s: tvar (T-59, 60, 5).

    sliding_window_view nic nekopíruje, jen se „dívá“ na stejná data po kouscích.
    """
    view = np.lib.stride_tricks.sliding_window_view(transformed, WINDOW, axis=0)  # (T-59, 5, 60)
    return np.ascontiguousarray(view.transpose(0, 2, 1))  # (T-59, 60, 5)


class Normalizer:
    """Normalizace: (hodnota - průměr) / směrodatná odchylka.

    Pro každou veličinu jeden průměr a jedna odchylka (stejné pro všech 60 sekund okna)
    a zvlášť pro kolísání. Spočítá se jen z trénovacích oken a uloží se s modelem.
    """

    def __init__(self, value_mean, value_std, vol_mean, vol_std):
        self.value_mean = np.asarray(value_mean, dtype=np.float64)  # (5,)
        self.value_std = np.asarray(value_std, dtype=np.float64)  # (5,)
        self.vol_mean = np.asarray(vol_mean, dtype=np.float64)  # (5,)
        self.vol_std = np.asarray(vol_std, dtype=np.float64)  # (5,)

    @classmethod
    def fit(cls, windows: np.ndarray, vols: np.ndarray) -> "Normalizer":
        """Spočítá průměry a směrodatné odchylky z trénovacích oken."""
        values = windows.reshape(-1, len(QUANTITIES))
        # malá spodní mez odchylky, aby se nikdy nedělilo nulou
        return cls(values.mean(axis=0), np.maximum(values.std(axis=0), 1e-6),
                   vols.mean(axis=0), np.maximum(vols.std(axis=0), 1e-6))

    def to_vectors(self, windows: np.ndarray, vols: np.ndarray) -> np.ndarray:
        """Okna (N, 60, 5) a kolísání (N, 5) -> normalizované vektory (N, 305) pro síť.

        Uspořádání vektoru: nejdřív 60 hodnot otáček, pak 60 hodnot tlaku, ...,
        nakonec 5 čísel kolísání.
        """
        values = (windows - self.value_mean) / self.value_std  # (N, 60, 5)
        values = values.transpose(0, 2, 1).reshape(len(windows), -1)  # (N, 300) po veličinách
        v = (vols - self.vol_mean) / self.vol_std  # (N, 5)
        return np.concatenate([values, v], axis=1).astype(np.float32)

    def values_from_vectors(self, vectors: np.ndarray) -> np.ndarray:
        """Opačný převod hodnot: vektory (N, 305) -> upravené hodnoty (N, 60, 5)."""
        n = len(vectors)
        values = vectors[:, : len(QUANTITIES) * WINDOW].reshape(n, len(QUANTITIES), WINDOW)
        values = values.transpose(0, 2, 1)  # (N, 60, 5)
        return values * self.value_std + self.value_mean

    def to_dict(self) -> dict:
        return {
            "value_mean": self.value_mean.tolist(),
            "value_std": self.value_std.tolist(),
            "vol_mean": self.vol_mean.tolist(),
            "vol_std": self.vol_std.tolist(),
        }

    @classmethod
    def from_dict(cls, data: dict) -> "Normalizer":
        return cls(data["value_mean"], data["value_std"], data["vol_mean"], data["vol_std"])


def inverse_transform(transformed: np.ndarray) -> np.ndarray:
    """Opak transform: z upravených hodnot (..., 5) zpět na jednotky (ot/min, bar, A, °C, mm/s)."""
    out = np.array(transformed, dtype=np.float64, copy=True)
    for i, name in enumerate(QUANTITIES):
        if name in LOG_OFFSETS:
            out[..., i] = np.exp(out[..., i]) - LOG_OFFSETS[name]
    return out


def series_to_vectors(values: dict[str, np.ndarray], normalizer: Normalizer) -> np.ndarray:
    """Dlouhé řady pěti veličin -> vektory všech oken (T-59, 305). Používá test i učení."""
    windows = make_windows(transform(values))
    return normalizer.to_vectors(windows, volatility(windows))
