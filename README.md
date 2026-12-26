# AnomalyDetector

A demo: a simulator of a pump with a motor, a detector trained on its normal operation (a neural network or gradient boosting), and a web that shows anomalies. The specification is in [SPEC.md](SPEC.md).

How the application works (PDF): [English](<docs/AnomalyDetector - How it works.pdf>) | [Czech](<docs/AnomalyDetector - How it works (Czech).pdf>)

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
| `npm run generate:starts -- --seeds 2101,2102 --out ..\data\folder` | single healthy cold and warm starts for the test (block 7), each in its own file |

Generator options: `npm run generate -- --hours 8 --seed 1 --faults --out ..\data\file.csv`. The option `--faults` turns on the "random" fault mode and adds the columns `fault_type, fault_level`. The option `--starts 24` adds 24 h of healthy starts after the program (training data, block 7).

Environment variables of the server: `PORT` (default 4860) and `SEED` (default 1). State after start: machine stopped, speed setpoint 1500, program off, faults "none", severity 100 %, speedup 1.

Code:

- `src/model/` is the machine model without OPC UA: `pump.js` (physics, measurement, tag writes), `program.js`, `faults.js`, `vibration.js`, `random.js`
- `src/server.js` is the OPC UA server
- `src/dataset.js` and `src/generate.js` handle accelerated generation
- `src/starts.js` and `src/generateStarts.js` handle healthy starts for the training and the test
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
| `uv run python -m anomaly.evaluate` | final test of both algorithms (block 7, seeds 1212, 1313, 1414 and the starts, a few minutes) |
| `uv run python -m anomaly.evaluate --set block6` | final test of block 6 (seeds 909, 1010, 1111) |
| `uv run python -m anomaly.evaluate --set block3 --algorithm autoencoder` | final test of block 3 (seeds 606, 707, 808) |
| `uv run python -m anomaly.evaluate --set dev` | evaluation on development data (seeds 501, 502, 505 and starts), `--set dev2` on seeds 506, 507, 508 |
| `uv run python -m anomaly.tuning first step1 ...` | step-by-step tuning on development data, table in `data/dev/tuning.json` |
| `uv run python -m anomaly.tuning_boosting` | tuning of gradient boosting on development data (about 1 min), table in `data/dev/tuning_boosting.json` |
| `uv run python -m anomaly.train --csv ..\data\training\train_seed101_24h_starts24h.csv` | training of the autoencoder from the command line (otherwise the Learn button), `--algorithm gradient-boosting` trains the other algorithm |
| `uv run pytest` | tests of the Python part |

The backend connects to the service at `http://127.0.0.1:8100` (variable `ML_URL`). The model, configuration, normalisation and limits are in `data/model/autoencoder/` (gradient boosting has its own folder, see block 6) and are loaded after a service restart.

### How the detector works (current version)

- **Input:** a 60 s window of five quantities (speed, pressure, current, temperature, RMS). Pressure, current and RMS are converted to `log(x + c)`, where c is above the sensor noise: 0.1 bar, 0.5 A and 0.1 mm/s. Normalisation is computed from the training part: the mean is subtracted from the value and the result is divided by the standard deviation.
- **Masking:** the network (300 + 5 → 128 → 32 → 8 → 32 → 128 → 300) gets a window in which one quantity is hidden, plus the information which one it is. It has to work out the hidden quantity from the others.
  - In monitoring each of the five quantities is hidden in turn and the estimate is compared with the measurement.
  - For temperature the first 15 s of the window stay visible, because temperature depends on a longer past.
  - Thanks to masking the network cannot "copy" the measured value.
- **Fluctuation** (log of the standard deviation of differences over the last 15 s) does not go to the network. It is compared directly with the healthy range: from the smallest to the largest value of the held-out part, with a margin of 1.5× on both sides.
- **Limits:** separate for each quantity and separate for steady operation and for speed change. The regime is determined only from the measured speed in the window (a difference max − min above 50 rpm means a change).
  - The limit is the 99.9th percentile of the deviation on the held-out part × safety margin 2.5 (3 until block 7, see there). The margin was set on development data.
  - **The score** is the largest ratio of a deviation to its limit, so the limit is 1. The shares of quantities are computed from the same ratios.
