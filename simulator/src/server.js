// OPC UA server of the simulator. Once per second it moves the model by one step and publishes the values.
// Run: npm start   (environment variables PORT, SEED)

import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { OPCUAServer, Variant, DataType, VariantArrayType, StatusCodes } from 'node-opcua';
import { PumpModel, WriteError } from './model/pump.js';
import { WAVEFORM_LENGTH } from './model/vibration.js';

export const DEFAULT_PORT = 4860;
export const RESOURCE_PATH = '/UA/PumpSimulator';
export const LISTEN_HOST = '127.0.0.1'; // this computer only, not the whole network

// tag definitions: folder, name, data type, writability
const TAGS = [
  { folder: 'Pump', name: 'Running', type: DataType.Boolean, writable: true },
  { folder: 'Pump', name: 'SpeedSetpoint', type: DataType.Double, writable: true },
  { folder: 'Pump', name: 'Speed', type: DataType.Double },
  { folder: 'Pump', name: 'Pressure', type: DataType.Double },
  { folder: 'Pump', name: 'Current', type: DataType.Double },
  { folder: 'Pump', name: 'Temperature', type: DataType.Double },
  { folder: 'Pump', name: 'VibrationWaveform', type: DataType.Float, array: true },
  { folder: 'Simulation', name: 'ProgramActive', type: DataType.Boolean, writable: true },
  { folder: 'Simulation', name: 'FaultMode', type: DataType.Int32, writable: true },
  { folder: 'Simulation', name: 'FaultType', type: DataType.Int32, writable: true },
  { folder: 'Simulation', name: 'FaultSeverity', type: DataType.Double, writable: true },
  { folder: 'Simulation', name: 'FaultSpeedup', type: DataType.Double, writable: true },
  { folder: 'Simulation', name: 'FaultActive', type: DataType.Boolean },
  { folder: 'Simulation', name: 'FaultLevel', type: DataType.Double },
];

// model errors -> OPC UA status codes
const WRITE_STATUS = {
  [WriteError.OUT_OF_RANGE]: StatusCodes.BadOutOfRange,
  [WriteError.TYPE_MISMATCH]: StatusCodes.BadTypeMismatch,
  [WriteError.INVALID_STATE]: StatusCodes.BadInvalidState,
  [WriteError.UNKNOWN_TAG]: StatusCodes.BadNodeIdUnknown,
};

function toVariant(tag, value) {
  if (tag.array) return new Variant({ dataType: tag.type, arrayType: VariantArrayType.Array, value });
  return new Variant({ dataType: tag.type, value });
}

/**
 * Starts the OPC UA server with the simulator.
 * @param {{port?: number, seed?: number, tickMs?: number}} [options]
 * @returns {Promise<{server: OPCUAServer, model: PumpModel, endpointUrl: string, tick: () => void, stop: () => Promise<void>}>}
 */
export async function startServer({ port = DEFAULT_PORT, seed = 1, tickMs = 1000 } = {}) {
  const model = new PumpModel({ seed });

  const server = new OPCUAServer({
    port,
    host: LISTEN_HOST, // accepts connections from this computer only
    hostname: 'localhost', // the address the server gives clients in its endpoint descriptions
    resourcePath: RESOURCE_PATH,
    buildInfo: { productName: 'PumpSimulator', buildNumber: '1', buildDate: new Date() },
    allowAnonymous: true,
  });
  await server.initialize();

  const addressSpace = server.engine.addressSpace;
  const namespace = addressSpace.getOwnNamespace(); // ns=1
  const folders = {};
  for (const name of ['Pump', 'Simulation']) {
    folders[name] = namespace.addFolder(addressSpace.rootFolder.objects, { browseName: name, nodeId: `s=${name}` });
  }

  const readOnlyNodes = [];
  for (const tag of TAGS) {
    const options = {
      organizedBy: folders[tag.folder],
      browseName: tag.name,
      nodeId: `s=${tag.folder}.${tag.name}`,
      dataType: tag.type,
      ...(tag.array ? { valueRank: 1, arrayDimensions: [WAVEFORM_LENGTH] } : {}),
    };

    if (tag.writable) {
      // writable tags: read directly from the model, write through the checks in the model
      namespace.addVariable({
        ...options,
        accessLevel: 'CurrentRead | CurrentWrite',
        userAccessLevel: 'CurrentRead | CurrentWrite',
        minimumSamplingInterval: 100,
        value: {
          get: () => toVariant(tag, model.read()[tag.folder][tag.name]),
          set: (variant) => {
            const error = model.write(tag.name, variant.value);
            if (error) return WRITE_STATUS[error];
            return StatusCodes.Good;
          },
        },
      });
    } else {
      // read only: the value is set after each step of the model
      const node = namespace.addVariable({
        ...options,
        accessLevel: 'CurrentRead',
        userAccessLevel: 'CurrentRead',
        minimumSamplingInterval: 0,
      });
      readOnlyNodes.push({ tag, node });
    }
  }

  // all measured values from one step get the same source timestamp,
  // the backend uses it to assemble them into one record
  let lastTimestamp = 0;
  const publish = () => {
    const values = model.read();
    const timestamp = Math.max(Date.now(), lastTimestamp + 1); // always increasing and distinct
    lastTimestamp = timestamp;
    const sourceTimestamp = new Date(timestamp);
    for (const { tag, node } of readOnlyNodes) {
      node.setValueFromSource(toVariant(tag, values[tag.folder][tag.name]), StatusCodes.Good, sourceTimestamp);
    }
  };
  publish();

  /** One step of the model (1 s) and publishing of the values. */
  const tick = () => {
    model.step();
    publish();
  };

  await server.start();
  // tickMs = 0 turns automatic steps off (tests then call tick() themselves)
  const timer = tickMs > 0 ? setInterval(tick, tickMs) : null;

  const endpointUrl = `opc.tcp://localhost:${port}${RESOURCE_PATH}`;
  return {
    server,
    model,
    endpointUrl,
    tick,
    stop: async () => {
      if (timer) clearInterval(timer);
      await server.shutdown(0);
    },
  };
}

// started with `node src/server.js`
if (resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT ?? DEFAULT_PORT);
  const seed = Number(process.env.SEED ?? 1);
  const { endpointUrl, stop } = await startServer({ port, seed });
  console.log(`Pump simulator is running: ${endpointUrl} (seed ${seed})`);
  const shutdown = async () => {
    console.log('Shutting down the simulator...');
    await stop();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
