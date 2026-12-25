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