- **Training data:** 24 h of healthy operation and, since block 7, 24 h of healthy starts, all with seed 101, that is 96 blocks of 30 min. Every 4th block goes to the limits. Both parts contain a stop, a run-up, all speed bands, a steady run at 1800 rpm and cold and hot starts. Training has 40 passes with a fixed seed 42 and takes about 80 s, the whole "Learn" including generation about 2 minutes.
- **The alarm** starts after 3 s above the limit and ends after 10 s below it.
- **Z-score for comparison** computes the mean and deviation over the last 5 min. It reports when a value is more than 4 deviations away, with the same alarm delay.

### Tuning on development data (seeds 501, 502, 505)

The numbers from here to the end of block 3 are from the time of block 3: 24 h of training data without the series of starts and the test without a healthy twin.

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
- A start straight to 1700 rpm or more, and a start of a machine that is still hot, caused a false alarm. Fixed in block 7.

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

## Block 6: gradient boosting and the algorithm switch

In the **Detector** panel on the Machine page you choose which algorithm watches the machine: **Autoencoder** (block 3) or **Gradient boosting**. The Anomalies page shows the active one.

### How the two algorithms differ

- **The autoencoder** is one neural network. It looks at the whole last minute at once, one quantity is hidden from it and it works that quantity out from the others.
- **Gradient boosting** is five separate models, one per quantity. Each is made of 300 small decision trees, where every tree corrects a little of the error left by the previous ones. It estimates every second separately from a few prepared numbers.
- For temperature, gradient boosting looks at the load over the last 15 minutes. The autoencoder sees only one minute, so it gets the first 15 s of the measured temperature instead.
- Everything else is the same: training data, limits per quantity and regime, the fluctuation check, the score, the alarm delay. The fluctuation check, not the model, is what finds a sensor spike and a frozen sensor, so both algorithms find them equally.

### Inputs of the five models

| model of | inputs |
| --- | --- |
| speed | pressure and current: now and the average over 10 s |
| pressure | speed, current and RMS: now and the average over 10 s; change of speed over 10 s |
| current | speed, pressure and RMS: now and the average over 10 s; change of speed over 10 s |
| RMS | speed, pressure and current: now and the average over 10 s; change of speed over 10 s |
| temperature | speed, pressure, current and RMS: now and the average over 10 s; change of speed over 10 s; average speed and average squared current over 1, 5 and 15 min |

- No model gets the quantity it estimates, not even its past. That quantity is removed before the inputs are computed, and an input that would need it ends with an error. Tests verify it.
- The speed model does not get RMS. With it, a worn bearing was often described as a wrong speed (7 of 24 bearings on development data were not described by vibration first, without it 2 of 24).
- **Main quantity:** the quantity with the largest ratio to its limit, but speed only when it is over the limit alone. The speed model works from pressure and current, so a clogged intake makes the speed look wrong too. The rule changes only the main quantity and the order of the sentences, not the score, the alarms or the shares. "What differs most" can therefore still show Speed at the top.

Main quantity on development data (seeds 502 and 505, faults caught during the fault):

| | bearing wear | clogged intake |
| --- | --- | --- |
| gradient boosting, by ratio only | vibration 22, temperature 1, pressure 1 | speed 9, vibration 2 |
| **gradient boosting, with the rule** | vibration 22, temperature 1, pressure 1 | **vibration 11** |
| autoencoder | vibration 22, temperature 1 | vibration 10, pressure 1 |

### History and the temperature countdown

- The backend sends gradient boosting the uninterrupted history, from 60 s up to 15 min 59 s. The temperature model needs 15 minutes back and its deviation is averaged over 60 s.
- Monitoring starts after 60 s as with the autoencoder. Until 15 min 59 s, only the temperature estimate is left out of the score. The web shows "Temperature estimate available in N min". The fluctuation check of temperature works from the start, so a spike and a frozen sensor are found right away.
- A data outage, a filled-in record or a backend restart starts the countdown again. Switching, Learn and New demo do not. In a 16-minute run, 0 of 954 records were filled in.

### Learn and saved models

- Learn trains only the chosen algorithm. How long it takes is in block 7. The switch is locked during training.
- The models are in `data/model/autoencoder/` and `data/model/gradient-boosting/`. A model saved directly in `data/model/` by an earlier version is moved to the autoencoder folder.
- The choice is saved in `data/detector-settings.json`, so it is the same in all windows and survives a restart.
- The limit of temperature is set from four splits of the training data, each quarter held out in turn. After 15 minutes of history are taken off, a single held-out quarter contained no cold start.

