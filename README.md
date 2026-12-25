# AnomalyDetector

A demo: a simulator of a pump with a motor, a neural network trained on its normal operation, and a web that shows anomalies. The specification is in [SPEC.md](SPEC.md).

## Block 1: simulator (`simulator/`)

Installation (once):

```powershell
cd simulator
npm install
```

| Command | What it does |
| --- | --- |
| `npm start` | OPC UA server at `opc.tcp://localhost:4860/UA/PumpSimulator`, new values every second |
| `npm test` | tests of the model, RMS, the generator and the OPC UA server (about 1 minute) |
| `npm run overview` | overview of the values at several speeds and for each fault |
| `npm run generate` | 8 h of operation without faults to `data/pump_seed1_8h.csv` |

Generator options: `npm run generate -- --hours 8 --seed 1 --faults --out ..\data\file.csv`. The option `--faults` turns on the "random" fault mode and adds the columns `fault_type, fault_level`.

Environment variables of the server: `PORT` (default 4860) and `SEED` (default 1). State after start: machine stopped, speed setpoint 1500, program off, faults "none", severity 100 %, speedup 1.

Code:

- `src/model/` is the machine model without OPC UA: `pump.js` (physics, measurement, tag writes), `program.js`, `faults.js`, `vibration.js`, `random.js`
- `src/server.js` is the OPC UA server
- `src/dataset.js` and `src/generate.js` handle accelerated generation
- `../shared/signal.js` computes RMS, shared by the generator and the backend

## Block 2: backend and the Machine page (`backend/`, `web/`)

Installation (once):

```powershell
cd backend
npm install
cd ..\web
npm install
```

Start in three PowerShell windows:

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

Machine page: http://localhost:5180

| Part | Port | Environment variables |
| --- | --- | --- |
| backend | 3100 | `PORT`, `OPCUA_URL` (default `opc.tcp://localhost:4860/UA/PumpSimulator`), `ALLOWED_ORIGINS` (default `http://localhost:5180,http://127.0.0.1:5180`) |
| web | 5180 | `PORT`, `BACKEND_URL` (default `http://127.0.0.1:3100`) |

`npm test` in `backend/` runs the tests: crest factor, history, assembling records by source time, command checks and the whole chain simulator → backend → WebSocket (60 steps = 60 records, commands, simulator restart).

Code:

- `backend/src/opcuaSource.js` is the OPC UA client with reconnection
- `backend/src/assembler.js` assembles values into records by source time
- `backend/src/history.js` keeps 30 minutes of history
- `backend/src/commands.js` checks commands
- `backend/src/server.js` serves the WebSocket `/ws` and the state at `/api/health`
- `web/src/composables/useMachine.js` is the connection to the backend
- `web/src/styles/theme.css` holds all colours including the charts

## Block 3: neural network (`ml/`)

Python 3.13 (installed by `uv` for this project only), PyTorch 2.15 on the CPU only, FastAPI. The service listens only on `127.0.0.1:8100`.

Installation (once):

```powershell
cd ml
uv sync
```

Starting the service (a fourth PowerShell window, next to the simulator, backend and web):

```powershell
cd ml
uv run python -m anomaly.service
```

| Command (in `ml/`) | What it does |
| --- | --- |
| `uv run python -m anomaly.service` | detection service: `/status`, `/train`, `/score`, `/reset` |
| `uv run python -m anomaly.evaluate` | final test of the trained model (seeds 606, 707, 808, about 1 min) |
| `uv run python -m anomaly.evaluate --set dev` | evaluation on development data (seeds 501, 502, 505) |
| `uv run python -m anomaly.tuning first step1 ...` | step-by-step tuning on development data, table in `data/dev/tuning.json` |
| `uv run python -m anomaly.train --csv ..\data\training\train_seed101_24h.csv` | training from the command line (otherwise the Learn button) |
| `uv run pytest` | tests of the Python part |

The backend connects to the service at `http://127.0.0.1:8100` (variable `ML_URL`). The model, configuration, normalisation and limits are in `data/model/` and are loaded after a service restart.

