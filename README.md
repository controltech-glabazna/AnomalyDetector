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
| `uv run python -m anomaly.evaluate` | závěrečný test naučeného modelu (seedy 606, 707, 808, asi 1 min) |
| `uv run python -m anomaly.evaluate --set dev` | vyhodnocení na vývojových datech (seedy 501, 502, 505) |
| `uv run python -m anomaly.tuning first step1 ...` | ladění krok po kroku na vývojových datech, tabulka v `data/dev/tuning.json` |
| `uv run python -m anomaly.train --csv ..\data\training\train_seed101_24h.csv` | učení z příkazové řádky (jinak tlačítko Naučit) |
| `uv run pytest` | testy Python části |

Backend se ke službě připojuje na `http://127.0.0.1:8100` (proměnná `ML_URL`). Model, nastavení, normalizace a hranice jsou v `data/model/` a po restartu služby se načtou.

### Jak detektor funguje (současná verze)

- **Vstup:** okno 60 s pěti veličin (otáčky, tlak, proud, teplota, RMS). Tlak, proud a RMS se převádějí na `log(x + c)`, kde c je nad šumem snímače: 0,1 bar, 0,5 A a 0,1 mm/s. Normalizace se počítá z trénovací části: od hodnoty se odečte průměr a výsledek se vydělí směrodatnou odchylkou.
- **Zakrývání:** síť (300 + 5 → 128 → 32 → 8 → 32 → 128 → 300) dostane okno, ve kterém je jedna veličina zakrytá, a k tomu informaci, která to je. Zakrytou veličinu má dopočítat z ostatních.
  - Při hlídání se postupně zakryje každá z pěti veličin a odhad se porovná s měřením.
  - U teploty zůstává vidět prvních 15 s okna, protože teplota závisí na delší minulosti.
  - Díky zakrývání si síť měřenou hodnotu nemůže „opsat“.
- **Kolísání** (log směrodatné odchylky rozdílů za posledních 15 s) do sítě nejde. Porovnává se přímo se zdravým rozpětím: od nejmenší po největší hodnotu z odložené části, s rezervou 1,5× na obě strany.
- **Hranice:** zvlášť pro každou veličinu a zvlášť pro ustálený provoz a pro změnu otáček. Režim se určuje jen z naměřených otáček v okně (rozdíl max − min nad 50 ot/min znamená změnu).
  - Hranice je 99,9. percentil odchylky na odložené části × rezerva 3. Rezerva je určená na vývojových zdravých datech.
  - **Skóre** je největší poměr odchylky k její hranici, takže hranice je 1. Podíl veličin se počítá ze stejných poměrů.
- **Data pro učení:** 24 h zdravého provozu se seedem 101, tedy 48 úseků po 30 min. Na hranice jde každý 4. úsek. Obě části obsahují stání, rozjezd, všechna pásma otáček a ustálený běh na 1800 ot/min. Učení má 40 průchodů s pevným seedem 42 a trvá asi 40 s, celé „Naučit“ i s generováním asi minutu.
- **Hlášení** začne po 3 s nad hranicí a skončí po 10 s pod ní.
- **Z-score pro srovnání** počítá průměr a odchylku za posledních 5 min. Hlásí, když je hodnota dál než 4 odchylky, se stejným zpožděním hlášení.

### Ladění na vývojových datech (seedy 501, 502, 505)

Ladilo se po jednom kroku. Učení vždy na seedu 101, testovací seedy se při ladění nepoužívaly. Sloupce se seedem 505 jsou poruchy na plnou sílu a počítají se jen poruchy zachycené **během poruchy**, v závorce je medián zpoždění.

