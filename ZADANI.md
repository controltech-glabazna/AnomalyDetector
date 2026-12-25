# Zadání: AnomalyDetector

## 1. Cíl

Ukázka má předvést celý příběh: **naučit síť → hlídat zdravý stroj → vyvolat poruchu → vidět, že ji síť našla a čeho se týká.**

| Blok | Co dělá | Technologie | Složka |
| --- | --- | --- | --- |
| 1 | simulátor čerpadla | Node.js, OPC UA | `simulator/` |
| 2 | backend a stránka Stroj | Node.js, Vue | `backend/`, `web/` |
| 3 | neuronová síť, učení a hlídání | Python | `ml/` |
| 4 | stránka Anomálie | Vue | `web/` |

Tok dat:

- Živě: simulátor → (OPC UA) → backend → (HTTP) → síť → backend → (WebSocket) → web
- Učení: simulátor → soubor v `data/` → síť

Číselné parametry níže jsou výchozí návrh. Pokud při zkoušení nevyhoví, navrhni změnu a zdůvodni ji.

## 2. Blok 1: simulátor

Čerpadlo s elektromotorem, jmenovitě 1500 ot/min. Nové hodnoty každou sekundu.

Adresa: `opc.tcp://localhost:4860/UA/PumpSimulator` (port 4850 z původního návrhu je na tomto počítači obsazený přesměrováním pro starší simulátor), NodeId ve tvaru `ns=1;s=Pump.Speed`.

### Tagy stroje, složka `Pump`

| Tag | Typ | Jednotka | Zápis | Chování |
| --- | --- | --- | --- | --- |
| Running | Boolean | | ano | zapnuto / vypnuto |
| SpeedSetpoint | Double | ot/min | ano, 0 až 1800 | žádané otáčky |
| Speed | Double | ot/min | ne | plynule dobíhá k žádané hodnotě, řádově sekundy |
| Pressure | Double | bar | ne | roste s druhou mocninou otáček, asi 4 bar při jmenovitých |
| Current | Double | A | ne | roste se zátěží, asi 14 A při jmenovitých, vypnuto = 0 |
| Temperature | Double | °C | ne | okolí 22, ustálená asi 60 při jmenovitých, zpoždění asi 5 minut |
| VibrationWaveform | Float array, 2048 | mm/s | ne | 1 sekunda kmitání, 2048 vzorků za sekundu |

- Měřené hodnoty mají malý přirozený šum.
- Zátěž pomalu přirozeně kolísá (asi 1 %) a projeví se zároveň v tlaku i proudu.
- Kmitání zdravého stroje: otáčková frekvence, její dvojnásobek, průchod lopatek a šum. Síla roste s otáčkami, RMS při jmenovitých asi 1,5 mm/s.

### Tagy simulace, složka `Simulation`

| Tag | Typ | Zápis | Význam |
| --- | --- | --- | --- |
| ProgramActive | Boolean | ano | stroj jede podle programu provozu; ruční změna otáček nebo Running program vypne |
| FaultMode | Int32 | ano | 0 žádné, 1 ručně, 2 náhodně |
| FaultType | Int32 | ano, jen v režimu ručně | 0 nic, 1 špička, 2 ložisko, 3 ucpané sání, 4 zamrzlý senzor |
| FaultSeverity | Double | ano, 0 až 100 | síla poruchy v % |
| FaultSpeedup | Double | ano, 1 až 10000 | zrychlení **rozvoje poruchy**, ne času stroje |
| FaultActive | Boolean | ne | právě běží porucha |
| FaultLevel | Double | ne | jak moc je porucha rozvinutá, v % |

Zápis mimo rozsah server odmítne. V režimu „žádné“ je porucha vždy vypnutá.

### Poruchy

| Porucha | Projev | Rozvoj |
| --- | --- | --- |
| Špička | teplota vyskočí až o 30 °C na 2 až 3 s | hned, pak se sama vypne |
| Opotřebení ložiska | krátké rázy v kmitání, roste RMS, později teplota (až +25 °C) a trochu proud | postupně, 14 dní při zrychlení 1 |
| Ucpané sání | tlak až −50 %, klesne proud, přibude šum v kmitání, otáčky beze změny | postupně, 2 hodiny při zrychlení 1 |
| Zamrzlý senzor | teplota zůstane na poslední hodnotě včetně šumu | hned |

Vypnutí poruchy znamená opravený stroj. Teplota se pak vrací postupně, jako ve skutečnosti.