### Tuning on development data (seeds 501, 502, 505)

The numbers in this table and in the final test below are from the time of block 6, before the changes of block 7.

The safety margin of the limits is the smallest one without a false alarm on healthy data (501). The columns are the same as in block 3.

| temperature as an input of the other models | margin | false/h (501) | sensor spike | bearing wear | clogged intake | frozen sensor | severity 50–100 % (502) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| no | 1× | 2.25 | 8 of 8 (2 s) | 12 of 13 (18 s) | 4 of 8 (15 s) | 12 of 16 (14 s) | 36 of 41 |
| no | 1.5× | 0.63 | 8 of 8 (2 s) | 12 of 13 (19 s) | 4 of 8 (17 s) | 12 of 16 (14 s) | 37 of 41 |
| no | 2× | 0.13 | 8 of 8 (2 s) | 12 of 13 (21 s) | 5 of 8 (19 s) | 14 of 16 (14 s) | 38 of 41 |
| **no (chosen)** | **3×** | **0.00** | 8 of 8 (2 s) | 13 of 13 (24 s) | 6 of 8 (22 s) | 14 of 16 (14 s) | 39 of 41 |
| no | 4× | 0.00 | 8 of 8 (2 s) | 13 of 13 (25 s) | 6 of 8 (24 s) | 15 of 16 (14 s) | 39 of 41 |
| yes | 1× | 2.38 | 8 of 8 (2 s) | 12 of 13 (19 s) | 4 of 8 (16 s) | 12 of 16 (14 s) | 34 of 41 |
| yes | 1.5× | 0.75 | 8 of 8 (2 s) | 12 of 13 (21 s) | 4 of 8 (18 s) | 13 of 16 (14 s) | 38 of 41 |
| yes | 2× | 0.13 | 8 of 8 (2 s) | 12 of 13 (22 s) | 5 of 8 (19 s) | 14 of 16 (14 s) | 39 of 41 |
| yes | 3× | 0.00 | 8 of 8 (2 s) | 13 of 13 (25 s) | 6 of 8 (23 s) | 15 of 16 (14 s) | 39 of 41 |
| yes | 4× | 0.00 | 8 of 8 (2 s) | 13 of 13 (26 s) | 6 of 8 (25 s) | 15 of 16 (14 s) | 39 of 41 |

Temperature as an input brought nothing: the results are nearly the same and the error on held-out data is slightly larger (current 0.042 versus 0.034). The variant without it was chosen, because a temperature fault then cannot affect the other four estimates.

### Final test (seeds 909, 1010, 1111, run once)

> **Correction (block 7): the original numbers of false alarms were too low.** See "Recalculated with the healthy twin" below. The tables here are the original ones.

New seeds for both algorithms, 8 hours each, the rules of block 3. The models and limits were fixed before the test and were not changed after it.

**Healthy operation (seed 909):**

| | autoencoder | gradient boosting | z-score |
| --- | --- | --- | --- |
| false alarms | 1 | 2 | 26 |
| per hour | **0.13** | **0.25** | 3.26 |
| seconds of false alarm | 10 | 132 | 1356 |

**Faults at full severity (seed 1111), caught during the fault (median delay):**

| fault | autoencoder, running | gradient boosting, running | z-score, running | autoencoder, stopped | gradient boosting, stopped | z-score, stopped |
| --- | --- | --- | --- | --- | --- | --- |
| sensor spike | 6 of 6 (2 s) | 6 of 6 (2 s) | 3 of 6 (2 s) | 1 of 1 | 1 of 1 | 0 of 1 |
| bearing wear | 10 of 10 (29 s) | 10 of 10 (24 s) | 7 of 10 (26 s) | 2 of 2 | 1 of 2 (+1 after repair) | 1 of 2 |
| clogged intake | 10 of 10 (29 s) | 10 of 10 (26 s) | 5 of 10 (3 s) | 0 of 2 | 0 of 2 | 0 of 2 |
| frozen sensor | 9 of 9 (15 s) | 8 of 9 (15 s), 1 covered | 3 of 9 (169 s) | 3 of 3 | 3 of 3 | 2 of 3 |

**Faults with a severity of 50 to 100 % (seed 1010):**

