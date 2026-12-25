# AnomalyDetector

A demo application: a simulator of a pump with a motor, a neural network trained on its normal operation, and a web that shows anomalies.

The full specification is in @SPEC.md. Read it before starting work on any block.

## How we work

- Blocks are built one after another: 1 simulator, 2 Machine page, 3 neural network, 4 Anomalies page.
- At the start of a block, briefly describe what you will do and wait for approval. Only then write code.
- At the end of a block, verify the conditions in the "Done when" part, write how Tomik can try it out, and **stop**. Start the next block only when told to.
- Do not add features that are not in the specification. If something is missing or the specification contradicts itself, ask.
- When a decision changes, update SPEC.md too.
- Report test results as they came out, even when the goal was not met.

## Communication

- Speak Czech with Tomik, briefly, without unnecessary jargon.
- **Everything written into the code and every user-facing output is always in English**, unless Tomik says otherwise: names, comments, web texts, messages, console output, tests, README, file names and commit messages.
- Keep names of data types and programming terms in English (dict, list, string, array).
- When explaining, do not use comparisons to industrial automation (PLC, SCADA, Modbus).
- Tomik knows JavaScript and Vue well, Python at a basic level. So comment the Python part in more detail.

## Environment

- Windows, PowerShell 5.1. Do not chain commands with `&&`, write them on separate lines.
- Node.js: npm, ES modules, JavaScript without TypeScript.
- Python: package manager `uv`, not pip.
- Vue 3, `<script setup>`, Vite, own CSS without a UI library. A chart library is fine.
- Everything runs on localhost.

| Part | Folder | Port |
| --- | --- | --- |
| Simulator (OPC UA) | `simulator/` | 4860 |
| Backend | `backend/` | 3100 |
| Web (development) | `web/` | 5180 |
| Neural network | `ml/` | 8100 |
| Shared code (JS) | `shared/` | |

`shared/` holds code that must be the same in the simulator and the backend (the RMS computation). It is imported by a relative path.

Ports can be changed with an environment variable. An older OPC UA simulator from another project also runs on this computer. It is outside this folder, do not change it.

## Code rules

- Names, comments and web texts in English.
- The machine model is separate from OPC UA, so that it can be tested and run accelerated.
- Randomness in the simulator can be set with a seed, so that results can be repeated.
- `data/`, `node_modules/` and `.venv/` do not belong in git.

## Git

- Remote `origin`: `https://github.com/controltech-glabazna/AnomalyDetector.git`.
- Commit and push only after a block is finished and only when Tomik confirms it.
- Before a push, check that `data/`, `node_modules/`, `.venv/`, passwords and keys are not being sent.

## The most important rule of the project

The detector must never receive tags from the `Simulation` folder (fault type, severity and progress). They serve only for control and for evaluating whether the detector recognised the fault.