Režim „náhodně“: přestávky 3 až 10 minut, porucha trvá 2 až 10 minut (špička jen svoje 2 až 3 s), typ a síla (50 až 100 %) náhodně. Ložisko a sání se v něm rozvinou během první minuty.

### Program provozu

Stejný program se používá pro učení i pro hlídání. Musí obsahovat všechno, co je normální: různé otáčky od nízkých po 1800, rozjezdy, pomalé i rychlé změny, dlouhý běh na 1800 ot/min (aspoň 25 minut, aby se teplota ustálila, asi 88 °C), zastavení s vychladnutím a studené starty. Je náhodný, ale podle seedu opakovatelný.

### Zrychlené generování

Samostatný příkaz spočítá bez OPC UA zadanou dobu provozu a uloží ji do CSV:

- Výchozí doba je 8 hodin, tedy 28 800 řádků, bez poruch.
- Počítá se **vždy po jedné sekundě**, jen rychleji. Krok se neprodlužuje.
- Používá stejný model stroje jako živý režim.
- Sloupce: `t, speed, pressure, current, temperature, rms`.
- Volitelně umí přidat poruchy a sloupce `fault_type, fault_level`, aby šel detektor rychle otestovat.

RMS = odmocnina z průměru druhých mocnin vzorků. Backend ho počítá naživo a generátor pro soubor, výpočet proto musí být stejný a ověřený testem. Funkce je ve složce `shared/` v kořeni projektu a importují ji simulátor i backend.

Upřesnění:

- Špička mění jen měřenou teplotu, skutečná teplota stroje se nemění.
- Zamrzlý senzor drží přesně poslední naměřenou hodnotu (i s jejím šumem), hodnota se vůbec nemění.

### Hotovo, když

- [x] všechny tagy jdou přečíst OPC UA klientem a zápis mimo rozsah je odmítnut
- [x] model stroje má testy: hodnoty rostou s otáčkami, teplota se zpožďuje, každá porucha má popsaný projev
- [x] 8 hodin dat se vygeneruje a stejný seed dá stejný soubor
- [x] krátký přehled ukáže hodnoty při několika otáčkách a u každé poruchy

## 3. Blok 2: backend a stránka Stroj

### Backend

- Odebírá tagy přes OPC UA a po výpadku se sám znovu připojí.
- Z kmitání počítá RMS a crest factor (špička / RMS; u stojícího stroje ošetřit dělení nulou).
- Drží posledních 30 minut v paměti a posílá je novému prohlížeči.
- Data posílá přes WebSocket, povely přijímá a kontroluje.

### Stránka Stroj

- Aktuální hodnoty všech veličin a stav spojení
- Grafy za posledních 30 minut
- Graf kmitání, RMS a crest factor
- Ovládání stroje: zapnout / vypnout, žádané otáčky, program provozu
- Poruchy: Žádné / Ručně / Náhodně, při „Ručně“ typ, síla a zrychlení
- Detektor: stav a tlačítko „Naučit“ (do bloku 3 neaktivní)

Vzhled: moderní dashboard, čitelný i na projektoru. Bez spojení musí být jasně vidět, že data nejsou aktuální.

Upřesnění:

- Backend skládá hodnoty do záznamu podle času zdroje (source timestamp), ne podle pořadí příchodu. Žádná sekunda se nesmí ztratit ani zdvojit (test: 60 kroků simulátoru = 60 záznamů).
- Osy grafů včetně kmitání mají pevný výchozí rozsah podle běžných hodnot. Rozšíří se, jen když ho hodnota překročí, aby šum zdravého stroje nevypadal jako velká změna.
- Při výpadku dat je v grafu mezera, body se přes ni nespojují.
- Všechny barvy včetně barev grafů jsou v CSS proměnných na jednom místě, aby šel později přidat světlý vzhled.
- Knihovna na grafy: uPlot.
- Simulátor, backend i vývojový server webu poslouchají jen na 127.0.0.1, ne na celé síti.
- Backend přijme WebSocket jen ze stránky webu (hlavička Origin `http://localhost:5180` nebo `http://127.0.0.1:5180`, jde změnit proměnnou `ALLOWED_ORIGINS`). Cizí stránku odmítne. Programy mimo prohlížeč Origin neposílají a připojit se smí.

### Hotovo, když

- [x] data na stránce odpovídají simulátoru
- [x] z webu jde ovládat stroj a vyvolat každou poruchu
- [x] po restartu simulátoru se web vzpamatuje bez obnovení stránky

