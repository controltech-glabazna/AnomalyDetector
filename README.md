# AnomalyDetector

Ukázka: simulátor čerpadla s motorem, neuronová síť naučená na jeho normální provoz a web, který ukáže anomálie. Zadání je v [ZADANI.md](ZADANI.md).

## Blok 1: simulátor (`simulator/`)

Instalace (jednou):

```powershell
cd simulator
npm install
```

| Příkaz | Co dělá |
| --- | --- |
| `npm start` | OPC UA server na `opc.tcp://localhost:4860/UA/PumpSimulator`, nové hodnoty každou sekundu |
| `npm test` | testy modelu, RMS, generátoru a OPC UA serveru (asi 1 minuta) |
| `npm run overview` | přehled hodnot při několika otáčkách a u každé poruchy |
| `npm run generate` | 8 h provozu bez poruch do `data/pump_seed1_8h.csv` |

Volby generátoru: `npm run generate -- --hours 8 --seed 1 --faults --out ..\data\soubor.csv`. Volba `--faults` zapne režim poruch „náhodně“ a přidá sloupce `fault_type, fault_level`.

Proměnné prostředí serveru: `PORT` (výchozí 4860) a `SEED` (výchozí 1). Výchozí stav po spuštění: stroj stojí, žádané otáčky 1500, program vypnutý, poruchy „žádné“, síla 100 %, zrychlení 1.

Kód:

- `src/model/` je model stroje bez OPC UA: `pump.js` (fyzika, měření, zápis tagů), `program.js`, `faults.js`, `vibration.js`, `random.js`
- `src/server.js` je OPC UA server
- `src/dataset.js` a `src/generate.js` obsluhují zrychlené generování
- `../shared/signal.js` počítá RMS, sdílí ho generátor i backend

## Blok 2: backend a stránka Stroj (`backend/`, `web/`)

Instalace (jednou):

```powershell
cd backend
npm install
cd ..\web
npm install
```

Spuštění ve třech oknech PowerShellu:

```powershell
cd simulator
npm start
```

```powershell
cd backend
npm start
```

```powershell
cd web
npm run dev
```

Stránka Stroj: http://localhost:5180

| Část | Port | Proměnné prostředí |
| --- | --- | --- |
| backend | 3100 | `PORT`, `OPCUA_URL` (výchozí `opc.tcp://localhost:4860/UA/PumpSimulator`), `ALLOWED_ORIGINS` (výchozí `http://localhost:5180,http://127.0.0.1:5180`) |
| web | 5180 | `PORT`, `BACKEND_URL` (výchozí `http://127.0.0.1:3100`) |

`npm test` v `backend/` spustí testy: crest factor, historie, skládání záznamů podle času zdroje, kontrola povelů a celý řetězec simulátor → backend → WebSocket (60 kroků = 60 záznamů, povely, restart simulátoru).

Kód:

- `backend/src/opcuaSource.js` je OPC UA klient se znovupřipojením
- `backend/src/assembler.js` skládá hodnoty do záznamů podle času zdroje
- `backend/src/history.js` drží 30 minut historie
- `backend/src/commands.js` kontroluje povely
- `backend/src/server.js` obsluhuje WebSocket `/ws` a stav na `/api/health`
- `web/src/composables/useMachine.js` je spojení s backendem
- `web/src/styles/theme.css` obsahuje všechny barvy včetně grafů

## Blok 3: neuronová síť (`ml/`)

Python 3.13 (instaluje ho `uv` jen pro tento projekt), PyTorch 2.15 jen na procesor, FastAPI. Služba poslouchá jen na `127.0.0.1:8100`.

Instalace (jednou):

```powershell
cd ml
uv sync
```

Spuštění služby (čtvrté okno PowerShellu, vedle simulátoru, backendu a webu):

```powershell
cd ml
uv run python -m anomaly.service
```

| Příkaz (v `ml/`) | Co dělá |
| --- | --- |
| `uv run python -m anomaly.service` | služba sítě: `/status`, `/train`, `/score`, `/reset` |
| `uv run python -m anomaly.evaluate` | test naučeného modelu na seedech 202, 303 a 404 (asi 40 s) |
| `uv run python -m anomaly.train --csv ..\data\training\train_seed101.csv` | učení z příkazové řádky (jinak tlačítko Naučit) |
| `uv run pytest` | testy Python části |

Backend se ke službě připojuje na `http://127.0.0.1:8100` (proměnná `ML_URL`). Model, normalizace a hranice jsou v `data/model/` a po restartu služby se načtou.

### Jak síť funguje

