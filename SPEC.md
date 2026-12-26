# Specification: AnomalyDetector

## 1. Goal

The demo should show the whole story: **train the network → watch a healthy machine → trigger a fault → see that the network found it and what it concerns.**

| Block | What it does | Technology | Folder |
| --- | --- | --- | --- |
| 1 | pump simulator | Node.js, OPC UA | `simulator/` |
| 2 | backend and the Machine page | Node.js, Vue | `backend/`, `web/` |
| 3 | neural network, training and monitoring | Python | `ml/` |
| 4 | Anomalies page | Vue | `web/` |
| 5 | everything in English | | all |
| 6 | gradient boosting and the algorithm switch | Python (scikit-learn), Node.js, Vue | `ml/`, `backend/`, `web/` |
| 7 | false alarms at starts | Node.js, Python | `simulator/`, `ml/`, `backend/` |

Data flow:

- Live: simulator → (OPC UA) → backend → (HTTP) → network → backend → (WebSocket) → web
- Training: simulator → file in `data/` → network

The numeric parameters below are a starting proposal. If they do not work out when tried, propose a change and give reasons.

## 2. Block 1: simulator

A pump with an electric motor, nominal speed 1500 rpm. New values every second.

Address: `opc.tcp://localhost:4860/UA/PumpSimulator` (port 4850 from the original proposal is taken on this computer by a redirect for an older simulator), NodeId in the form `ns=1;s=Pump.Speed`.

### Machine tags, folder `Pump`

| Tag | Type | Unit | Write | Behaviour |
| --- | --- | --- | --- | --- |
| Running | Boolean | | yes | on / off |
| SpeedSetpoint | Double | rpm | yes, 0 to 1800 | speed setpoint |
| Speed | Double | rpm | no | approaches the setpoint smoothly, within seconds |
| Pressure | Double | bar | no | grows with the square of the speed, about 4 bar at nominal speed |
| Current | Double | A | no | grows with load, about 14 A at nominal speed, off = 0 |
| Temperature | Double | °C | no | ambient 22, settled about 60 at nominal speed, lag about 5 minutes |
| VibrationWaveform | Float array, 2048 | mm/s | no | 1 second of vibration, 2048 samples per second |

- Measured values have a small natural noise.
- The load slowly varies in a natural way (about 1 %), which shows in pressure and current at the same time.
- Vibration of a healthy machine: rotational frequency, twice that frequency, blade pass and noise. The strength grows with speed, RMS at nominal speed about 1.5 mm/s.

### Simulation tags, folder `Simulation`

| Tag | Type | Write | Meaning |
| --- | --- | --- | --- |
| ProgramActive | Boolean | yes | the machine follows the operating program; a manual change of speed or Running turns the program off |
| FaultMode | Int32 | yes | 0 none, 1 manual, 2 random |
| FaultType | Int32 | yes, only in manual mode | 0 nothing, 1 sensor spike, 2 bearing wear, 3 clogged intake, 4 frozen sensor |
| FaultSeverity | Double | yes, 0 to 100 | fault severity in % |
| FaultSpeedup | Double | yes, 1 to 10000 | speedup of the **fault development**, not of the machine time |
| FaultActive | Boolean | no | a fault is running right now |
| FaultLevel | Double | no | how far the fault has developed, in % |

The server rejects a write out of range. In mode "none" the fault is always off.

### Faults

| Fault | Effect | Development |
| --- | --- | --- |
| Sensor spike | temperature jumps by up to 30 °C for 2 to 3 s | at once, then turns itself off |
| Bearing wear | short impacts in the vibration, RMS grows, later temperature (up to +25 °C) and slightly the current | gradual, 14 days at speedup 1 |
| Clogged intake | pressure up to −50 %, current drops, noise is added to the vibration, speed unchanged | gradual, 2 hours at speedup 1 |
| Frozen sensor | temperature stays at the last value including its noise | at once |

Turning a fault off means a repaired machine. The temperature then returns gradually, as in reality.

"Random" mode: pauses of 3 to 10 minutes, a fault lasts 2 to 10 minutes (a spike only its 2 to 3 s), type and severity (50 to 100 %) are random. In this mode bearing wear and clogged intake develop during the first minute.

### Operating program

