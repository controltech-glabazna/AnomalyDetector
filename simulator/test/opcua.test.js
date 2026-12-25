// OPC UA server test: a client reads all tags and a write out of range is rejected.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import os from 'node:os';
import { OPCUAClient, AttributeIds, DataType, StatusCodes, MessageSecurityMode, SecurityPolicy } from 'node-opcua';
import { startServer } from '../src/server.js';

const PORT = 4869; // a different port than the usual simulator, so that the test does not collide with it
let sim;
let client;
let session;

before(async () => {
  sim = await startServer({ port: PORT, seed: 1, tickMs: 200 });
  client = OPCUAClient.create({
    endpointMustExist: false,
    securityMode: MessageSecurityMode.None,
    securityPolicy: SecurityPolicy.None,
    connectionStrategy: { maxRetry: 2, initialDelay: 200 },
  });
  await client.connect(sim.endpointUrl);
  session = await client.createSession();
});

after(async () => {
  await session?.close();
  await client?.disconnect();
  await sim?.stop();
});

const read = (id) => session.read({ nodeId: `ns=1;s=${id}`, attributeId: AttributeIds.Value });
const write = (id, dataType, value) =>
  session.write({ nodeId: `ns=1;s=${id}`, attributeId: AttributeIds.Value, value: { value: { dataType, value } } });

test('all tags can be read', async () => {
  const tags = {
    'Pump.Running': DataType.Boolean,
    'Pump.SpeedSetpoint': DataType.Double,
    'Pump.Speed': DataType.Double,
    'Pump.Pressure': DataType.Double,
    'Pump.Current': DataType.Double,
    'Pump.Temperature': DataType.Double,
    'Pump.VibrationWaveform': DataType.Float,
    'Simulation.ProgramActive': DataType.Boolean,
    'Simulation.FaultMode': DataType.Int32,
    'Simulation.FaultType': DataType.Int32,
    'Simulation.FaultSeverity': DataType.Double,
    'Simulation.FaultSpeedup': DataType.Double,
    'Simulation.FaultActive': DataType.Boolean,
    'Simulation.FaultLevel': DataType.Double,
  };
  for (const [id, type] of Object.entries(tags)) {
    const dv = await read(id);
    assert.equal(dv.statusCode.value, StatusCodes.Good.value, `${id}: ${dv.statusCode.name}`);
    assert.equal(dv.value.dataType, type, `${id}: data type`);
  }
  const waveform = await read('Pump.VibrationWaveform');
  assert.equal(waveform.value.value.length, 2048);
});

test('a write in range passes and the machine runs up', async () => {
  assert.equal((await write('Pump.SpeedSetpoint', DataType.Double, 1200)).value, StatusCodes.Good.value);
  assert.equal((await write('Pump.Running', DataType.Boolean, true)).value, StatusCodes.Good.value);
  await new Promise((r) => setTimeout(r, 1500)); // several model steps (tick 200 ms)
  const speed = (await read('Pump.Speed')).value.value;
  assert.ok(speed > 500, `speed ${speed}`);
});

test('a write out of range is rejected', async () => {
  const cases = [
    ['Pump.SpeedSetpoint', DataType.Double, 1800.5],
    ['Pump.SpeedSetpoint', DataType.Double, -10],
    ['Simulation.FaultMode', DataType.Int32, 3],
    ['Simulation.FaultType', DataType.Int32, 7],
    ['Simulation.FaultSeverity', DataType.Double, 150],
    ['Simulation.FaultSpeedup', DataType.Double, 0],
    ['Simulation.FaultSpeedup', DataType.Double, 20000],
  ];
  for (const [id, type, value] of cases) {
    const status = await write(id, type, value);
    assert.equal(status.value, StatusCodes.BadOutOfRange.value, `${id} = ${value}: ${status.name}`);
  }
  assert.equal((await read('Pump.SpeedSetpoint')).value.value, 1200, 'the value stayed');
});

test('FaultType is rejected outside manual mode and accepted in manual mode', async () => {
  assert.equal((await write('Simulation.FaultMode', DataType.Int32, 0)).value, StatusCodes.Good.value);
  assert.equal((await write('Simulation.FaultType', DataType.Int32, 3)).value, StatusCodes.BadInvalidState.value);
  assert.equal((await write('Simulation.FaultMode', DataType.Int32, 1)).value, StatusCodes.Good.value);
  assert.equal((await write('Simulation.FaultType', DataType.Int32, 3)).value, StatusCodes.Good.value);
  await new Promise((r) => setTimeout(r, 500));
  assert.equal((await read('Simulation.FaultActive')).value.value, true);
});

test('the server accepts connections only from this computer (127.0.0.1)', async () => {
  const addresses = Object.values(os.networkInterfaces())
    .flat()
    .filter((a) => a && a.family === 'IPv4' && !a.internal)
    .map((a) => a.address);
  for (const address of addresses) {
    const result = await new Promise((resolve) => {
      const socket = net.connect({ host: address, port: PORT, timeout: 2000 });
      socket.once('connect', () => {
        socket.destroy();
        resolve('connected');
      });
      socket.once('error', (error) => resolve(error.code));
      socket.once('timeout', () => {
        socket.destroy();
        resolve('timeout');
      });
    });
    assert.notEqual(result, 'connected', `${address}:${PORT} must not accept a connection`);
  }
});

test('read-only tags cannot be written', async () => {
  const status = await write('Pump.Speed', DataType.Double, 100);
  assert.notEqual(status.value, StatusCodes.Good.value);
});
