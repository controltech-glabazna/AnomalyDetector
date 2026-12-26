"""Detector configuration. Each tuning step is one configuration, so that its benefit can be compared.

- volatility: "network"  = the fluctuation goes to the network (first version)
              "separate" = the fluctuation is evaluated separately against the range from healthy data (step 1)
- masked:     False = the network reconstructs the whole window (first version)
              True  = the network fills in a hidden quantity from the others (step 2)
- thresholds: "global" = one limit for the overall score
              "per_quantity_regime" = a separate limit for each quantity and for steady
                                      operation / speed change, score = the largest ratio to the limit (step 3)
- value_percentile: percentile of the limits ("global": of the score, "per_quantity_regime": of each quantity)
- threshold_margin: safety margin of the quantity limits (limit = percentile × margin), set on healthy development data
- volatility_band: percentiles of the healthy fluctuation range (lower, upper)
- volatility_margin: safety margin of the fluctuation range (1.5 = the range is widened 1.5× on both sides)
- training_hours: length of the training data following the operating program (step 4: 24 h)
- training_start_hours: length of the series of healthy starts added after it (block 7: 24 h)
"""

from __future__ import annotations

FIRST_VERSION = {
    "name": "first version",
    "volatility": "network",
    "masked": False,
    "thresholds": "global",
    "value_percentile": 99.9,
    "threshold_margin": 1.0,
    "volatility_band": None,
    "volatility_margin": 1.0,
    "training_hours": 8,
    "training_start_hours": 0,
}

STEP1 = {**FIRST_VERSION, "name": "step 1: separate fluctuation check", "volatility": "separate", "volatility_band": (0.05, 99.95)}
# step 1b: fluctuation range from the smallest to the largest value of the held-out part, margin 1.5×
# (with the 0.05/99.95 percentiles, the fluctuation of healthy data alone caused false alarms)
STEP1B = {**STEP1, "name": "step 1b: wider fluctuation range", "volatility_band": (0.0, 100.0), "volatility_margin": 1.5}
STEP2 = {**STEP1B, "name": "step 2: masking", "masked": True}
STEP3 = {**STEP2, "name": "step 3: limits per quantity and regime", "thresholds": "per_quantity_regime"}
STEP4 = {**STEP3, "name": "step 4: 24 h of training data", "training_hours": 24}
# safety margin of the quantity limits (with 24 h of data the limits were too tight, false alarms had ratios of 1.0 to 2.8)
STEP4_M2 = {**STEP4, "name": "step 4 + limit margin 2×", "threshold_margin": 2.0}
STEP4_M3 = {**STEP4, "name": "step 4 + limit margin 3×", "threshold_margin": 3.0}
# comparison (not for use): the chosen configuration without masking, to show what masking brings
STEP4_M3_NO_MASK = {**STEP4_M3, "name": "chosen configuration without masking", "masked": False}

# block 7: cold and warm starts in the training data. Margin 2.5: with 2 there were still false alarms at starts,
# with 3 fewer worn bearings were caught (checked with three seeds of the training)
BLOCK7 = {**STEP4_M3, "name": "block 7: with a series of starts, limit margin 2.5×", "threshold_margin": 2.5, "training_start_hours": 24}

# configuration used by the Learn button: chosen by tuning on development data
DEFAULT_CONFIG = BLOCK7

ALL_CONFIGS = (FIRST_VERSION, STEP1, STEP1B, STEP2, STEP3, STEP4, STEP4_M2, STEP4_M3, STEP4_M3_NO_MASK, BLOCK7)


def with_current_name(config: dict) -> dict:
    """Returns a saved configuration with the name used in this file.

    Models and tuning results saved earlier carry an older name of the same configuration.
    The configuration is therefore recognised by its parameters, never by its name.
    An unknown combination of parameters keeps the name it was saved with.
    """

    def parameters(c: dict) -> dict:
        full = {**FIRST_VERSION, **c}  # older files may lack a parameter added later
        band = full["volatility_band"]
        full["volatility_band"] = None if band is None else tuple(band)  # JSON turns a tuple into a list
        del full["name"]
        return full

    for known in ALL_CONFIGS:
        if parameters(known) == parameters(config):
            return {**config, "name": known["name"]}
    return config


# --- gradient boosting (see boosting.py) ---
# temperature_input: do the models of speed, pressure, current and RMS get the temperature?
# The fluctuation check and the percentile of the limits are the same as for the autoencoder.
# temperature_input and threshold_margin were chosen on development data (tuning_boosting.py).
BOOSTING_DEFAULT = {
    "name": "gradient boosting",
    "temperature_input": False,
    "trees": 300,
    "learning_rate": 0.1,
    "leaves": 31,
    "min_samples_leaf": 200,  # with 20 the estimate of current at 300 rpm rested on a few random values
    "regime_seconds": 70,  # the inputs of the oldest of the 60 estimates look another 10 s back
    "value_percentile": 99.9,
    "threshold_margin": 3.0,
    "volatility_band": (0.0, 100.0),
    "volatility_margin": 1.5,
    "training_hours": 24,
    "training_start_hours": 24,
}

# temperature depends on a longer past than 60 s: when hidden, the start of the window stays visible
TEMPERATURE_VISIBLE_SECONDS = 15

# speed change = difference between the highest and lowest measured speed in the window above this limit
REGIME_SPEED_RANGE = 50.0  # rpm