| krok | plané/h (501) | špička | ložisko | ucpané sání | zamrzlý senzor | síla 50–100 % (502) |
| --- | --- | --- | --- | --- | --- | --- |
| první verze | 0,25 | 8 z 8 (2 s) | 0 z 13 | 1 z 8 (480 s) | 10 z 16 (34 s) | 19 z 41 |
| 1: kolísání zvlášť (rozpětí 0,05.–99,95. percentil) | 1,75 | 8 z 8 (2 s) | 0 z 13 | 3 z 8 (135 s) | 16 z 16 (13 s) | 25 z 41 |
| 1b: širší rozpětí kolísání (min–max, rezerva 1,5×) | 0,25 | 8 z 8 (2 s) | 0 z 13 | 2 z 8 (112 s) | 16 z 16 (14 s) | 23 z 41 |
| 2: zakrývání | 0,25 | 8 z 8 (2 s) | 0 z 13 | 2 z 8 (113 s) | 16 z 16 (14 s) | 23 z 41 |
| 3: hranice po veličinách a režimech | 0,75 | 8 z 8 (2 s) | 11 z 13 (26 s) | 6 z 8 (26 s) | 16 z 16 (14 s) | 36 z 41 |
| 4: 24 h dat pro učení | 1,63 | 8 z 8 (2 s) | 13 z 13 (19 s) | 5 z 8 (16 s) | 16 z 16 (14 s) | 39 z 41 |
| 4 + rezerva hranic 2× | 0,38 | 8 z 8 (2 s) | 13 z 13 (23 s) | 5 z 8 (21 s) | 16 z 16 (14 s) | 39 z 41 |
| **4 + rezerva hranic 3× (vybráno)** | **0,00** | 8 z 8 (2 s) | 13 z 13 (26 s) | 6 z 8 (26 s) | 16 z 16 (14 s) | 38 z 41 |

Co který krok přinesl:

- **Krok 1** vyřešil zamrzlý senzor. Úzké rozpětí ale dělalo plané poplachy, protože kolísání odhadnuté ze 14 rozdílů samo občas vybočí. Krok 1b rozpětí rozšířil.
- **Krok 2** sám na výsledku nic nezměnil, ale dopočítané hodnoty se u poruch odchylovaly 20 až 40× víc než u zdravých dat. Brzdila je jen společná hranice, kterou určovala zastavení stroje.
- **Krok 3** to uvolnil: ložisko a sání se začala hlásit během poruchy.
- **Krok 4** zlepšil detekci, ale hranice byly s více daty příliš těsné. Rezerva 3× je určená na vývojových zdravých datech.
- Ve vybrané verzi chybí na seedu 505:
  - 2 ucpaná sání **na stojícím stroji**: bez průtoku se nedají poznat,
  - 0 ložisek, ale v kroku 3 chyběla 2 ložiska při nízkých otáčkách (345 a 456–689 ot/min).

### Kolik přináší zakrývání (doměřeno na vývojových datech)

Vybrané nastavení (24 h dat, kolísání zvlášť, hranice po veličinách a režimech, rezerva 3×) jsem naučil ještě jednou s obyčejným autoencoderem bez zakrývání. Jinak je všechno stejné. Vybraná verze se podle toho neměnila.

| | plané/h (501) | ložisko 505 | sání 505 | ložisko 502 | sání 502 | špička a zamrzlý senzor | celkem 502 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| se zakrýváním (vybráno) | 0,00 | 13 z 13 (26 s) | 6 z 8 (26 s) | 10 z 12 (45 s) | 5 z 6 (45 s) | stejné | 38 z 41 |
| bez zakrývání | 0,13 | 11 z 13 (47 s) | 6 z 8 (56 s) | 6 z 12 (62 s) | 4 z 6 (91 s) | stejné | 33 z 41 |

Výsledky:

- Zakrývání pomáhá u poruch, které mění **vztah mezi veličinami** (ložisko: vyšší RMS při stejných otáčkách, sání: nižší tlak při stejných otáčkách).
  - Zachytí víc ložisek, hlavně při síle 50 až 100 %: 10 proti 6 z 12.
  - Zpoždění je zhruba poloviční.
- Špičku a zamrzlý senzor zachytí obě varianty stejně, protože je hlídá kolísání mimo síť.
- Bez zakrývání je na vývojových datech 1 planý poplach za 8 h.

### Závěrečný test (seedy 606, 707, 808, spuštěný jednou)