The same program is used for training and for monitoring. For training, a separate series of healthy starts is added after it (block 7), the program itself does not change. It must contain everything that is normal: various speeds from low up to 1800, run-ups, slow and fast changes, a long run at 1800 rpm (at least 25 minutes, so that the temperature settles, about 88 °C), stops with a cool-down and cold starts. It is random, but repeatable by seed.

### Accelerated generation

A separate command computes the given operating time without OPC UA and saves it to a CSV:

- The default time is 8 hours, that is 28,800 rows, without faults.
- It is computed **always second by second**, only faster. The step is not lengthened.
- It uses the same machine model as live mode.
- Columns: `t, speed, pressure, current, temperature, rms`.
- Optionally it can add faults and the columns `fault_type, fault_level`, so that the detector can be tested quickly.

RMS = square root of the mean of the squared samples. The backend computes it live and the generator for the file, so the computation must be the same and verified by a test. The function is in the `shared/` folder in the project root and is imported by the simulator and the backend.

Clarifications:

- A spike changes only the measured temperature, the actual temperature of the machine does not change.
- A frozen sensor holds exactly the last measured value (including its noise), the value does not change at all.

### Done when

- [x] all tags can be read by an OPC UA client and a write out of range is rejected
- [x] the machine model has tests: values grow with speed, temperature lags, each fault has its described effect
- [x] 8 hours of data are generated and the same seed gives the same file
- [x] a short overview shows the values at several speeds and for each fault

## 3. Block 2: backend and the Machine page

### Backend

- Subscribes to tags over OPC UA and reconnects by itself after an outage.
- Computes RMS and the crest factor (peak / RMS; handle division by zero for a stopped machine) from the vibration.
- Keeps the last 30 minutes in memory and sends them to a new browser.
- Sends data over WebSocket, receives and checks commands.

### Machine page

- Current values of all quantities and the connection status
- Charts for the last 30 minutes
- Vibration chart, RMS and crest factor
- Machine controls: turn on / off, speed setpoint, operating program
- Faults: None / Manual / Random, in "Manual" also type, severity and speedup
- Detector: state and a "Learn" button (inactive until block 3)

Look: a modern dashboard, readable on a projector too. Without a connection it must be clearly visible that the data is out of date.

Clarifications:

- The backend assembles values into a record by source timestamp, not by order of arrival. No second may be lost or duplicated (test: 60 simulator steps = 60 records).
- The chart axes, including vibration, have a fixed default range based on normal values. It expands only when a value exceeds it, so that the noise of a healthy machine does not look like a big change.
- A data outage is a gap in the chart, points are not connected across it.
- All colours, including chart colours, are in CSS variables in one place, so that a light look can be added later.
- Chart library: uPlot.
- The simulator, the backend and the web development server listen only on 127.0.0.1, not on the whole network.
- The backend accepts a WebSocket only from the web page (Origin header `http://localhost:5180` or `http://127.0.0.1:5180`, can be changed with the variable `ALLOWED_ORIGINS`). It refuses a foreign page. Programs outside a browser do not send Origin and may connect.

### Done when

- [x] data on the page matches the simulator
- [x] the machine can be controlled and every fault triggered from the web
- [x] after a simulator restart the web recovers without reloading the page

## 4. Block 3: neural network

A Python service (FastAPI, PyTorch, CPU only). The autoencoder learns exclusively from fault-free operation.

### Input

- A window of the last 60 seconds: speed, pressure, current, temperature, RMS.
- In addition, for each quantity a measure of short-term fluctuation in the window, for example the logarithm of the standard deviation of differences between neighbouring values, bounded from below.
- Reason: a frozen sensor has zero noise, and an autoencoder alone reconstructs such a smooth signal rather easily, so it could miss it. With this value the freeze is visible directly.
- Normalisation is computed from the training part only and saved with the model.

### Training

The "Learn" button starts a procedure run by the backend:

1. Turns faults off and locks them.
2. Starts accelerated generation of the training data (24 h of the operating program and 24 h of starts, see block 7).
3. The network learns on the training part.
4. The anomaly limit is set on the held-out part.
5. The model, normalisation and limit are saved to `data/`.
6. Faults are unlocked and the detector goes on to monitoring.

The data is split into continuous time blocks, not randomly by windows. Neighbouring windows overlap and the result would otherwise look better than it is. Both parts must contain various operating regimes. The web shows the training progress and any error.