| fault | autoencoder, running | gradient boosting, running | z-score, running | autoencoder, stopped | gradient boosting, stopped | z-score, stopped |
| --- | --- | --- | --- | --- | --- | --- |
| sensor spike | 15 of 15 (2 s) | 14 of 15 (2 s), 1 covered | 4 of 15 (2 s) | 2 of 2 | 2 of 2 | 0 of 2 |
| bearing wear | 3 of 3 (45 s) | 3 of 3 (38 s) | 2 of 3 (238 s) | 1 of 1 | 0 of 1 | 0 of 1 |
| clogged intake | 11 of 11 (34 s) | 11 of 11 (26 s) | 7 of 11 (5 s) | 0 of 4 | 0 of 4 | 0 of 4 |
| frozen sensor | 9 of 9 (15 s) | 9 of 9 (15 s) | 5 of 9 (152 s) | 3 of 3 | 3 of 3 | 1 of 3 |

**Together:**

| | autoencoder | gradient boosting | z-score |
| --- | --- | --- | --- |
| faults on a running machine | 73 of 73 | 71 of 73, the other 2 covered | 36 of 73 |
| faults on a stopped machine | 12 of 18 | 10 of 18 | 4 of 18 |
| longest delay, bearing wear / clogged intake (running) | 96 s / 363 s | 47 s / 35 s | 426 s / 198 s |
| training (without generating data) | 42 s | 11 s | – |
| evaluating one second | 2 ms | 29 ms | – |

"Covered" = the alarm from the previous fault was still on when the fault started.

**Recalculated with the healthy twin (block 7), the same models and the same data:**

| | autoencoder: original | recalculated | gradient boosting: original | recalculated | z-score: original | recalculated |
| --- | --- | --- | --- | --- | --- | --- |
| false alarms on healthy data (909) | 1 | 1 | 2 | 2 | 26 | 26 |
| alarms marked as lingering (1010 and 1111) | 4 | 0 | 3 | 0 | 32 | 0 |
| false alarms in the data with faults | 0 | 4 | 0 | 3 | 1 | 62 |
| **false alarms in 24 h without faults** | not measured | **6** | not measured | **6** | not measured | **92** |
| per hour | 0.13 (from 8 h) | 0.25 | 0.25 (from 8 h) | 0.25 | 3.26 (from 8 h) | 3.84 |
| faults caught, running | 73 of 73 | 73 of 73 | 71 of 73 | 71 of 73 | 36 of 73 | 20 of 73 |
| faults caught, stopped | 12 of 18 | 12 of 18 | 10 of 18 | 10 of 18 | 4 of 18 | 1 of 18 |

Why they differ:

- The original rule called every alarm within 15 min after a repair "lingering". The same operation without faults shows that **all of these alarms of both algorithms come on a healthy machine too**, mostly at a start or a speed change. They were false alarms.
- The original test counted false alarms per hour only on the 8 h of healthy data. The healthy twins add another 16 h, including false alarms that a running fault had covered.
- Many faults "caught" by z-score were alarms that it raises at that moment without a fault as well.
- The goal of at most one false alarm per hour was met even after the correction. The faults caught by the two algorithms did not change.

What the original test showed:

- Both algorithms meet the goal of at most one false alarm per hour. On a running machine neither missed a fault that it could have reported separately.
- Gradient boosting was a few seconds faster with bearing wear and clogged intake. The autoencoder caught two more bearings on a stopped machine.
- **A difference of one or two faults or false alarms proves nothing.** It is one test on 8 hours of each kind of data, other seeds could turn it around.
- A clogged intake on a stopped machine cannot be recognised without flow, by either algorithm.
- The three false alarms on healthy data: the autoencoder at a warm start (see the limitations), gradient boosting once in vibration during a slow slowdown around 350 rpm and once in current on a stopped machine.

### Limitations

The first two were fixed in block 7. The description stays as it was measured in block 6.

