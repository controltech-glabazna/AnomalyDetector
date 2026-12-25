"""Autoencoder a výpočet skóre.

Autoencoder je síť, která má na výstupu vrátit totéž, co dostala na vstupu.
Uprostřed je ale úzké hrdlo (8 čísel), takže si vstup nemůže „opsat“. Musí se
naučit, jak spolu veličiny normálně souvisí (tlak s otáčkami, proud se zátěží,
teplota se zpožděním). Učí se jen na zdravém provozu, takže umí dobře složit
jen normální stav. Čím víc se složené okno liší od naměřeného, tím vyšší skóre.

    vstup 305 -> 128 -> 32 -> 8 (hrdlo) -> 32 -> 128 -> výstup 305
"""

from __future__ import annotations

import numpy as np
import torch
from torch import nn

from .features import INPUT_SIZE, QUANTITIES, WINDOW

N_Q = len(QUANTITIES)


class Autoencoder(nn.Module):
    def __init__(self, input_size: int = INPUT_SIZE, bottleneck: int = 8):
        super().__init__()
        # Linear = plně propojená vrstva (každé číslo vstupu ovlivní každé číslo výstupu),
        # ReLU = jednoduchá nelinearita max(0, x), bez ní by síť uměla jen přímky.
        self.encoder = nn.Sequential(
            nn.Linear(input_size, 128), nn.ReLU(),
            nn.Linear(128, 32), nn.ReLU(),
            nn.Linear(32, bottleneck),
        )
        self.decoder = nn.Sequential(
            nn.Linear(bottleneck, 32), nn.ReLU(),
            nn.Linear(32, 128), nn.ReLU(),
            nn.Linear(128, input_size),
        )

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        return self.decoder(self.encoder(x))


def group_errors(x: torch.Tensor, x_hat: torch.Tensor) -> torch.Tensor:
    """Chyba po skupinách, tvar (N, 10).

    Sloupce 0–4: průměrná druhá mocnina chyby hodnot každé veličiny (přes 60 sekund).
    Sloupce 5–9: druhá mocnina chyby kolísání každé veličiny.
    Každá skupina má v skóre stejnou váhu. Kdyby se bral průměr přes všech 305 čísel,
    5 čísel kolísání by zaniklo a zamrzlý snímač by síť přehlédla.
    """
    sq = (x - x_hat) ** 2
    n = x.shape[0]
    values = sq[:, : N_Q * WINDOW].reshape(n, N_Q, WINDOW).mean(dim=2)  # (N, 5)
    vols = sq[:, N_Q * WINDOW :]  # (N, 5)
    return torch.cat([values, vols], dim=1)


def score_from_groups(groups: torch.Tensor) -> torch.Tensor:
    """Skóre okna = průměr 10 skupinových chyb."""
    return groups.mean(dim=1)


def contributions_from_groups(groups: np.ndarray) -> np.ndarray:
    """Podíl veličin na odchylce (N, 5): (chyba hodnot + chyba kolísání) / součet všech."""
    per_quantity = groups[:, :N_Q] + groups[:, N_Q:]
    total = per_quantity.sum(axis=1, keepdims=True)
    return per_quantity / np.maximum(total, 1e-12)


@torch.no_grad()
def evaluate_vectors(model: Autoencoder, vectors: np.ndarray, batch: int = 4096):
    """Projde okna sítí. Vrací (složené vektory, skupinové chyby, skóre) jako numpy arrays."""
    model.eval()
    recon, groups = [], []
    for start in range(0, len(vectors), batch):
        x = torch.from_numpy(vectors[start : start + batch])
        x_hat = model(x)
        recon.append(x_hat.numpy())
        groups.append(group_errors(x, x_hat).numpy())
    recon = np.concatenate(recon) if recon else np.zeros((0, INPUT_SIZE), np.float32)
    groups = np.concatenate(groups) if groups else np.zeros((0, 2 * N_Q), np.float32)
    return recon, groups, groups.mean(axis=1)
