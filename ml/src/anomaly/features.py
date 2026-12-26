"""Preparing the input for the network: windows, logarithms, fluctuation and normalisation.

The network gets a window of the last 60 seconds of five quantities. It is turned here
into a vector of 305 numbers:

- 5 quantities × 60 seconds = 300 numbers (transformed values),
- 5 numbers "how much the quantity fluctuates" (from the last 15 seconds of the window).

Finally everything is normalised: the mean is subtracted from each quantity
and the result is divided by the standard deviation (both computed from training data only).
The network then works with numbers around zero and no quantity outweighs the others just
because it has larger units (speed in thousands, pressure in units).
"""

from __future__ import annotations

import numpy as np

# The order of the quantities is fixed. The network gets no other values (above all nothing from the Simulation folder).
QUANTITIES: tuple[str, ...] = ("speed", "pressure", "current", "temperature", "rms")

WINDOW = 60  # window length in seconds (= number of values)
VOLATILITY_SECONDS = 15  # fluctuation is computed from the last 15 s of the window
INPUT_SIZE = len(QUANTITIES) * WINDOW + len(QUANTITIES)  # 305

# Pressure, current and RMS are converted to the logarithm log(x + c).
# The logarithm makes "a drop by half" an equally large change at low
# and high speed. The constant c is above the sensor noise level: for a stopped
# machine (values around zero) the noise then makes no big jumps. Without c, log(0.001)
# and log(0.02) would come out very different, although it is only noise.
#   pressure: noise 0.01 bar  -> c = 0.1 bar
#   current:  noise 0.05 A    -> c = 0.5 A
#   RMS:      noise of a stopped machine ~0.02 mm/s -> c = 0.1 mm/s
LOG_OFFSETS: dict[str, float] = {"pressure": 0.1, "current": 0.5, "rms": 0.1}

# Lower bound of the fluctuation (in transformed units). The logarithm of zero is minus
# infinity, so the fluctuation is bounded from below. The bounds are far below normal
# noise, so a frozen sensor (fluctuation exactly 0) falls right down to them.
VOLATILITY_FLOORS: dict[str, float] = {
    "speed": 0.05,  # rpm (noise 0.5)
    "pressure": 1e-4,  # in the logarithm
    "current": 1e-4,  # in the logarithm
    "temperature": 0.005,  # °C (noise 0.05)
    "rms": 1e-4,  # in the logarithm
}


def transform_one(name: str, x: np.ndarray) -> np.ndarray:
    """Transforms the values of one quantity: pressure, current and RMS to log(x + c), the others unchanged."""
    x = np.asarray(x, dtype=np.float64)
    if name in LOG_OFFSETS:
        # negative values make no sense (measurements start at zero), clip them to be safe
        x = np.log(np.maximum(x, 0.0) + LOG_OFFSETS[name])
    return x


def transform(values: dict[str, np.ndarray]) -> np.ndarray:
    """Transforms raw values: pressure, current and RMS to log(x + c), the others unchanged.

    values: dict quantity -> numpy array (any shape, e.g. (N,) or (N, 60))
    Returns an array of shape (..., 5): the last dimension is the quantities in the order of QUANTITIES.
    """
    return np.stack([transform_one(name, values[name]) for name in QUANTITIES], axis=-1)


def volatility(windows: np.ndarray) -> np.ndarray:
    """Fluctuation in the window: log of the standard deviation of differences between neighbouring values, bounded from below.

    windows: array of shape (N, 60, 5) with transformed values (output of transform)
    Returns an array of shape (N, 5).
    """
    tail = windows[:, -VOLATILITY_SECONDS:, :]  # the last 15 s
    diffs = np.diff(tail, axis=1)  # differences between neighbouring seconds, shape (N, 14, 5)
    std = diffs.std(axis=1)  # (N, 5)
    floors = np.array([VOLATILITY_FLOORS[name] for name in QUANTITIES])
    return np.log(np.maximum(std, floors))


def make_windows(transformed: np.ndarray) -> np.ndarray:
    """Turns a long series (T, 5) into all 60 s windows shifted by 1 s: shape (T-59, 60, 5).

    sliding_window_view copies nothing, it only "looks" at the same data piece by piece.
    """
    view = np.lib.stride_tricks.sliding_window_view(transformed, WINDOW, axis=0)  # (T-59, 5, 60)
    return np.ascontiguousarray(view.transpose(0, 2, 1))  # (T-59, 60, 5)


class Normalizer:
    """Normalisation: (value - mean) / standard deviation.

    One mean and one deviation for each quantity (the same for all 60 seconds of the window)
    and separate ones for the fluctuation. Computed from training windows only and saved with the model.
    """

    def __init__(self, value_mean, value_std, vol_mean, vol_std):
        self.value_mean = np.asarray(value_mean, dtype=np.float64)  # (5,)
        self.value_std = np.asarray(value_std, dtype=np.float64)  # (5,)
        self.vol_mean = np.asarray(vol_mean, dtype=np.float64)  # (5,)
        self.vol_std = np.asarray(vol_std, dtype=np.float64)  # (5,)

    @classmethod
    def fit(cls, windows: np.ndarray, vols: np.ndarray) -> "Normalizer":
        """Computes the means and standard deviations from the training windows."""
        values = windows.reshape(-1, len(QUANTITIES))
        # a small lower bound of the deviation, so that we never divide by zero
        return cls(values.mean(axis=0), np.maximum(values.std(axis=0), 1e-6),
                   vols.mean(axis=0), np.maximum(vols.std(axis=0), 1e-6))

    def to_vectors(self, windows: np.ndarray, vols: np.ndarray) -> np.ndarray:
        """Windows (N, 60, 5) and fluctuation (N, 5) -> normalised vectors (N, 305) for the network.

        Vector layout: first 60 values of speed, then 60 values of pressure, ...,
        and finally 5 fluctuation numbers.
        """
        values = (windows - self.value_mean) / self.value_std  # (N, 60, 5)
        values = values.transpose(0, 2, 1).reshape(len(windows), -1)  # (N, 300) by quantity
        v = (vols - self.vol_mean) / self.vol_std  # (N, 5)
        return np.concatenate([values, v], axis=1).astype(np.float32)

    def values_from_vectors(self, vectors: np.ndarray) -> np.ndarray:
        """The reverse conversion of values: vectors (N, 305) -> transformed values (N, 60, 5)."""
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
    """The reverse of transform: from transformed values (..., 5) back to units (rpm, bar, A, °C, mm/s)."""
    out = np.array(transformed, dtype=np.float64, copy=True)
    for i, name in enumerate(QUANTITIES):
        if name in LOG_OFFSETS:
            out[..., i] = np.exp(out[..., i]) - LOG_OFFSETS[name]
    return out


def series_to_vectors(values: dict[str, np.ndarray], normalizer: Normalizer) -> np.ndarray:
    """Long series of five quantities -> vectors of all windows (T-59, 305). Used by the test and the training."""
    windows = make_windows(transform(values))
    return normalizer.to_vectors(windows, volatility(windows))