- **A start straight to 1700 rpm or more causes a false alarm with both algorithms.** Measured on a healthy machine with 10 seeds for each speed. The machine had been standing for 18 min at 22 °C:

  | start to | highest score | false alarms |
  | --- | --- | --- |
  | 600, 1000 rpm | 0.78 | 0 of 10 |
  | 1500 rpm | 0.96 | 0 of 10 |
  | 1550 rpm | 0.98 | 0 of 10 |
  | 1600 rpm | 1.00 | 0 of 10 |
  | 1650 rpm | 1.02 | 0 of 10, but the limit is crossed for a moment |
  | 1700, 1750, 1800 rpm | 1.04 to 1.09 | 10 of 10 |

  - The cause is the **fluctuation of pressure and vibration** in the first 2 s of the run-up. It jumps more than in the data the limits were set on. This check is shared, so it does not depend on the algorithm. Temperature is not the cause, with gradient boosting a warm start behaves the same.
  - Up to **1550 rpm** a cold start is safe. Up to 1600 rpm there was no alarm either, but no headroom is left.
  - **The final test does not reveal it.** The operating program does start to random speeds from 300 to 1800 rpm, but rarely this high: the highest start in the healthy data was 1580 rpm. The data with faults had two such starts (1704 and 1740 rpm) and both caused an alarm, with both algorithms. They came within 15 min after a repair, so the test counted them as lingering, not as false.
- **The autoencoder raises a false alarm at a warm start.** After 25 min at 1500 rpm, a 2-minute stop and a new start, it happened in 10 of 10 cases (score around 6, in temperature). Most likely it is because it sees only the last minute and does not know how long the machine ran before. The one false alarm in the final test is the same case. Gradient boosting had 0 of 10 in the same situation at 1500 and 1600 rpm.
- The 3× margin of gradient boosting was set on 8 hours of healthy data. On further healthy data (the cold starts above) it raised two false alarms outside the run-up: speed at a steady 1750 rpm and current on a stopped machine.
- Gradient boosting does not watch the value of temperature for the first 16 minutes after a start of the backend or an outage.

## Block 7: false alarms at starts

Goal: no false alarm at a cold or a warm start to 300–1800 rpm with either algorithm, without making fault detection worse. "Before" below means the models of block 6.

### Causes (measured on 184 healthy starts)

- **Start to 1700 rpm or more, both algorithms:** pressure and vibration fluctuate more in the first 2 s of the run-up than the healthy range allowed. The part of the data that sets the range contained only two starts, to 869 and 917 rpm.
- **Warm start, autoencoder:** the hottest start it had learned was at 38 °C. Starts of a machine at 45 °C and more to speeds up to 1500 rpm always caused an alarm, because the network expected a colder machine.
- **Start to 300 rpm, gradient boosting:** the alarm came about 62 s after the start. The window was already measured by the strict limit of steady operation, although its 10 s averages still contained the run-up.

### What changed

- **Training data:** after the 24 h of the operating program there are another **24 h of cold, warm and hot starts** (`simulator/src/starts.js`, 72 starts). In every 14 starts of each kind there is one to exactly 300 and one to exactly 1800 rpm. The operating program itself is unchanged, so older data can be generated again.
- **Split:** the training part and the part for the limits must both contain a cold and a hot start and a start to 300 and to 1800 rpm.
- **Gradient boosting:**
  - the regime (steady operation / speed change) is taken from the last **70 s** instead of 60 s. On its own this reduced the alarms at starts to 300 rpm from 19 to 1 of 28 and did not change the detection of faults;
  - at least **200 samples in a leaf** of a tree instead of 20. With 20, the estimate of current at a steady 300 rpm rested on a few random values and raised false alarms.
- **Autoencoder:** the safety margin of the limits is **2.5** instead of 3.
- Separate fluctuation ranges for speed change were tried too. They changed nothing, because the highest fluctuation already came from speed changes.

### The test with a healthy twin

- For each run with faults, the test generates the same run without faults: the same seed, speed, load and noise. **An alarm that the healthy twin raises too is false**, even when it comes during a fault or shortly after a repair. It neither catches a fault nor counts as lingering.
- False alarms per hour are counted on the healthy run and all the twins, together 24 h.
- New separate test of healthy starts: cold after 20 min of standing, warm after 30 min at 900, 1500 or 1800 rpm and a pause of 1, 2, 8 or 20 min.
- The web has no twin, because a live machine has none. "Lingering after repair" in the anomaly list is therefore only an estimate.

### Tuning on development data

Seeds 501, 502, 505 and new 506, 507 and 508 (48 h without faults including the twins, 40 h with faults) and the starts with seeds 2101 to 2104. Delays are medians on a running machine.