Seedy 202, 303 a 404 z první verze už jsme viděli a rozhodovali se podle nich, proto je závěrečný test na nových seedech. U současné verze je model naučený přes tlačítko Naučit. První verze je pro srovnání naučená na stejném seedu 101 a vyhodnocená na stejných datech. Počty jsou poruchy zachycené **během poruchy**, v závorce kolik dalších se ohlásilo až po opravě.

**Plané poplachy, zdravý provoz (seed 606, 8 h):**

| | plané poplachy | za hodinu |
| --- | --- | --- |
| současná verze | 0 | **0,00** |
| první verze | 2 | 0,25 |
| z-score | 24 | 3,01 |

**Poruchy na plnou sílu (seed 808, 8 h):**

| porucha | současná verze, běh | současná verze, stání | první verze, běh | první verze, stání | z-score, běh | z-score, stání |
| --- | --- | --- | --- | --- | --- | --- |
| špička | 7 z 7 (2 s) | 2 z 2 | 7 z 7 | 2 z 2 | 4 z 7 | 0 z 2 |
| ložisko | **9 z 9** (28 s) | 1 z 1 | 1 z 9 (+8 po opravě) | 1 z 1 | 8 z 9 (21 s) | 1 z 1 |
| ucpané sání | **6 z 6** (28 s) | 1 z 2 | 0 z 6 (+4 po opravě) | 0 z 2 (+1) | 4 z 6 (+1) | 1 z 2 |
| zamrzlý senzor | **12 z 12** (14 s) | 3 z 3 | 6 z 12 (+2) | 3 z 3 | 5 z 12 (+6) | 0 z 3 (+2) |

**Poruchy se silou 50 až 100 % (seed 707, 8 h):**

| porucha | současná verze, běh | současná verze, stání | první verze, běh | z-score, běh |
| --- | --- | --- | --- | --- |
| špička | 16 z 16 (2 s) | 1 z 1 | 16 z 16 | 9 z 16 |
| ložisko | 12 z 12 (46 s) | 1 z 1 | 0 z 12 (+8 po opravě) | 9 z 12 (+1) |
| ucpané sání | 9 z 10 (53 s) | – | 0 z 10 (+8 po opravě) | 5 z 10 (+4) |
| zamrzlý senzor | 7 z 7 (15 s) | 2 z 2 | 6 z 7 (+1) | 3 z 7 (+3) |

Hlášení, která jen doznívají po opravě: současná verze 3 a 0 (seed 707, 808), první verze 2 a 1, z-score 18 a 18. Současná verze měla v datech s poruchami 0 planých hlášení, z-score 1.

**Cíl ze zadání je na nových datech splněný.** Všechny čtyři poruchy při plné síle za běhu stroje jsou zachycené během poruchy (34 z 34) a plané poplachy jsou 0 za hodinu. Jediná nezachycená porucha na plnou sílu je ucpané sání na stojícím stroji (1 ze 2), které se bez průtoku poznat nedá.

Omezení:

- Ložisko při nízkých otáčkách (pod ~700 ot/min) dává slabý signál. Na vývojových datech v kroku 3 se 2 taková ložiska nezachytila.
- Na vývojových zdravých datech mělo nejhorší plané hlášení před rezervou poměr 2,75. Rezerva 3× tak má odstup jen asi 10 %.

## Blok 4: stránka Anomálie

Stránky **Stroj** a **Anomálie** se přepínají záložkami v hlavičce. Každou jde otevřít v samostatném okně: http://localhost:5180/#/stroj a http://localhost:5180/#/anomalie.

Co je na stránce Anomálie:

