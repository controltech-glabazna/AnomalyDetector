"""Names of the two algorithms and the length of the history they need. Shared by the whole service."""

from __future__ import annotations

from .features import WINDOW

AUTOENCODER = "autoencoder"
BOOSTING = "gradient-boosting"
ALGORITHMS: tuple[str, ...] = (AUTOENCODER, BOOSTING)  # the key is also the folder name in data/model/
LABELS = {AUTOENCODER: "Autoencoder", BOOSTING: "Gradient boosting"}

# The temperature model of gradient boosting looks 15 minutes back. The deviation is averaged over the
# last 60 seconds and each of them needs its own 15 minutes, so 15 min 59 s are needed in total.
LOAD_SECONDS = 15 * 60
MAX_HISTORY = LOAD_SECONDS + WINDOW - 1  # 959