| | autoencoder before | **autoencoder** | gradient boosting before | **gradient boosting** |
| --- | --- | --- | --- | --- |
| healthy starts with a false alarm | 73 of 184 | **0 of 184** | 50 of 184 | **0 of 184** |
| false alarms in 48 h | 3 | 1 | 10 | 0 |
| sensor spike | 50 of 50 | 50 of 50 | 50 of 50 | 50 of 50 |
| bearing wear | 53 of 57 (32 s) | 53 of 57 (35 s) | 53 of 57 (28 s) | 54 of 57 (30 s) |
| clogged intake | 33 of 39 (33 s) | 33 of 39 (38 s) | 32 of 39 (27 s) | 33 of 39 (27 s) |
| frozen sensor | 70 of 71 | 71 of 71 | 69 of 71 | 70 of 71 |

The series of starts and both new settings were chosen from several attempts on this data, so these numbers look better than they would on new data. The final test below is the fair comparison.

### How much the training of the autoencoder depends on chance

The training starts from random weights given by a seed. Three trainings on the same data, 440 different healthy starts:

| seed of the training | margin | starts with a false alarm | false alarms in 48 h | bearing wear | median delay, bearing wear / clogged intake |
| --- | --- | --- | --- | --- | --- |
| **42 (used)** | **2.5** | 0 of 440 | 1 | 53 of 57 | 35 s / 38 s |
| 43 | 2.5 | 0 of 440 | 2 | 54 of 57 | 29 s / 30 s |
| 44 | 2.5 | 0 of 440 | 1 | 54 of 57 | 31 s / 30 s |
| 42 | 2 | 2 of 440 | 1 | 54 of 57 | |
| 43 | 2 | 3 of 440 | 5 | 54 of 57 | |
| 44 | 2 | 0 of 440 | 2 | 55 of 57 | |
| 42 | 3 | 0 of 440 | 1 | 52 of 57 | |
| 43 | 3 | 0 of 440 | 0 | 54 of 57 | |
| 44 | 3 | 0 of 440 | 1 | 53 of 57 | |

- The other faults came out the same in all nine cases: sensor spike 50 of 50, clogged intake 33 of 39, frozen sensor 71 of 71.
- The delay differs by up to 8 s only because of the seed.
- The margin 2.5 was chosen because all three trainings meet the conditions with it. **The seed was not chosen by the result**: 42 has been used since block 3 and it is the slowest of the three.

### Final test (seeds 1212, 1313, 1414, starts 3101 to 3110, run once)

All settings were fixed before the test and nothing was changed after it. The models of block 6 were evaluated on the same data.

| | autoencoder before | **autoencoder** | gradient boosting before | **gradient boosting** | z-score |
| --- | --- | --- | --- | --- | --- |
| cold starts with a false alarm | 20 of 100 | **0 of 100** | 27 of 100 | **0 of 100** | – |
| warm starts with a false alarm | 66 of 144 | **0 of 144** | 41 of 144 | **0 of 144** | – |
| false alarms in 24 h without faults | 5 | **0** | 3 | **0** | 96 |
| per hour | 0.21 | **0.00** | 0.13 | **0.00** | 4.01 |
| faults on a running machine | 70 of 71 | 71 of 71 | 69 of 71 (1 covered) | 70 of 71 (1 covered) | 27 of 71 |
| faults on a stopped machine | 13 of 17 | 13 of 17 | 12 of 17 | 12 of 17 | 5 of 17 |

Faults on a running machine, caught during the fault (median delay):

| fault | severity | autoencoder before | autoencoder | gradient boosting before | gradient boosting |
| --- | --- | --- | --- | --- | --- |
| sensor spike | 50–100 % | 4 of 4 (2 s) | 4 of 4 (2 s) | 4 of 4 (2 s) | 4 of 4 (2 s) |
| bearing wear | 50–100 % | 6 of 7 (51 s) | 7 of 7 (57 s) | 7 of 7 (44 s) | 7 of 7 (44 s) |
| clogged intake | 50–100 % | 13 of 13 (33 s) | 13 of 13 (42 s) | 13 of 13 (23 s) | 13 of 13 (24 s) |
| frozen sensor | 50–100 % | 9 of 9 (14 s) | 9 of 9 (14 s) | 9 of 9 (14 s) | 9 of 9 (14 s) |
| sensor spike | 100 % | 13 of 13 (2 s) | 13 of 13 (2 s) | 12 of 13 (2 s) | 12 of 13 (2 s) |
| bearing wear | 100 % | 9 of 9 (31 s) | 9 of 9 (33 s) | 8 of 9 (24 s) | 9 of 9 (28 s) |
| clogged intake | 100 % | 10 of 10 (30 s) | 10 of 10 (33 s) | 10 of 10 (27 s) | 10 of 10 (27 s) |
| frozen sensor | 100 % | 6 of 6 (14 s) | 6 of 6 (14 s) | 6 of 6 (14 s) | 6 of 6 (14 s) |