- **Stav** ukazuje „Normální provoz“, „Anomálie“ (od kdy, skóre) nebo stav detektoru (Nenaučeno, Učení, Sbírám data, Chyba). U anomálie je věta o tom, čeho se odchylka týká.
- **Skóre anomálie za 30 min** má logaritmickou osu a hranici 1 jako přerušovanou čáru. Úseky s hlášením jsou podbarvené červeně.
- Pod skóre je **časová osa**: kdy hlásila síť, kdy z-score a kdy opravdu běžela porucha. Skutečná porucha je ze simulátoru a slouží jen k vyhodnocení, detektor ji nevidí.
- **Naměřeno a odhad sítě:** u každé veličiny naměřená hodnota (plná čára) a odhad sítě, která danou veličinu nevidí (přerušovaná čára).
- **Co se nejvíc liší** ukazuje podíl veličin na odchylce a popis, například „vibrace jsou vyšší, než odpovídá otáčkám“ nebo „teplota přestala kolísat“. Je to nápověda, kde hledat, ne určení poruchy.
- **Seznam anomálií** obsahuje začátek, trvání, hlavní veličinu, popis a výsledek. Výsledek je jeden z těchto:
  - opravdová porucha (se zpožděním),
  - až po opravě,
  - doznívání po opravě,
  - planý poplach.
- **Srovnání se z-score** ukazuje u obou detektorů:
  - hlášení podle výsledku,
  - zachycené poruchy „x z n“: běžící porucha se započítá, až ji detektor zachytí, nebo 60 s po svém konci,
  - medián zpoždění,
  - překryté poruchy, které se do úspěšnosti nepočítají.
- **Ukázat skutečnou poruchu** je přepínač, výchozí stav zapnuto. Vypnutý skryje řádek Porucha, sloupec Výsledek a panel srovnání, třeba když publikum hádá samo.
- **Nová ukázka** (s potvrzením) vyčistí seznam, srovnání a grafy detektoru. Starý seznam zůstane v `data/anomaly-log-RRRRMMDD-HHMMSS.json`. Naučený model zůstává.

Seznam anomálií a skutečných poruch je v `data/anomaly-log.json` a přežije restart backendu.

## Spuštění celé ukázky

Instalace (jednou):

```powershell
cd simulator
npm install
cd ..\backend
npm install
cd ..\web
npm install
cd ..\ml
uv sync
```

### Jedním příkazem

V kořeni projektu:

```powershell
.\start.ps1
```

Skript:

1. zkontroluje, že jsou porty 4860, 8100, 3100 a 5180 volné a závislosti nainstalované,
2. spustí simulátor, službu sítě, backend a web, každý ve vlastním okně s titulkem „AnomalyDetector: …“,
3. počká, až budou všechny části připravené, a napíše stav detektoru,
4. otevře v prohlížeči stránky Stroj a Anomálie. Každou kartu jde přetáhnout do vlastního okna.

Když je některý port obsazený, skript napíše, který program ho drží, a nic nespustí ani neukončí. Prohlížeč neotevře s volbou `.\start.ps1 -NoBrowser`. Zastavení: zavři čtyři okna „AnomalyDetector“.

Kdyby PowerShell skript odmítl spustit kvůli zásadám spouštění, použij `powershell -ExecutionPolicy Bypass -File .\start.ps1`.

### Ručně

Každý příkaz ve vlastním okně PowerShellu:

```powershell
cd simulator
npm start
```

```powershell
cd ml
uv run python -m anomaly.service
```

```powershell
cd backend
npm start
```

```powershell
cd web
npm run dev
```

Pak otevři http://localhost:5180/#/stroj a http://localhost:5180/#/anomalie ve dvou oknech vedle sebe.

## Scénář předvedení na 5 minut

**Příprava před publikem (asi 2 minuty):**

1. Spusť všechny čtyři části příkazem `.\start.ps1` (viz Spuštění celé ukázky).
2. Otevři vedle sebe dvě okna: vlevo **Stroj** (`/#/stroj`), vpravo **Anomálie** (`/#/anomalie`).
3. Na stránce Anomálie klikni na **Nová ukázka**, aby byl seznam prázdný.
4. Pokud model ještě není naučený, klikni na stránce Stroj na **Naučit** (asi 1 minutu). Učení se dá ukázat i naživo, viz 0:30.
5. Na stránce Stroj nastav **žádané otáčky 1500**, klikni na **Nastavit** a pak na **Zapnout**. Pevné otáčky jsou pro ukázku jistější než program provozu, který může stroj zastavit zrovna během poruchy.
6. V Poruchách zvol **Ručně** a nastav **zrychlení 10000**. Ložisko se tak plně rozvine za 2 minuty místo 14 dní.

