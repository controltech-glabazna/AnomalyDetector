"""Autoencoder (the network) and helper error computations.

An autoencoder should return (or fill in) on its output the window it got on its input.
In the middle there is a narrow bottleneck (8 numbers), so it has to learn how the quantities
normally relate to each other. It learns from healthy operation only.

Two variants (see config.py):
- without masking: input = the whole window, output = the whole window (reconstructed),
- with masking: one quantity is hidden on the input (zeros) and the network has to fill it in
  from the others. The input also has 5 numbers "what is hidden" (1 = hidden quantity).
  The network thus cannot copy the hidden quantity, and the deviation from the measurement is honest.

    input -> 128 -> 32 -> 8 (bottleneck) -> 32 -> 128 -> output
"""

from __future__ import annotations

import numpy as np
import torch
from torch import nn

from .features import QUANTITIES, WINDOW

N_Q = len(QUANTITIES)
VALUES_SIZE = N_Q * WINDOW  # 300


class Autoencoder(nn.Module):
    def __init__(self, input_size: int, output_size: int, bottleneck: int = 8):
        super().__init__()
        # Linear = fully connected layer, ReLU = the simple non-linearity max(0, x)
        self.encoder = nn.Sequential(
            nn.Linear(input_size, 128), nn.ReLU(),
            nn.Linear(128, 32), nn.ReLU(),
            nn.Linear(32, bottleneck),
        )
        self.decoder = nn.Sequential(
            nn.Linear(bottleneck, 32), nn.ReLU(),
            nn.Linear(32, 128), nn.ReLU(),
            nn.Linear(128, output_size),
        )

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        return self.decoder(self.encoder(x))


def group_errors(x: torch.Tensor, x_hat: torch.Tensor) -> torch.Tensor:
    """Error by groups for the variant without masking.

    Columns 0–4: mean squared error of the values of each quantity (over 60 seconds).
    Further columns (only when the network also gets the fluctuation): fluctuation error of each quantity.
    """
    sq = (x - x_hat) ** 2
    n = x.shape[0]
    values = sq[:, :VALUES_SIZE].reshape(n, N_Q, WINDOW).mean(dim=2)
    return torch.cat([values, sq[:, VALUES_SIZE:]], dim=1)


def contributions_from_groups(groups: np.ndarray) -> np.ndarray:
    """Shares of quantities (first version): (value error + fluctuation error) / sum of all."""
    per_quantity = groups[:, :N_Q] + (groups[:, N_Q:] if groups.shape[1] > N_Q else 0)
    total = per_quantity.sum(axis=1, keepdims=True)
    return per_quantity / np.maximum(total, 1e-12)