### How the detector works (current version)

- **Input:** a 60 s window of five quantities (speed, pressure, current, temperature, RMS). Pressure, current and RMS are converted to `log(x + c)`, where c is above the sensor noise: 0.1 bar, 0.5 A and 0.1 mm/s. Normalisation is computed from the training part: the mean is subtracted from the value and the result is divided by the standard deviation.
- **Masking:** the network (300 + 5 → 128 → 32 → 8 → 32 → 128 → 300) gets a window in which one quantity is hidden, plus the information which one it is. It has to work out the hidden quantity from the others.
  - In monitoring each of the five quantities is hidden in turn and the estimate is compared with the measurement.
  - For temperature the first 15 s of the window stay visible, because temperature depends on a longer past.
  - Thanks to masking the network cannot "copy" the measured value.
- **Fluctuation** (log of the standard deviation of differences over the last 15 s) does not go to the network. It is compared directly with the healthy range: from the smallest to the largest value of the held-out part, with a margin of 1.5× on both sides.
- **Limits:** separate for each quantity and separate for steady operation and for speed change. The regime is determined only from the measured speed in the window (a difference max − min above 50 rpm means a change).
  - The limit is the 99.9th percentile of the deviation on the held-out part × safety margin 3. The margin was set on healthy development data.
  - **The score** is the largest ratio of a deviation to its limit, so the limit is 1. The shares of quantities are computed from the same ratios.
- **Training data:** 24 h of healthy operation with seed 101, that is 48 blocks of 30 min. Every 4th block goes to the limits. Both parts contain a stop, a run-up, all speed bands and a steady run at 1800 rpm. Training has 40 passes with a fixed seed 42 and takes about 40 s, the whole "Learn" including generation about a minute.
- **The alarm** starts after 3 s above the limit and ends after 10 s below it.
- **Z-score for comparison** computes the mean and deviation over the last 5 min. It reports when a value is more than 4 deviations away, with the same alarm delay.

### Tuning on development data (seeds 501, 502, 505)

Tuning went one step at a time. Training was always on seed 101, the test seeds were not used for tuning. The columns with seed 505 are faults at full severity and count only faults caught **during the fault**, with the median delay in brackets.

| step | false/h (501) | sensor spike | bearing wear | clogged intake | frozen sensor | severity 50–100 % (502) |
| --- | --- | --- | --- | --- | --- | --- |
| first version | 0.25 | 8 of 8 (2 s) | 0 of 13 | 1 of 8 (480 s) | 10 of 16 (34 s) | 19 of 41 |
| 1: separate fluctuation check (range 0.05th–99.95th percentile) | 1.75 | 8 of 8 (2 s) | 0 of 13 | 3 of 8 (135 s) | 16 of 16 (13 s) | 25 of 41 |
| 1b: wider fluctuation range (min–max, margin 1.5×) | 0.25 | 8 of 8 (2 s) | 0 of 13 | 2 of 8 (112 s) | 16 of 16 (14 s) | 23 of 41 |
| 2: masking | 0.25 | 8 of 8 (2 s) | 0 of 13 | 2 of 8 (113 s) | 16 of 16 (14 s) | 23 of 41 |
| 3: limits per quantity and regime | 0.75 | 8 of 8 (2 s) | 11 of 13 (26 s) | 6 of 8 (26 s) | 16 of 16 (14 s) | 36 of 41 |
| 4: 24 h of training data | 1.63 | 8 of 8 (2 s) | 13 of 13 (19 s) | 5 of 8 (16 s) | 16 of 16 (14 s) | 39 of 41 |
| 4 + limit margin 2× | 0.38 | 8 of 8 (2 s) | 13 of 13 (23 s) | 5 of 8 (21 s) | 16 of 16 (14 s) | 39 of 41 |
| **4 + limit margin 3× (chosen)** | **0.00** | 8 of 8 (2 s) | 13 of 13 (26 s) | 6 of 8 (26 s) | 16 of 16 (14 s) | 38 of 41 |