### Monitoring

- Every second the backend sends the last 60 measurements. **Only the five quantities, nothing from the `Simulation` folder.**
- Reply: score, limit, reconstructed values and the share of each quantity in the deviation.
- Until the window is full, or after a data outage, the state is "Collecting data", not "Normal operation".
- An alarm starts and ends only after several values in a row, so that it does not flicker. After a fault is gone it may linger for about a minute, because the fault stays in the window.
- A z-score with a sliding window runs next to the network for comparison.

Detector states: Not trained, Training, Collecting data, Monitoring, Error.

### Test

A command evaluates the trained model on a different seed, on healthy data and on data with faults. For both the network and z-score it prints:

- how many faults of each type were caught
- how long after the start of the fault
- the number of false alarms per hour

Goal: all four faults at full severity caught and at most one false alarm per hour. It is a goal to be verified, not a result given in advance. Do not tune the limit on test data.

### Clarifications (decided while building and tuning block 3)

- Python 3.13 through `uv` only for `ml/`, PyTorch 2.15 on the CPU only. The service listens only on 127.0.0.1:8100.
- Pressure, current and RMS go to the network as `log(x + c)`, where c is above the sensor noise (0.1 bar, 0.5 A, 0.1 mm/s). Normalisation: (value − mean) / standard deviation, from the training part only.
- **Masking (masked autoencoder):** during training one quantity is hidden at random and the network works it out from the others. The input also says what is hidden. In monitoring each of the five is hidden in turn. For temperature the first 15 s of the window stay visible.
- **Fluctuation** (log of the standard deviation of differences over the last 15 s, bounded from below) is not evaluated by the network but directly against the healthy range: from the smallest to the largest value of the held-out part, with a margin of 1.5×.
- **Limits** are separate for each quantity and for steady operation / speed change (the regime is taken only from the measured speed in the window, difference max − min above 50 rpm). Limit = 99.9th percentile × safety margin 3 (the margin was set on healthy development data; 2.5 since block 7). Score = the largest ratio of a deviation to its limit, the limit is 1. The shares of quantities come from the same ratios.
- Training data: 24 h, seed 101 (block 7 adds 24 h of starts), blocks of 30 min, every 4th for the limits; both parts must contain a stop, a run-up, all speed bands and a steady run at 1800. Training has a fixed seed 42.
- An alarm starts after 3 s above the limit and ends after 10 s below it. Z-score: sliding window of 5 min, limit of 4 deviations, the same alarm delay.
- A window goes to the network only if it has 60 consecutive records (1 s apart) without filled-in values, otherwise "Collecting data".
- Tuning only on development data (seeds 501 healthy operation, 502 severity 50 to 100 %, 505 full severity), one step at a time, results in a table in the README.
- Final test once on new seeds: 606 healthy operation, 707 severity 50 to 100 %, 808 full severity (the generator has the option `--fault-severity`). Seeds 202, 303 and 404 from the first version have already been used for decisions. Results separately while running and while stopped, with counts. Caught = the alarm starts during the fault (for a spike up to 60 s after its end). Faults reported only after repair, and alarms that only linger within 15 min after a repair, are listed separately. The rules were made stricter in block 7 (healthy twin).

### Done when

- [x] "Learn" runs through completely from the web and the model is loaded after a restart
- [x] the test prints the results of both the network and z-score and they are written in the README
- [x] a test verifies that no tags from `Simulation` are sent to the service

## 5. Block 4: Anomalies page

- **State:** "Normal operation", "Anomaly" or the state of the detector
- **Anomaly score over time** with the limit marked, 30 minutes
- **Actual and expected:** the measured and the reconstructed value of each quantity
- **What differs most:** the share of quantities in the deviation
- **Anomaly list:** start, duration, main quantity and, when testing, also whether a fault was really running and which one
- **Comparison with z-score:** when it raised an alarm and when the network did

The share of quantities is a hint where to look, not a diagnosis. The text on the page must not overstate it.

The backend saves the anomaly list and the actual starts of faults to a file in `data/`. There is no database.

Clarifications (decided while building block 4):