- **Vstup** má 305 čísel: okno 60 s pěti veličin (otáčky, tlak, proud, teplota, RMS) a pro každou veličinu kolísání za posledních 15 s.
  - Tlak, proud a RMS se převádějí na `log(x + c)`, kde c je nad šumem snímače: 0,1 bar, 0,5 A a 0,1 mm/s.
  - Normalizace se počítá z trénovací části: od hodnoty se odečte průměr a výsledek se vydělí směrodatnou odchylkou.
- **Autoencoder**: 305 → 128 → 32 → 8 → 32 → 128 → 305, učení 40 průchodů s pevným seedem 42.
- **Data pro učení**: 8 h zdravého provozu se seedem 101, rozdělená na 16 úseků po 30 min. 12 úseků slouží k učení a 4 k určení hranice. Úseky se vybírají tak, aby obě části obsahovaly stání, rozjezd, všechna pásma otáček a ustálený běh na 1800 ot/min.
- **Skóre** je průměr 10 chyb: chyba hodnot a chyba kolísání pro každou z 5 veličin. Kolísání má stejnou váhu jako hodnoty.
- **Hranice** je 99,9. percentil skóre na odložené části. Hlášení začne po 3 s nad hranicí a skončí po 10 s pod ní.
- **Z-score pro srovnání** počítá průměr a odchylku za posledních 5 min. Hlásí, když je hodnota dál než 4 odchylky, se stejným zpožděním hlášení jako síť.

### Výsledky testu

Hranice je 0,214. Test se spouští příkazem `uv run python -m anomaly.evaluate`, data mají seedy jiné než učení. Hranice ani síť se podle testu nijak neladily.

**Plané poplachy, zdravý provoz (seed 202, 8 h):**

| | plané poplachy | za hodinu |
| --- | --- | --- |
| síť | 2 | 0,25 |
| z-score | 34 | 4,26 |

**Poruchy na plnou sílu (seed 404, 8 h).** Číslo udává, kolik poruch bylo zachyceno **během poruchy**. V závorce je, kolik dalších se ohlásilo až po opravě, kdy hodnoty skočí zpátky. U špičky, která trvá jen 2 až 3 s, je hlášení po jejím konci normální, protože zůstává v okně, a proto se počítá do zachycených.

| porucha | síť, za běhu | síť, stojící stroj | z-score, za běhu | z-score, stojící stroj |
| --- | --- | --- | --- | --- |
| špička | 10 z 11 (1 překrytá předchozím hlášením) | 7 z 7 | 6 z 11 | 2 z 7 |
| ložisko | **0 z 10** (+10 až po opravě) | 0 z 1 | 5 z 10 (+2 po opravě), medián 15 s | 0 z 1 |
| ucpané sání | **0 z 8** (+6 po opravě) | – | 4 z 8 (+3 po opravě) | – |
| zamrzlý senzor | 3 z 9 (+4 po opravě) | 1 z 1 (20 s) | 2 z 9 (+5 po opravě) | 0 z 1 (+1 po opravě) |

**Poruchy se silou 50 až 100 % (seed 303, 8 h), síť:**

| porucha | za běhu | z toho po opravě |
| --- | --- | --- |
| špička | 8 z 9 | (špička je krátká, viz výše) |
| ložisko | 8 z 13 | všech 8 až po opravě |
| ucpané sání | 10 z 12 | všech 10 až po opravě |
| zamrzlý senzor | 6 z 6 | 1 po opravě |

Na stojícím stroji běžely 2 špičky (obě zachycené) a 1 ucpané sání (nezachycené).

Hlášení po opravě, která jen doznívají (do 15 min po konci poruchy):

| sada | síť | z-score |
| --- | --- | --- |
| seed 303 | 2 | 25 |
| seed 404 | 3 | 22 |

**Cíl ze zadání není splněný.**

- Plané poplachy splněné jsou: síť má 0,25 za hodinu, cíl je nejvýš 1.
- Ze čtyř poruch při plné síle síť během poruchy spolehlivě pozná jen špičku. Zamrzlý senzor pozná jen občas a ložisko ani ucpané sání vůbec.

Proč to tak vyšlo (zjištěno na samostatné vývojové sadě, seed 505, ne na testovacích datech):

1. **Síť umí složit i neobvyklé okno.** U zamrzlého senzoru má na vstupu normalizované kolísání teploty −11,2 a složí ho jako −10,3. Odchylka tak zůstane malá. Podobně částečně „opisuje“ nižší tlak a vyšší RMS.
2. **Hranici určují zastavení stroje.** Nejvyšší skóre zdravých dat mají okna, ve kterých stroj zastavuje, protože proud skočí z ~18 A na 0. V 8 hodinách jsou jen asi 4 zastavení. Skóre poruch se drží kolem 0,02 až 0,15, tedy pod hranicí 0,214.