| čas | kde | co udělat a říct |
| --- | --- | --- |
| 0:00 | Stroj | Simulátor čerpadla posílá každou sekundu otáčky, tlak, proud, teplotu a 2048 vzorků kmitání. Grafy ukazují posledních 30 minut. |
| 0:30 | Stroj | **Naučit** (pokud se učí naživo). Vygeneruje se 24 h zdravého provozu a síť se na něm naučí, jak spolu veličiny souvisí. Poruchy jsou během učení zamčené. Trvá asi minutu. |
| 1:30 | Anomálie | **Normální provoz**, skóre kolem 0,3 hluboko pod hranicí 1. V grafech „Naměřeno a odhad sítě“ odhad sleduje měření. Síť každou veličinu dopočítává z ostatních, tu svoji přitom nevidí. |
| 2:00 | Stroj | **Opotřebení ložiska**. Za ~45 s skóre přejde hranici. Stav: **Anomálie** a věta „vibrace jsou vyšší, než odpovídá otáčkám“. V grafu RMS se měření vzdálí od odhadu. |
| 3:00 | Stroj | **Opravit**. Hlášení asi minutu dozní, protože porucha je ještě v okně 60 s. V seznamu: „opravdová porucha: opotřebení ložiska, zpoždění ~45 s“. |
| 3:30 | Stroj | Počkej na **Normální provoz** na stránce Anomálie, pak **Zamrzlý senzor**. Asi za 15 s: „teplota přestala kolísat“. Na časové ose je vidět, že z-score zamrzlý senzor nepozná. |
| 4:15 | Stroj | **Opravit**. Pak ukaž **Srovnání se z-score**: kolik poruch zachytila síť a kolik z-score, plané poplachy, zpoždění. |
| 4:45 | Anomálie | Vypni **Ukázat skutečnou poruchu**. Zmizí skutečnost ze simulátoru, takže stránka vypadá jako u skutečného stroje, kde pravdu předem neznáme. |

Když zbude čas, ukaž **Ucpané sání**: hlášení přijde do pár sekund, s větami „vibrace jsou vyšší, než odpovídá otáčkám“ a „tlak je nižší, než odpovídá otáčkám“. **Špička teploty** se ohlásí za 2 až 3 s.

Tipy:

- Další poruchu vyvolej, až stránka Anomálie ukáže **Normální provoz**. Jinak ji předchozí hlášení překryje a do úspěšnosti se nepočítá.
- Popis odchylky říká, čím se data liší od naučeného normálu, ne co je porucha.
- Mezi ukázkami stačí **Nová ukázka**. Starý seznam zůstane uložený v `data/`.

Tento scénář proběhl celý v prohlížeči. Stroj běžel na 1500 ot/min, zrychlení bylo 10000. Výsledky:

| porucha | anomálie ohlášena po | popis na stránce | výsledek v seznamu |
| --- | --- | --- | --- |
| špička teploty | 2 až 3 s | teplota neobvykle skáče | opravdová porucha, zpoždění 2 s |
| opotřebení ložiska | ~44 s | vibrace jsou vyšší, než odpovídá otáčkám | opravdová porucha, zpoždění 42 s |
| ucpané sání | 2 až 3 s | vibrace jsou vyšší, než odpovídá otáčkám; tlak je nižší, než odpovídá otáčkám | opravdová porucha, zpoždění 2 s |
| zamrzlý senzor | ~16 s | teplota přestala kolísat | opravdová porucha, zpoždění 15 s |

Srovnání:

- **síť:** 4 hlášení, 4 opravdové poruchy, 0 planých, zachyceno 4 z 4,
- **z-score:** 1 hlášení (planý poplach při rozjezdu stroje), zachyceno 0 z 3, 1 porucha překrytá.