- The Machine and Anomalies pages are switched with tabs in the header (`/#/machine`, `/#/anomalies`), without Vue Router. Each can be opened in its own window.
- The score chart has a logarithmic axis (default 0.1 to 10, expands upwards), the limit 1 as a dashed line and shaded periods with an alarm. Below it is a timeline: Detector, Z-score and Fault (the truth from the simulator, the detector does not see it).
- For each quantity one chart shows the measured value and the estimate (from masking).
- The description of a deviation is a sentence about what it concerns (e.g. "vibration is higher than expected for the speed", "temperature stopped fluctuating"), not an identification of the fault.
- The anomaly list is in `data/anomaly-log.json` together with the actual faults. Outcome of an alarm: real fault (with the delay), after repair, lingering after repair, false alarm (the same rules as the test, but without the healthy twin of block 7, which a live machine does not have).
- Comparison with z-score: alarms by outcome, faults caught "x of n", median delay. A fault that is still running and not reported enters "x of n" only 60 s after its end, or as soon as the detector catches it. A fault that starts during an already running alarm is covered and not counted in the success rate.
- The switch "Show actual fault" (on by default, remembered by each window separately) hides the Fault row, the Outcome column and the comparison panel.
- The "New demo" button, with a confirmation, clears the anomaly list, the comparison and the detector charts. The old file is not deleted, it is renamed to `anomaly-log-YYYYMMDD-HHMMSS.json`. The trained model stays.

### Done when

- [ ] the Machine and Anomalies pages can be opened side by side in two windows
- [ ] the whole demo runs from "Learn" through triggering a fault to finding it
- [ ] the README describes how to start it and a 5-minute demo scenario

## 6. Block 6: gradient boosting and the algorithm switch

The user chooses on the web which algorithm watches the machine: **Autoencoder** (block 3) or **Gradient boosting**. The web receives the same kind of result from both.

### Gradient boosting

- Five models `HistGradientBoostingRegressor` (scikit-learn), one per quantity. Each estimates its quantity for every second from the others.
- **No model receives the quantity it estimates, not even its past values.** That quantity is removed before the inputs are computed, an input that would need it is an error, and the list of inputs is saved with the model and checked when it is loaded.
- Inputs: the other quantities now and their average over the last 10 s, plus the change of speed over 10 s (not for the speed model). Temperature also gets the average speed and the average of the squared current over 1, 5 and 15 min. The models of speed, pressure, current and RMS do not get temperature (chosen on development data, the results were similar).
- The speed model does not get RMS either. With it, a worn bearing was often described as a wrong speed.
- **Main quantity** and the order of the sentences: by the ratio to the limit, but speed over the limit goes behind the other quantities over the limit. Speed is the main quantity only when it is over the limit alone, because its model works from pressure and current and a fault in them makes it look wrong too. The score, the alarms and the shares do not change. The autoencoder keeps the plain order by ratio.
- Shared with the autoencoder: transformation and normalisation, error over 60 s, limits per quantity and regime, fluctuation check, score, alarm delay, training data (seed 101) and its split. The regime is taken from 70 s since block 7.
- Safety margin of the limits: the smallest of 1, 1.5, 2, 3 and 4 without a false alarm on healthy development data (seed 501). It is never raised above 4. The result is 3.
- **Limit of temperature:** set from four splits. Each quarter of the blocks is held out in turn and measured by a model that has not seen it. Monitoring uses the model trained on the same blocks as the other quantities.
- No input crosses the boundary between the training and the limit-setting part, and rows without the full history are not used for training.

### History

- The backend sends gradient boosting the uninterrupted history, from 60 s up to 15 min 59 s: the temperature model looks 15 min back and the deviation is averaged over 60 s. The autoencoder gets the last 60 s.
- Only the five quantities and the choice of the algorithm go to the service. Anything else is rejected.
- Monitoring starts after 60 s. The first 10 s of the window have no complete 10 s average, so until second 70 the deviation is averaged over 50 to 59 s.
- Temperature counts in the score only once its deviation is computed from all 60 s, that is from 15 min 59 s. A partial average is not used. Its fluctuation check works from the start.
- Until then the web shows "Temperature estimate available in N min", draws no estimate line for temperature and marks it "fluctuation only" in "What differs most".
- A data outage, a filled-in record or a backend restart starts the history and the countdown again. Switching, Learn and New demo do not.

