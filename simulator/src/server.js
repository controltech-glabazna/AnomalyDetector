// OPC UA server simulátoru. Jednou za sekundu posune model o krok a zveřejní hodnoty.
// Spuštění: npm start   (proměnné prostředí PORT, SEED)

import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { OPCUAServer, Variant, DataType, VariantArrayType, StatusCodes } from 'node-opcua';
import { PumpModel, WriteError } from './model/pump.js';
import { WAVEFORM_LENGTH } from './model/vibration.js';

export const DEFAULT_PORT = 4860;
export const RESOURCE_PATH = '/UA/PumpSimulator';
export const LISTEN_HOST = '127.0.0.1'; // jen tento počítač, ne celá síť

// popis tagů: složka, název, datový typ, zapisovatelnost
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

// chyby modelu -> stavové kódy OPC UA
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
 * Spustí OPC UA server se simulátorem.
 * @param {{port?: number, seed?: number, tickMs?: number}} [options]
 * @returns {Promise<{server: OPCUAServer, model: PumpModel, endpointUrl: string, tick: () => void, stop: () => Promise<void>}>}
 */
export async function startServer({ port = DEFAULT_PORT, seed = 1, tickMs = 1000 } = {}) {
  const model = new PumpModel({ seed });

  const server = new OPCUAServer({
    port,
    host: LISTEN_HOST, // přijímá spojení jen z tohoto počítače
    hostname: 'localhost', // adresa, kterou server klientům uvádí v popisu svých endpointů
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
      // zapisovatelné tagy: čtení přímo z modelu, zápis přes kontrolu v modelu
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
      // jen pro čtení: hodnotu nastavíme po každém kroku modelu
      const node = namespace.addVariable({
        ...options,
        accessLevel: 'CurrentRead',
        userAccessLevel: 'CurrentRead',
        minimumSamplingInterval: 0,
      });
      readOnlyNodes.push({ tag, node });
    }
  }

  // všechny měřené hodnoty z jednoho kroku dostanou stejný čas zdroje (source timestamp),
  // podle něj je backend skládá do jednoho záznamu
  let lastTimestamp = 0;
  const publish = () => {
    const values = model.read();
    const timestamp = Math.max(Date.now(), lastTimestamp + 1); // vždy rostoucí a různý
    lastTimestamp = timestamp;
    const sourceTimestamp = new Date(timestamp);
    for (const { tag, node } of readOnlyNodes) {
      node.setValueFromSource(toVariant(tag, values[tag.folder][tag.name]), StatusCodes.Good, sourceTimestamp);
    }
  };
  publish();

  /** Jeden krok modelu (1 s) a zveřejnění hodnot. */
  const tick = () => {
    model.step();
    publish();
  };

  await server.start();
  // tickMs = 0 vypne automatické kroky (testy pak volají tick() samy)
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

// spuštění příkazem `node src/server.js`
if (resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT ?? DEFAULT_PORT);
  const seed = Number(process.env.SEED ?? 1);
  const { endpointUrl, stop } = await startServer({ port, seed });
  console.log(`Simulátor čerpadla běží: ${endpointUrl} (seed ${seed})`);
  const shutdown = async () => {
    console.log('Vypínám simulátor...');
    await stop();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
