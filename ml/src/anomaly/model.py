"""Autoencoder (síť) a pomocné výpočty chyb.

Autoencoder má na výstupu vrátit (nebo dopočítat) okno, které dostal na vstupu.
Uprostřed je úzké hrdlo (8 čísel), takže se musí naučit, jak spolu veličiny
normálně souvisí. Učí se jen na zdravém provozu.

Dvě varianty (viz config.py):
- bez zakrývání: vstup = celé okno, výstup = celé okno (složené zpět),
- se zakrýváním: jedna veličina je na vstupu zakrytá (nuly) a síť ji má dopočítat
  z ostatních. Na vstupu je navíc 5 čísel „co je zakryté“ (1 = zakrytá veličina).
  Síť si tak zakrytou veličinu nemůže opsat a odchylka od měření je poctivá.

    vstup -> 128 -> 32 -> 8 (hrdlo) -> 32 -> 128 -> výstup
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
        # Linear = plně propojená vrstva, ReLU = jednoduchá nelinearita max(0, x)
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
    """Chyba po skupinách pro variantu bez zakrývání.

    Sloupce 0–4: průměrná druhá mocnina chyby hodnot každé veličiny (přes 60 sekund).
    Další sloupce (jen když síť dostává i kolísání): chyba kolísání každé veličiny.
    """
    sq = (x - x_hat) ** 2
    n = x.shape[0]
    values = sq[:, :VALUES_SIZE].reshape(n, N_Q, WINDOW).mean(dim=2)
    return torch.cat([values, sq[:, VALUES_SIZE:]], dim=1)


def contributions_from_groups(groups: np.ndarray) -> np.ndarray:
    """Podíl veličin (první verze): (chyba hodnot + chyba kolísání) / součet všech."""
    per_quantity = groups[:, :N_Q] + (groups[:, N_Q:] if groups.shape[1] > N_Q else 0)
    total = per_quantity.sum(axis=1, keepdims=True)
    return per_quantity / np.maximum(total, 1e-12)