What each step brought:

- **Step 1** solved the frozen sensor. The narrow range caused false alarms, though, because the fluctuation estimated from 14 differences sometimes strays by itself. Step 1b widened the range.
- **Step 2** alone did not change the result, but for faults the estimated values deviated 20 to 40× more than for healthy data. They were held back only by the common limit, which was dominated by machine stops.
- **Step 3** released that: bearing wear and clogged intake started to be reported during the fault.
- **Step 4** improved detection, but with more data the limits were too tight. The 3× margin was set on healthy development data.
- In the chosen version, the following are missed on seed 505:
  - 2 clogged intakes **on a stopped machine**: without flow they cannot be recognised,
  - 0 bearings, but in step 3 two bearings were missed at low speed (345 and 456–689 rpm).

### How much masking brings (measured additionally on development data)

I trained the chosen configuration (24 h of data, separate fluctuation check, limits per quantity and regime, margin 3×) once more with a plain autoencoder without masking. Everything else is the same. The chosen version was not changed based on this.

| | false/h (501) | bearing 505 | intake 505 | bearing 502 | intake 502 | spike and frozen sensor | total 502 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| with masking (chosen) | 0.00 | 13 of 13 (26 s) | 6 of 8 (26 s) | 10 of 12 (45 s) | 5 of 6 (45 s) | same | 38 of 41 |
| without masking | 0.13 | 11 of 13 (47 s) | 6 of 8 (56 s) | 6 of 12 (62 s) | 4 of 6 (91 s) | same | 33 of 41 |

Results:

- Masking helps with faults that change the **relation between quantities** (bearing: higher RMS at the same speed, intake: lower pressure at the same speed).
  - It catches more bearings, mainly at a severity of 50 to 100 %: 10 versus 6 of 12.
  - The delay is roughly half.
- Both variants catch the spike and the frozen sensor equally, because these are watched by the fluctuation check outside the network.
- Without masking there is 1 false alarm in 8 h on development data.

### Final test (seeds 606, 707, 808, run once)

We had already seen seeds 202, 303 and 404 from the first version and made decisions based on them, so the final test uses new seeds. The model of the current version was trained with the Learn button. The first version was trained on the same seed 101 for comparison and evaluated on the same data. The counts are faults caught **during the fault**, in brackets how many more were reported only after repair.

**False alarms, healthy operation (seed 606, 8 h):**

| | false alarms | per hour |
| --- | --- | --- |
| current version | 0 | **0.00** |
| first version | 2 | 0.25 |
| z-score | 24 | 3.01 |

**Faults at full severity (seed 808, 8 h):**

| fault | current version, running | current version, stopped | first version, running | first version, stopped | z-score, running | z-score, stopped |
| --- | --- | --- | --- | --- | --- | --- |
| sensor spike | 7 of 7 (2 s) | 2 of 2 | 7 of 7 | 2 of 2 | 4 of 7 | 0 of 2 |
| bearing wear | **9 of 9** (28 s) | 1 of 1 | 1 of 9 (+8 after repair) | 1 of 1 | 8 of 9 (21 s) | 1 of 1 |
| clogged intake | **6 of 6** (28 s) | 1 of 2 | 0 of 6 (+4 after repair) | 0 of 2 (+1) | 4 of 6 (+1) | 1 of 2 |
| frozen sensor | **12 of 12** (14 s) | 3 of 3 | 6 of 12 (+2) | 3 of 3 | 5 of 12 (+6) | 0 of 3 (+2) |

**Faults with a severity of 50 to 100 % (seed 707, 8 h):**

| fault | current version, running | current version, stopped | first version, running | z-score, running |
| --- | --- | --- | --- | --- |
| sensor spike | 16 of 16 (2 s) | 1 of 1 | 16 of 16 | 9 of 16 |
| bearing wear | 12 of 12 (46 s) | 1 of 1 | 0 of 12 (+8 after repair) | 9 of 12 (+1) |
| clogged intake | 9 of 10 (53 s) | – | 0 of 10 (+8 after repair) | 5 of 10 (+4) |
| frozen sensor | 7 of 7 (15 s) | 2 of 2 | 6 of 7 (+1) | 3 of 7 (+3) |

