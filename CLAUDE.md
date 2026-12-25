# AnomalyDetector

Ukázková aplikace: simulátor čerpadla s motorem, neuronová síť naučená na jeho normální provoz a web, který ukáže anomálie.

Celé zadání je v @ZADANI.md. Přečti si ho před první prací na každém bloku.

## Jak pracujeme

- Bloky stavíme postupně: 1 simulátor, 2 stránka Stroj, 3 neuronová síť, 4 stránka Anomálie.
- Na začátku bloku stručně popiš, co uděláš, a počkej na souhlas. Teprve pak piš kód.
- Na konci bloku ověř podmínky z části „Hotovo, když“, napiš, jak si to Tomik vyzkouší, a **zastav se**. Další blok začni, až řekne.
- Nepřidávej funkce, které v zadání nejsou. Když ti něco chybí nebo si zadání odporuje, zeptej se.
- Když se rozhodnutí změní, uprav i ZADANI.md.
- Výsledky testů piš tak, jak dopadly, i když cíl nevyšel.

## Komunikace

- Česky, stručně, bez zbytečného žargonu.
- Názvy datových typů a pojmů z programování nech anglicky (dict, list, string, array).
- Při vysvětlování nepoužívej přirovnání k průmyslové automatizaci (PLC, SCADA, Modbus).
- Tomik umí dobře JavaScript a Vue, Python na základní úrovni. Python část proto komentuj podrobněji.

## Prostředí

- Windows, PowerShell 5.1. Příkazy neřetěz přes `&&`, piš je na samostatné řádky.
- Node.js: npm, ES modules, JavaScript bez TypeScriptu.
- Python: správce balíčků `uv`, ne pip.
- Vue 3, `<script setup>`, Vite, vlastní CSS bez UI knihovny. Knihovna na grafy je v pořádku.
- Všechno běží na localhostu.

| Část | Složka | Port |
| --- | --- | --- |
| Simulátor (OPC UA) | `simulator/` | 4860 |
| Backend | `backend/` | 3100 |
| Web (vývoj) | `web/` | 5180 |
| Neuronová síť | `ml/` | 8100 |
| Sdílený kód (JS) | `shared/` | |

`shared/` obsahuje kód, který musí být v simulátoru i backendu stejný (výpočet RMS). Importuje se relativní cestou.

Porty jdou změnit proměnnou prostředí. Na počítači běží i starší OPC UA simulátor z jiného projektu. Je mimo tuto složku, neměň ho.

## Pravidla kódu

- Názvy v kódu anglicky, texty na webu a komentáře česky.
- Model stroje je oddělený od OPC UA, aby šel testovat a spouštět zrychleně.
- Náhoda v simulátoru jde nastavit přes seed, aby šly výsledky zopakovat.
- `data/`, `node_modules/` a `.venv/` nepatří do gitu.

## Git

- Remote `origin`: `https://github.com/controltech-glabazna/AnomalyDetector.git`.
- Commit a push až po dokončení bloku a jen když to Tomik potvrdí.
- Před pushem zkontrolovat, že se neposílá `data/`, `node_modules/`, `.venv/` ani hesla a klíče.

## Nejdůležitější pravidlo projektu

Detektor nikdy nesmí dostat tagy ze složky `Simulation` (typ, síla a průběh poruchy). Slouží jen k ovládání a k vyhodnocení, jestli detektor poruchu poznal.
