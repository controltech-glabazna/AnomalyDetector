"""Nastavení detektoru. Každý krok ladění je jedno nastavení, aby šlo porovnat, co přinesl.

- volatility: "network"  = kolísání jde do sítě (první verze)
              "separate" = kolísání se hodnotí zvlášť proti rozpětí ze zdravých dat (krok 1)
- masked:     False = síť skládá celé okno (první verze)
              True  = síť dopočítává zakrytou veličinu z ostatních (krok 2)
- thresholds: "global" = jedna hranice pro celkové skóre
              "per_quantity_regime" = hranice zvlášť pro každou veličinu a pro ustálený
                                      provoz / změnu otáček, skóre = největší poměr k hranici (krok 3)
- value_percentile: percentil hranic (u "global" pro skóre, u "per_quantity_regime" pro každou veličinu)
- threshold_margin: rezerva hranic veličin (hranice = percentil × rezerva), určená na vývojových zdravých datech
- volatility_band: percentily zdravého rozpětí kolísání (spodní, horní)
- volatility_margin: rezerva rozpětí kolísání (1,5 = rozpětí se rozšíří 1,5× na obě strany)
- training_hours: délka dat pro učení (krok 4: 24 h)
"""

from __future__ import annotations

FIRST_VERSION = {
    "name": "první verze",
    "volatility": "network",
    "masked": False,
    "thresholds": "global",
    "value_percentile": 99.9,
    "threshold_margin": 1.0,
    "volatility_band": None,
    "volatility_margin": 1.0,
    "training_hours": 8,
}

STEP1 = {**FIRST_VERSION, "name": "krok 1: kolísání zvlášť", "volatility": "separate", "volatility_band": (0.05, 99.95)}
# krok 1b: rozpětí kolísání od nejmenší po největší hodnotu z odložené části, rezerva 1,5×
# (u 0,05./99,95. percentilu dělalo samo kolísání zdravých dat planá hlášení)
STEP1B = {**STEP1, "name": "krok 1b: širší rozpětí kolísání", "volatility_band": (0.0, 100.0), "volatility_margin": 1.5}
STEP2 = {**STEP1B, "name": "krok 2: zakrývání", "masked": True}
STEP3 = {**STEP2, "name": "krok 3: hranice po veličinách a režimech", "thresholds": "per_quantity_regime"}
STEP4 = {**STEP3, "name": "krok 4: 24 h dat pro učení", "training_hours": 24}
# rezerva hranic veličin (hranice byly s 24 h dat příliš těsné, planá hlášení měla poměr 1,0 až 2,8)
STEP4_M2 = {**STEP4, "name": "krok 4 + rezerva hranic 2×", "threshold_margin": 2.0}
STEP4_M3 = {**STEP4, "name": "krok 4 + rezerva hranic 3×", "threshold_margin": 3.0}
# srovnání (ne pro použití): vybrané nastavení bez zakrývání, aby bylo vidět, co zakrývání přináší
STEP4_M3_NO_MASK = {**STEP4_M3, "name": "vybrané nastavení bez zakrývání", "masked": False}

# nastavení, které používá tlačítko Naučit: vybráno laděním na vývojových datech (seedy 501, 502, 505)
DEFAULT_CONFIG = STEP4_M3

# teplota závisí na delší minulosti než 60 s: při zakrytí zůstane vidět začátek okna
TEMPERATURE_VISIBLE_SECONDS = 15

# změna otáček = rozdíl největších a nejmenších naměřených otáček v okně nad touto mezí
REGIME_SPEED_RANGE = 50.0  # ot/min
