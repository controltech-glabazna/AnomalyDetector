"""Testy přípravy vstupu: logaritmus s konstantou c, kolísání, normalizace, okna."""

import numpy as np

from anomaly.features import (
    LOG_OFFSETS,
    QUANTITIES,
    VOLATILITY_FLOORS,
    Normalizer,
    inverse_transform,
    make_windows,
    transform,
    volatility,
)

rng = np.random.default_rng(0)


def series(n, **overrides):
    """Řady pěti veličin: zadané hodnoty nebo konstanty."""
    base = {name: np.full(n, 1.0) for name in QUANTITIES}
    base.update({k: np.asarray(v, dtype=float) for k, v in overrides.items()})
    return base


def test_logarithm_noise_of_stopped_machine_makes_no_big_jumps():
    # stojící stroj: tlak je jen šum snímače (0 až 0,03 bar), RMS kolem 0,02 mm/s
    stopped_pressure = np.clip(rng.normal(0.0, 0.01, 1000), 0, None)
    stopped_rms = np.abs(rng.normal(0.02, 0.003, 1000))
    running_pressure = np.linspace(0.2, 5.8, 1000)  # běžný rozsah za běhu
    running_rms = np.linspace(0.1, 2.0, 1000)
    stopped = transform(series(1000, pressure=stopped_pressure, rms=stopped_rms, current=np.zeros(1000)))
    running = transform(series(1000, pressure=running_pressure, rms=running_rms, current=np.linspace(4, 18, 1000)))
    p, c, r = QUANTITIES.index("pressure"), QUANTITIES.index("current"), QUANTITIES.index("rms")
    for i in (p, r):
        # skoky mezi sousedními sekundami u stojícího stroje jsou malé proti rozsahu za běhu
        stopped_jumps = np.abs(np.diff(stopped[:, i])).max()
        running_range = running[:, i].max() - running[:, i].min()
        assert stopped_jumps < 0.1 * running_range, (QUANTITIES[i], stopped_jumps, running_range)
    # proud stojícího stroje je přesně 0 -> stálá hodnota log(c)
    assert np.allclose(stopped[:, c], np.log(LOG_OFFSETS["current"]))


def test_without_offset_the_noise_would_jump():
    # kontrola, že konstanta c opravdu pomáhá: bez ní (c ≈ 0) by šum kolem nuly dělal obrovské skoky
    noise = np.clip(rng.normal(0.0, 0.01, 1000), 0, None)
    with_c = np.log(noise + LOG_OFFSETS["pressure"])
    without_c = np.log(noise + 1e-6)
    assert np.abs(np.diff(without_c)).max() > 10 * np.abs(np.diff(with_c)).max()


def test_offsets_are_above_sensor_noise():
    # šum snímačů v simulátoru: tlak 0,01 bar, proud 0,05 A, RMS stojícího stroje ~0,02 mm/s
    assert LOG_OFFSETS["pressure"] >= 5 * 0.01
    assert LOG_OFFSETS["current"] >= 5 * 0.05
    assert LOG_OFFSETS["rms"] >= 3 * 0.02


def test_transform_and_inverse_are_opposite():
    values = series(5, speed=[0, 300, 900, 1500, 1800], pressure=[0, 0.2, 1, 4, 5.8],
                    current=[0, 4.4, 7, 14, 18], temperature=[22, 30, 45, 60, 88], rms=[0.02, 0.1, 0.6, 1.5, 2])
    back = inverse_transform(transform(values))
    for i, name in enumerate(QUANTITIES):
        assert np.allclose(back[:, i], values[name])


def test_volatility_of_frozen_signal_is_floor_and_noise_is_above():
    n = 200
    frozen = series(n, temperature=np.full(n, 61.37))
    noisy = series(n, temperature=60 + rng.normal(0, 0.05, n))
    t = QUANTITIES.index("temperature")
    v_frozen = volatility(make_windows(transform(frozen)))[:, t]
    v_noisy = volatility(make_windows(transform(noisy)))[:, t]
    assert np.allclose(v_frozen, np.log(VOLATILITY_FLOORS["temperature"]))
    assert v_noisy.min() > np.log(VOLATILITY_FLOORS["temperature"]) + 2  # výrazně nad mezí


def test_volatility_uses_only_last_15_seconds():
    n = 60
    temp = np.concatenate([60 + rng.normal(0, 0.05, 45), np.full(15, 60.0)])  # posledních 15 s zamrzlých
    windows = make_windows(transform(series(n, temperature=temp)))
    t = QUANTITIES.index("temperature")
    assert np.isclose(volatility(windows)[0, t], np.log(VOLATILITY_FLOORS["temperature"]))


def test_windows_are_60_consecutive_seconds():
    n = 100
    windows = make_windows(transform(series(n, speed=np.arange(n))))
    assert windows.shape == (n - 59, 60, 5)
    assert np.array_equal(windows[0, :, 0], np.arange(60))
    assert np.array_equal(windows[-1, :, 0], np.arange(40, 100))


def test_normalizer_uses_standard_deviation():
    n = 500
    values = series(n, speed=rng.normal(1000, 200, n), temperature=rng.normal(50, 10, n))
    windows = make_windows(transform(values))
    vols = volatility(windows)
    norm = Normalizer.fit(windows, vols)
    vectors = norm.to_vectors(windows, vols)
    speed_part = vectors[:, 0:60]  # prvních 60 čísel jsou otáčky
    assert abs(speed_part.mean()) < 0.05
    assert abs(speed_part.std() - 1) < 0.05  # dělení směrodatnou odchylkou -> odchylka 1
    assert np.isclose(norm.value_std[0], windows[:, :, 0].std())
    # zpětný převod hodnot
    assert np.allclose(norm.values_from_vectors(vectors), windows, atol=1e-3)