What it means:

- **The goal is met on new data** for both algorithms: no false alarm at 244 starts and none in 24 h of operation without faults. No type of fault was caught less often than before.
- The price is a slower report by the autoencoder: up to 9 s in the median (clogged intake at 50–100 %).
- The faults missed on a stopped machine are 4 of 6 clogged intakes, which cannot be recognised without flow, and with gradient boosting also the only bearing.
- Zero false alarms in 24 h does not mean there will never be one. The highest score at a healthy start was 1.01 with the autoencoder, so it touched the limit for a moment, but an alarm needs 3 s in a row. With gradient boosting it was 0.91. Some warm starts outside this test come closer to an alarm, see the limitations.

### Learn

Measured from the click to "Trained", with no other training running:

| | generating 48 h of data | training and saving | Learn in total |
| --- | --- | --- | --- |
| autoencoder | 44 s | 81 s | **125 s** |
| gradient boosting | 44 s | 16 s | **61 s** |

Evaluating one second takes 3 ms with the autoencoder and 37 ms with gradient boosting.

### Check in the browser

A cold start to 1500 rpm, turning off, a 2-minute pause, a warm start and then bearing wear at full severity with a speedup of 10000:

| | autoencoder | gradient boosting |
| --- | --- | --- |
| cold start | no alarm | no alarm |
| warm start | no alarm, the score was briefly above the limit (1.38) | no alarm |
| bearing wear | alarm after 44 s | alarm after 37 s |
| sentence | "vibration is higher than expected for the speed" | "vibration is higher than expected for the speed" |

Gradient boosting was checked in two runs. In the first one, with the temperature estimate available, both starts were without an alarm, but the test script did not set the speedup, so the bearing hardly developed and was not reported. The bearing was caught in the second, shorter run, before the temperature estimate was available.

### Limitations

- **A pause shorter than 1 minute is neither in the training data nor in the test.** A false alarm may come when the machine is turned on again so soon. The stop and the start then fit into one 60 s window, which neither algorithm has seen. The shortest pause in the operating program is 2 minutes.
- **The autoencoder has little headroom at a warm start to 1500 rpm or more after a pause of 2 to 3 minutes.** Found in the browser check after the final test, nothing was changed because of it:
  - After 10 min at 1500 rpm and a 2-minute pause, the score rose above the limit about 53 s after the start in all 48 repetitions (temperature, up to 1.43), always for 1 to 2 s. An alarm needs 3 s, so none was raised. The chart shows a short peak.
  - In 336 warm starts (3 to 20 min at 1500 rpm, pause 2 to 8 min, start to 600, 1000, 1500 or 1800 rpm) there was no alarm. The score was above the limit in 49 of them, for 2 s at most, only at starts to 1500 and 1800 rpm after 2 or 3 min.
  - After a pause of 5 min or more the highest score was 0.72. Gradient boosting never crossed the limit in any of these starts, its highest score was 0.74.
- The result depends on which starts are in the training data. Some of the tried series still gave false alarms at 300 or 1800 rpm. After a change of the simulator or of the program the starts have to be checked again.
- Everything was measured on the simulator. A real machine will have starts that this data does not contain.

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

**Preparation before the audience arrives (about 2 minutes, with training of both algorithms about 6):**

1. Start all four parts with `.\start.ps1` (see Starting the whole demo).
2. Open two windows side by side: **Machine** (`/#/machine`) on the left, **Anomalies** (`/#/anomalies`) on the right.
3. On the Anomalies page click **New demo**, so that the list is empty.
4. In the Detector panel choose **Gradient boosting** and, if it shows "Not trained", click **Learn** (about 1 minute). Then do the same with **Autoencoder** (about 2 minutes) and leave it chosen.
5. On the Machine page set the **speed setpoint to 1500**, click **Set** and then **Turn on**. A fixed speed is safer for the demo than the operating program, which may stop the machine right during a fault.
6. In Faults choose **Manual** and set the **speedup to 10000**. Bearing wear then develops fully in 2 minutes instead of 14 days.

