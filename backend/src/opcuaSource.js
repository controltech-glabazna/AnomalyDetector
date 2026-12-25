// Connection to the simulator over OPC UA: tag subscription, command writes and automatic reconnection.
// On any outage the whole connection is dropped and soon established again from scratch.
// That is simpler and more reliable than restoring an old session after a simulator restart.

import { EventEmitter } from 'node:events';
import {
  OPCUAClient,
  AttributeIds,
  ClientSubscription,
  ClientMonitoredItem,
  TimestampsToReturn,
  DataChangeFilter,
  DataChangeTrigger,
  DeadbandType,
  DataType,
  StatusCodes,
} from 'node-opcua';
import { MEASURED_TAGS, STATE_TAGS } from './tags.js';

const DATA_TYPES = { boolean: DataType.Boolean, int: DataType.Int32, number: DataType.Double };

/** A promise that rejects after `ms` milliseconds (so that nothing waits forever). */
function withTimeout(promise, ms) {
  return Promise.race([promise, new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), ms))]);
}

/**
 * Events:
 * - 'status' (status: 'connecting' | 'connected' | 'disconnected')
 * - 'measured' (key, value, sourceTimeMs)
 * - 'state' (key, value)
 */
export class OpcuaSource extends EventEmitter {
  constructor({ url, reconnectDelayMs = 2000 }) {
    super();
    this.url = url;
    this.reconnectDelayMs = reconnectDelayMs;
    this.status = 'disconnected';
    this.client = null;
    this.session = null;
    this.stopped = true;
    this.reconnectTimer = null;
    this.generation = 0; // attempt number; events from old connections are ignored
  }

  start() {
    this.stopped = false;
    this.#connect();
  }

  async stop() {
    this.stopped = true;
    clearTimeout(this.reconnectTimer);
    await this.#teardown();
    this.#setStatus('disconnected');
  }

  /** Drops the connection and makes a new one (also called by the watchdog when no data arrives). */
  restart() {
    if (this.stopped) return;
    this.#scheduleReconnect(0);
  }

  /**
   * Writes a value to the simulator.
   * @returns {Promise<{ok: boolean, status: string}>}
   */
  async write(tag, value) {
    if (!this.session || this.status !== 'connected') return { ok: false, status: 'NotConnected' };
    try {
      const statusCode = await withTimeout(
        this.session.write({
          nodeId: tag.nodeId,
          attributeId: AttributeIds.Value,
          value: { value: { dataType: DATA_TYPES[tag.kind], value } },
        }),
        3000,
      );
      return { ok: statusCode.value === StatusCodes.Good.value, status: statusCode.name };
    } catch (error) {
      return { ok: false, status: error.message };
    }
  }

  #setStatus(status) {
    if (status === this.status) return;
    this.status = status;
    this.emit('status', status);
  }

  async #connect() {
    const generation = ++this.generation;
    const isCurrent = () => generation === this.generation && !this.stopped;
    this.#setStatus('connecting');
    try {
      const client = OPCUAClient.create({
        applicationName: 'PumpBackend',
        endpointMustExist: false,
        keepSessionAlive: true,
        // we handle reconnection ourselves, the library tries only once
        connectionStrategy: { maxRetry: 0, initialDelay: 500, maxDelay: 1000 },
      });
      this.client = client;
      const onLost = () => isCurrent() && this.#scheduleReconnect(this.reconnectDelayMs);
      client.on('connection_lost', onLost);
      client.on('close', onLost);
      client.on('backoff', onLost);

      await withTimeout(client.connect(this.url), 5000);
      const session = await withTimeout(client.createSession(), 5000);
      this.session = session;
      session.on('session_closed', onLost);
      session.on('keepalive_failure', onLost);

      const subscription = ClientSubscription.create(session, {
        requestedPublishingInterval: 250,
        requestedMaxKeepAliveCount: 10,
        requestedLifetimeCount: 100,
        maxNotificationsPerPublish: 0,
        publishingEnabled: true,
        priority: 10,
      });
      subscription.on('terminated', onLost);
      subscription.on('internal_error', onLost);

      // report every new value, even if it equals the previous one (its source time has changed)
      const filter = new DataChangeFilter({
        trigger: DataChangeTrigger.StatusValueTimestamp,
        deadbandType: DeadbandType.None,
        deadbandValue: 0,
      });
      const monitor = (tag, handler) => {
        const item = ClientMonitoredItem.create(
          subscription,
          { nodeId: tag.nodeId, attributeId: AttributeIds.Value },
          { samplingInterval: 0, queueSize: 50, discardOldest: true, filter },
          TimestampsToReturn.Both,
        );
        item.on('changed', (dataValue) => {
          if (!isCurrent() || dataValue.statusCode.value !== StatusCodes.Good.value) return;
          handler(dataValue);
        });
      };
      for (const tag of MEASURED_TAGS) {
        monitor(tag, (dv) => this.emit('measured', tag.key, dv.value.value, dv.sourceTimestamp?.getTime() ?? Date.now()));
      }
      for (const tag of STATE_TAGS) {
        monitor(tag, (dv) => this.emit('state', tag.key, dv.value.value));
      }

      if (!isCurrent()) return;
      this.#setStatus('connected');
    } catch {
      if (isCurrent()) this.#scheduleReconnect(this.reconnectDelayMs);
    }
  }

  #scheduleReconnect(delayMs) {
    if (this.stopped) return;
    this.generation++; // the old connection must not report anything any more
    clearTimeout(this.reconnectTimer);
    this.#setStatus('disconnected');
    this.#teardown().finally(() => {
      if (this.stopped) return;
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = setTimeout(() => this.#connect(), delayMs);
    });
  }

  async #teardown() {
    const { client, session } = this;
    this.client = null;
    this.session = null;
    if (session) await withTimeout(session.close(), 1000).catch(() => {});
    if (client) await withTimeout(client.disconnect(), 1000).catch(() => {});
  }
}