## 4. Blok 3: neuronová síť

Python služba (FastAPI, PyTorch, jen CPU). Autoencoder se učí výhradně z bezchybného provozu.

### Vstup

- Okno posledních 60 sekund: otáčky, tlak, proud, teplota, RMS.
- Navíc pro každou veličinu míra krátkodobého kolísání v okně, například logaritmus směrodatné odchylky rozdílů sousedních hodnot, zdola omezený.
- Důvod: zamrzlý senzor má nulový šum a samotný autoencoder takový hladký signál spíš složí snadno, takže by ho mohl přehlédnout. S touto hodnotou je zamrznutí vidět přímo.
- Normalizace se spočítá jen z trénovací části a uloží se s modelem.

### Učení

Tlačítko „Naučit“ spustí postup, který řídí backend:

1. Vypne a zamkne poruchy.
2. Spustí zrychlené generování 8 hodin dat.
3. Síť se naučí na trénovací části.
4. Na odložené části se určí hranice anomálie.
5. Model, normalizace a hranice se uloží do `data/`.
6. Poruchy se odemknou a detektor přejde na hlídání.

Data se dělí na souvislé časové úseky, ne náhodně po oknech. Sousední okna se překrývají a výsledek by jinak vypadal lépe, než je. Obě části musí obsahovat různé režimy provozu. Web ukazuje průběh učení i případnou chybu.

### Hlídání

- Backend posílá každou sekundu posledních 60 měření. **Jen pět veličin, nic ze složky `Simulation`.**
- Odpověď: skóre, hranice, složené hodnoty a podíl každé veličiny na odchylce.
- Než se okno naplní nebo po výpadku dat je stav „Sbírám data“, ne „Normální provoz“.
- Hlášení začne a skončí až po několika hodnotách za sebou, aby neblikalo. Po odeznění poruchy může ještě asi minutu doznívat, protože zůstává v okně.
- Vedle sítě běží z-score s klouzavým oknem pro srovnání.

Stavy detektoru: Nenaučeno, Učení, Sbírám data, Hlídání, Chyba.

### Test

Příkaz vyhodnotí naučený model na jiném seedu, na zdravých datech i na datech s poruchami. Vypíše pro síť i pro z-score:

- kolik poruch každého typu zachytil
- za jak dlouho od začátku poruchy
- počet planých hlášení za hodinu

Cíl: všechny čtyři poruchy při plné síle zachycené a nejvýš jedno plané hlášení za hodinu. Je to cíl k ověření, ne předem daný výsledek. Hranici nelaď podle testovacích dat.

### Upřesnění (rozhodnuto při stavbě a ladění bloku 3)

- Python 3.13 přes `uv` jen pro `ml/`, PyTorch 2.15 jen na procesor. Služba poslouchá jen na 127.0.0.1:8100.
- Tlak, proud a RMS jdou do sítě jako `log(x + c)`, kde c je nad šumem snímače (0,1 bar, 0,5 A, 0,1 mm/s). Normalizace: (hodnota − průměr) / směrodatná odchylka, jen z trénovací části.
- **Zakrývání (masked autoencoder):** při učení se náhodně zakryje jedna veličina a síť ji dopočítá z ostatních. Vstup obsahuje i informaci, co je zakryté. Při hlídání se zakryje postupně každá z pěti. U teploty zůstává vidět prvních 15 s okna.
- **Kolísání** (log směrodatné odchylky rozdílů za posledních 15 s, zdola omezené) se nehodnotí sítí, ale přímo proti zdravému rozpětí: od nejmenší po největší hodnotu z odložené části, s rezervou 1,5×.
- **Hranice** zvlášť pro každou veličinu a pro ustálený provoz / změnu otáček (režim jen z naměřených otáček v okně, rozdíl max − min nad 50 ot/min). Hranice = 99,9. percentil × rezerva 3 (rezerva určená na vývojových zdravých datech). Skóre = největší poměr odchylky k hranici, hranice je 1. Podíl veličin ze stejných poměrů.
- Data pro učení: 24 h, seed 101, úseky po 30 min, každý 4. na hranice; obě části musí mít stání, rozjezd, všechna pásma otáček a ustálený běh na 1800. Učení má pevný seed 42.
- Hlášení začne po 3 s nad hranicí a skončí po 10 s pod ní. Z-score: klouzavé okno 5 min, mez 4 odchylky, stejné zpoždění hlášení.
- Okno do sítě jen z 60 záznamů po sobě (rozestup 1 s) bez doplněných hodnot, jinak „Sbírám data“.
- Ladění jen na vývojových datech (seedy 501 zdravý provoz, 502 síla 50 až 100 %, 505 plná síla), po jednom kroku, výsledky v tabulce v README.
- Závěrečný test jednou na nových seedech: 606 zdravý provoz, 707 síla 50 až 100 %, 808 plná síla (generátor má volbu `--fault-severity`). Seedy 202, 303 a 404 z první verze už se k rozhodování použily. Výsledky zvlášť za běhu a na stojícím stroji, s počty. Zachycení = hlášení začne během poruchy (u špičky do 60 s po konci). Zvlášť se vykazují poruchy ohlášené až po opravě a hlášení, která do 15 min po opravě jen doznívají.