### Switch and learning

- The switch is in the Detector panel on the Machine page, the Anomalies page shows the active algorithm. The choice is kept by the backend in `data/detector-settings.json`, so it is the same in all windows and survives a restart. The default is the autoencoder.
- The models are in `data/model/autoencoder/` and `data/model/gradient-boosting/`. A model saved directly in `data/model/` by an earlier version is moved to the autoencoder folder.
- "Learn" trains only the chosen algorithm. The switch is locked during training. An algorithm without a model shows "Not trained".
- Switching resets the alarms of the detector and of z-score. The charts keep the history and mark the moment of the switch.

### Anomaly list and comparison

- Each alarm and each fault stores the algorithm active at that time. Older records count as autoencoder.
- The comparison shows the active algorithm next to z-score, both only from the time when that algorithm was active. A fault during which the algorithm was switched is not counted. The same holds for a spike not yet caught by both detectors when the switch comes within 60 s after its end.

### Test

- Development data: seeds 501, 502 and 505. The autoencoder is not tuned.
- Final test once for both algorithms and z-score: seeds 909 (healthy operation), 1010 (severity 50 to 100 %) and 1111 (full severity), 8 h each, the same rules as in block 3. Results are in the README.
- Known false alarms were not fixed in this block: a start straight to 1700 rpm or more (both algorithms) and a warm start (autoencoder). See block 7.

### Done when

- [x] switching works on the web in both directions, in two open windows, and survives a restart
- [x] both algorithms can be trained from the web
- [x] each algorithm finds bearing wear in the browser and describes it with the same kind of sentence
- [x] the final test is done once and both results are in the README side by side
- [x] the README explains in a few plain sentences how the two algorithms differ, and the 5-minute demo scenario includes the switch

## 7. Block 7: false alarms at starts

Goal: no false alarm at a cold or a warm start to 300–1800 rpm with either algorithm, without making fault detection worse.

### Training

- After the 24 h of the operating program (seed 101, unchanged) the training data contains a separate series of **24 h of healthy starts**: repeated blocks of cold, warm and hot starts. Targets are spread over 300–1800 rpm, and in every 14 starts of each kind there is one to exactly 300 and one to exactly 1800 rpm. The shortest pause is 1 minute. Both algorithms use the same data.
- Both the training part and the part for the limits must contain a cold and a hot start and a start to 300 and to 1800 rpm.
- Autoencoder: safety margin of the limits 2.5. Checked with three seeds of the training (42, 43, 44), the seed 42 stays.
- Gradient boosting: the regime is taken from the speed over the last 70 s, because the inputs of the oldest estimate in the window look another 10 s back. At least 200 samples in a leaf of a tree. The margin stays 3.
- Separate fluctuation ranges for speed change were tried and brought nothing.

### Test

- **Healthy twin:** each run with faults is generated once more with the same seed without faults. An alarm that the twin raises too (it is on at that moment or starts within the next 5 s) is false: it does not catch a fault and does not count as lingering.
- False alarms per hour are counted on the healthy run and all the twins.
- A separate test of healthy starts: 100 cold and 144 warm ones in the final test. Every alarm is false.
- Development data: seeds 501, 502, 505, 506, 507 and 508, starts 2101 to 2104. Final test once: 1212 (healthy operation), 1313 (severity 50 to 100 %), 1414 (full severity), starts 3101 to 3110. The models of block 6 are evaluated on the same data for comparison.
- Conditions on development data, for each algorithm: no alarm at the starts, no type of fault caught less often than before, median delay longer by at most 15 s, not more false alarms than before.
- The web does not change. A live machine has no twin, so "lingering after repair" stays an estimate there.
- The results of block 6 are recalculated with the healthy twin and both versions are in the README.

### Done when

- [x] the conditions are met on development data
- [x] the final test is done once and the README shows the old and the new models side by side
- [x] a cold start, a warm start after 2 minutes and a bearing fault are checked in the browser with both algorithms
- [x] the README says how much the results depend on the seed of the training, how long Learn takes and what is not covered (a pause shorter than 1 minute)

## 8. What is not in the first version

- FFT and identifying which part is faulty (the vibration is sent in full, though, so it can be added)
- a database and long history
- login and operation outside localhost
- explaining anomalies with Claude
- connection to a real machine