Alarms that only linger after a repair: current version 3 and 0 (seeds 707, 808), first version 2 and 1, z-score 18 and 18. On data with faults the current version had 0 false alarms, z-score 1.

**The goal from the specification is met on new data.** All four faults at full severity on a running machine are caught during the fault (34 of 34) and there are 0 false alarms per hour. The only missed fault at full severity is a clogged intake on a stopped machine (1 of 2), which cannot be recognised without flow.

Limitations:

- Bearing wear at low speed (below ~700 rpm) gives a weak signal. On development data, 2 such bearings were missed in step 3.
- On healthy development data the worst false alarm before the margin had a ratio of 2.75. The 3× margin thus leaves only about 10 % of headroom.
- A cold start straight to a high speed is close to the limit or over it. Measured with the saved model on a healthy machine at 22 °C, 10 starts (seeds 2001–2010) for each speed:
  - to 1500 rpm the score peaks at 0.92 to 0.94 within 3 s, without an alarm,
  - to 1800 rpm it peaks at 1.05 to 1.07 and all 10 starts cause a false alarm,
  - starts to 600 and 1000 rpm stay at 0.89 or below.

## Block 4: Anomalies page

The **Machine** and **Anomalies** pages are switched with tabs in the header. Each can be opened in its own window: http://localhost:5180/#/machine and http://localhost:5180/#/anomalies.

What is on the Anomalies page:

- **State** shows "Normal operation", "Anomaly" (since when, score) or the state of the detector (Not trained, Training, Collecting data, Error). For an anomaly there is a sentence about what the deviation concerns.
- **Anomaly score, 30 minutes** has a logarithmic axis and the limit 1 as a dashed line. Periods with an alarm are shaded red.
- Below the score is a **timeline**: when the detector raised an alarm, when z-score did and when a fault was really running. The actual fault comes from the simulator and serves only for evaluation, the detector does not see it.
- **Measured and estimated:** for each quantity the measured value (solid line) and the estimate by the detector, which does not see the given quantity (dashed line).
- **What differs most** shows the share of quantities in the deviation. It is a hint where to look, not an identification of the fault. The sentence describing the deviation, such as "vibration is higher than expected for the speed" or "temperature stopped fluctuating", is in the State panel and in the anomaly list.
- **Anomaly list** contains the start, duration, main quantity, description and outcome. The outcome is one of these:
  - real fault (with the delay),
  - after repair,
  - lingering after repair,
  - false alarm.
- **Comparison with z-score** shows for both detectors:
  - alarms by outcome,
  - faults caught "x of n": a running fault counts once the detector catches it, or 60 s after its end,
  - median delay,
  - covered faults, which are not counted in the success rate.
- **Show actual fault** is a switch, on by default. When off, it hides the Fault row, the Outcome column and the comparison panel, for example when the audience is guessing.
- **New demo** (with a confirmation) clears the list, the comparison and the detector charts. The old list stays in `data/anomaly-log-YYYYMMDD-HHMMSS.json`. The trained model stays.

The list of anomalies and actual faults is in `data/anomaly-log.json` and survives a backend restart.

## Starting the whole demo

Installation (once):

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

### With one command

In the project root:

```powershell
.\start.ps1
```

The script:

1. checks that ports 4860, 8100, 3100 and 5180 are free and the dependencies installed,
2. starts the simulator, detection service, backend and web, each in its own window titled "AnomalyDetector: …",
3. waits until all parts are ready and prints the state of the detector,
4. opens the Machine and Anomalies pages in the browser. Each tab can be dragged into its own window.

If a port is taken, the script says which program holds it, and neither starts nor ends anything. It does not open the browser with the option `.\start.ps1 -NoBrowser`. To stop: close the four "AnomalyDetector" windows.