| time | where | what to do and say |
| --- | --- | --- |
| 0:00 | Machine | Every second the pump simulator sends speed, pressure, current, temperature and 2048 vibration samples. The charts show the last 30 minutes. |
| 0:30 | Anomalies | **Normal operation**, score around 0.3, deep below the limit 1. The algorithm is **Autoencoder**, a neural network trained on 48 h of healthy operation, half of it cold and warm starts. In the charts "Measured and estimated" the estimate follows the measurement. The network works out each quantity from the others, without seeing the quantity itself. |
| 1:00 | Machine | **Bearing wear**. In ~40 s the score crosses the limit. State: **Anomaly** and the sentence "vibration is higher than expected for the speed". In the RMS chart the measurement moves away from the estimate. |
| 1:45 | Machine | **Repair**. The alarm lingers for a while (30 to 60 s), because the fault is still in the 60 s window. In the list: "real fault: bearing wear, delay ~40 s". |
| 2:20 | Machine | Once the Anomalies page shows **Normal operation**, **Frozen sensor**. After about 15 s: "temperature stopped fluctuating". The timeline shows whether z-score reported anything. |
| 2:40 | Anomalies | **Repair**. While waiting for Normal operation show the **Comparison with z-score**: faults caught, false alarms, delays. |
| 3:05 | Machine | In the Detector panel switch to **Gradient boosting**. Instead of one network, five models made of small decision trees watch the machine. The charts mark the moment of the switch in blue and monitoring goes on without waiting. |
| 3:15 | Machine | **Bearing wear** again. After ~40 s the other algorithm reports the same fault with the same sentence. The Algorithm column in the list shows who reported what. |
| 4:00 | Machine | **Repair**. The comparison now counts only the time since gradient boosting became active. |
| 4:30 | Anomalies | Turn off **Show actual fault**. The truth from the simulator disappears, so the page looks as it would for a real machine, where we do not know the truth in advance. |

To train live, click **Learn** after the introduction. It generates 48 h of healthy operation and locks the faults meanwhile. It adds about 1 minute with gradient boosting and 2 minutes with the autoencoder.

If there is time left, show a **Clogged intake**: the alarm comes within a few seconds, with the sentences "vibration is higher than expected for the speed" and "pressure is lower than expected for the speed". A **Sensor spike** is reported in 2 to 3 s.

Tips:

- **After turning the machine off, turn it on again after 2 minutes at the earliest.** Both algorithms have learned a warm start, but not a pause shorter than 1 minute, which may cause a false alarm. With the autoencoder a short peak in the score may be seen about a minute after the start. A pause of 5 minutes avoids it.
- For the first 16 minutes gradient boosting shows "Temperature estimate available in N min". The demo works without it. To have it ready, start everything 16 minutes ahead.
- Trigger another fault only once the Anomalies page shows **Normal operation**. Otherwise the previous alarm covers it and it is not counted in the success rate.
- The description of the deviation says how the data differs from the learned normal, not what the fault is.
- Between demos **New demo** is enough. The old list stays saved in `data/`.

The scenario including the switch was run completely in the browser in block 6 (with the models of that time) at 1500 rpm with a speedup of 10000. Without talking it takes 3 min 40 s:

| step | algorithm | reported after | description on the page | back to Normal operation after repair |
| --- | --- | --- | --- | --- |
| bearing wear | autoencoder | 40 s | vibration is higher than expected for the speed | 33 s |
| frozen sensor | autoencoder | 14 s | temperature stopped fluctuating | 24 s |
| bearing wear | gradient boosting | 37 s | vibration is higher than expected for the speed | 62 s |

An earlier run in block 4, with all four faults and the autoencoder only:

| fault | anomaly reported after | description on the page | outcome in the list |
| --- | --- | --- | --- |
| sensor spike | 2 to 3 s | temperature is jumping unusually | real fault, delay 2 s |
| bearing wear | ~44 s | vibration is higher than expected for the speed | real fault, delay 42 s |
| clogged intake | 2 to 3 s | vibration is higher than expected for the speed; pressure is lower than expected for the speed | real fault, delay 2 s |
| frozen sensor | ~16 s | temperature stopped fluctuating | real fault, delay 15 s |

Comparison:

- **detector:** 4 alarms, 4 real faults, 0 false, 4 of 4 caught,
- **z-score:** 1 alarm (a false alarm during the machine run-up), 0 of 3 caught, 1 fault covered.
