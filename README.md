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