If PowerShell refuses to run the script because of the execution policy, use `powershell -ExecutionPolicy Bypass -File .\start.ps1`.

### Manually

Each command in its own PowerShell window:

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

Then open http://localhost:5180/#/machine and http://localhost:5180/#/anomalies in two windows side by side.

## 5-minute demo scenario

**Preparation before the audience arrives (about 2 minutes):**

1. Start all four parts with `.\start.ps1` (see Starting the whole demo).
2. Open two windows side by side: **Machine** (`/#/machine`) on the left, **Anomalies** (`/#/anomalies`) on the right.
3. On the Anomalies page click **New demo**, so that the list is empty.
4. If the model is not trained yet, click **Learn** on the Machine page (about 1 minute). Training can also be shown live, see 0:30.
5. On the Machine page set the **speed setpoint to 1500**, click **Set** and then **Turn on**. A fixed speed is safer for the demo than the operating program, which may stop the machine right during a fault.
6. In Faults choose **Manual** and set the **speedup to 10000**. Bearing wear then develops fully in 2 minutes instead of 14 days.

| time | where | what to do and say |
| --- | --- | --- |
| 0:00 | Machine | Every second the pump simulator sends speed, pressure, current, temperature and 2048 vibration samples. The charts show the last 30 minutes. |
| 0:30 | Machine | **Learn** (if training live). 24 h of healthy operation are generated and the network learns from them how the quantities relate to each other. Faults are locked during training. It takes about a minute. |
| 1:30 | Anomalies | **Normal operation**, score around 0.3, deep below the limit 1. In the charts "Measured and estimated" the estimate follows the measurement. The network works out each quantity from the others, without seeing the quantity itself. |
| 2:00 | Machine | **Bearing wear**. In ~45 s the score crosses the limit. State: **Anomaly** and the sentence "vibration is higher than expected for the speed". In the RMS chart the measurement moves away from the estimate. |
| 3:00 | Machine | **Repair**. The alarm lingers for about a minute, because the fault is still in the 60 s window. In the list: "real fault: bearing wear, delay ~45 s". |
| 3:30 | Machine | Wait for **Normal operation** on the Anomalies page, then **Frozen sensor**. After about 15 s: "temperature stopped fluctuating". The timeline shows that z-score does not recognise the frozen sensor. |
| 4:15 | Machine | **Repair**. Then show the **Comparison with z-score**: how many faults the network caught and how many z-score did, false alarms, delays. |
| 4:45 | Anomalies | Turn off **Show actual fault**. The truth from the simulator disappears, so the page looks as it would for a real machine, where we do not know the truth in advance. |

If there is time left, show a **Clogged intake**: the alarm comes within a few seconds, with the sentences "vibration is higher than expected for the speed" and "pressure is lower than expected for the speed". A **Sensor spike** is reported in 2 to 3 s.

Tips:

- Trigger another fault only once the Anomalies page shows **Normal operation**. Otherwise the previous alarm covers it and it is not counted in the success rate.
- The description of the deviation says how the data differs from the learned normal, not what the fault is.
- Between demos **New demo** is enough. The old list stays saved in `data/`.

This scenario was run completely in the browser. The machine ran at 1500 rpm, the speedup was 10000. Results:

| fault | anomaly reported after | description on the page | outcome in the list |
| --- | --- | --- | --- |
| sensor spike | 2 to 3 s | temperature is jumping unusually | real fault, delay 2 s |
| bearing wear | ~44 s | vibration is higher than expected for the speed | real fault, delay 42 s |
| clogged intake | 2 to 3 s | vibration is higher than expected for the speed; pressure is lower than expected for the speed | real fault, delay 2 s |
| frozen sensor | ~16 s | temperature stopped fluctuating | real fault, delay 15 s |

Comparison:

- **detector:** 4 alarms, 4 real faults, 0 false, 4 of 4 caught,
- **z-score:** 1 alarm (a false alarm during the machine run-up), 0 of 3 caught, 1 fault covered.