### Hotovo, když

- [x] „Naučit“ projde celé z webu a po restartu se model načte
- [x] test vypíše výsledky sítě i z-score a jsou zapsané v README
- [x] test ověřuje, že se do služby neposílají tagy ze `Simulation`

## 5. Blok 4: stránka Anomálie

- **Stav:** „Normální provoz“, „Anomálie“ nebo stav detektoru
- **Skóre anomálie v čase** s vyznačenou hranicí, 30 minut
- **Skutečnost a očekávání:** u každé veličiny naměřená a složená hodnota
- **Co se nejvíc liší:** podíl veličin na odchylce
- **Seznam anomálií:** začátek, trvání, hlavní veličina a při testu i to, jestli porucha opravdu běžela a jaká
- **Srovnání se z-score:** kdy hlásil on a kdy síť

Podíl veličin je nápověda, kde hledat, ne diagnóza. Text na stránce to nesmí přehánět.

Seznam anomálií a skutečné začátky poruch ukládá backend do souboru v `data/`. Databáze není.

Upřesnění (rozhodnuto při stavbě bloku 4):

- Stránky Stroj a Anomálie se přepínají záložkami v hlavičce (`/#/stroj`, `/#/anomalie`), bez Vue Routeru. Každou jde otevřít v samostatném okně.
- Graf skóre má logaritmickou osu (výchozí 0,1 až 10, rozšíří se nahoru), hranici 1 jako přerušovanou čáru a podbarvené úseky s hlášením. Pod ním je časová osa: Síť, Z-score a Porucha (skutečnost ze simulátoru, detektor ji nevidí).
- U každé veličiny je v jednom grafu naměřená hodnota a odhad sítě (ze zakrývání).
- Popis odchylky je věta o tom, čeho se týká (např. „vibrace jsou vyšší, než odpovídá otáčkám“, „teplota přestala kolísat“), ne určení poruchy.
- Seznam anomálií je v `data/anomaly-log.json` spolu se skutečnými poruchami. Výsledek hlášení: opravdová porucha (se zpožděním), až po opravě, doznívání po opravě, planý poplach (stejná pravidla jako test).
- Srovnání se z-score: hlášení podle výsledku, zachycené poruchy „x z n“, medián zpoždění. Porucha, která ještě běží a detektor ji nehlásí, se do „x z n“ započítá až 60 s po svém konci, nebo hned, jak ji detektor zachytí. Porucha, která začne během už běžícího hlášení, je překrytá a do úspěšnosti se nepočítá.
- Přepínač „Ukázat skutečnou poruchu“ (výchozí zapnuto, pamatuje si ho každé okno zvlášť) skryje řádek Porucha, sloupec Výsledek a panel srovnání.
- Tlačítko „Nová ukázka“ s potvrzením vyčistí seznam anomálií, srovnání i grafy detektoru. Starý soubor se nemaže, přejmenuje se na `anomaly-log-RRRRMMDD-HHMMSS.json`. Naučený model zůstává.

### Hotovo, když

- [ ] stránky Stroj a Anomálie jdou otevřít vedle sebe ve dvou oknech
- [ ] celá ukázka proběhne od „Naučit“ přes vyvolání poruchy po její nález
- [ ] README popisuje spuštění a scénář předvedení na 5 minut

## 6. Co v první verzi není

- FFT a určení, která součást je vadná (kmitání se ale posílá celé, půjde to doplnit)
- databáze a dlouhá historie
- přihlašování a provoz mimo localhost
- vysvětlování anomálií přes Claude
- napojení na skutečný stroj
