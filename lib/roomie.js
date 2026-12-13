// EcoVent v1 framing and parameter map adapted from ha-flexit-roomie (MIT).
'use strict';

const dgram = require('node:dgram');
const { isIPv4 } = require('node:net');
const { setTimeout: delay } = require('node:timers/promises');

const HEADER = Buffer.from('mobile');
const REPLY = Buffer.from('master');
const FOOTER = Buffer.from('\r\n');
const FIELDS = { 3: 'on', 4: 'speed', 5: 'manualSpeed', 6: 'airflow', 8: 'humidity', 20: 'boost' };
const LENGTHS = new Map([
  [3,1],[4,1],[5,1],[6,1],[8,1],[9,1],[11,1],[12,1],[13,1],[14,3],[15,3],
  [16,3],[17,3],[18,1],[19,1],[20,1],[21,1],[22,1],[23,1],[25,1],[26,1],
  [27,32],[28,4],[31,1],[37,1],
]);

function parseStatus(data) {
  if (!data.subarray(0, REPLY.length).equals(REPLY)) throw new Error('Not an EcoVent v1 reply');
  const end = data.subarray(-2).equals(FOOTER) ? data.length - 2 : data.length;
  const status = { on: null, speed: null, manualSpeed: null, airflow: null, humidity: null, boost: null };
  for (let i = REPLY.length; i < end;) {
    const id = data[i++];
    const len = LENGTHS.get(id);
    if (!len) continue; // undocumented v1 bytes can precede valid parameters
    if (i + len > end) throw new Error(id === 3 ? 'Truncated power field' : 'Truncated field');
    const key = FIELDS[id];
    if (!key) { i += len; continue; }
    if (status[key] !== null && status[key] !== data[i]) {
      throw new Error('Conflicting status fields');
    }
    status[key] = data[i];
    i += len;
  }
  if (status.on !== 0 && status.on !== 1) throw new Error('Reply missing a valid power state');
  if (status.speed !== null && (status.speed < 1 || status.speed > 4)) throw new Error('Invalid speed');
  if (status.airflow > 2) throw new Error('Invalid airflow');
  if (status.humidity < 1 || status.humidity > 100) status.humidity = null;
  status.on = status.on === 1;
  status.boost = status.boost === 0 || status.boost === 1 ? status.boost === 1 : null;
  return status;
}

function endpoint(input) {
  const host = typeof input?.host === 'string' ? input.host.trim() : '';
  const raw = input?.port;
  const port = raw === undefined || raw === '' ? 4000 :
    typeof raw === 'number' || (typeof raw === 'string' && /^\d+$/.test(raw)) ? Number(raw) : NaN;
  if (!isIPv4(host)) throw new Error('Enter the fan’s IPv4 address');
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Enter a UDP port from 1 to 65535');
  return { host, port };
}

class Roomie {
  #pending = Promise.resolve();
  constructor(target, { timeout = 3000, retries = 2, settle = 300 } = {}) {
    this.target = endpoint(target);
    Object.assign(this, { timeout, retries, settle });
  }
  #queue(fn) {
    const next = this.#pending.then(fn);
    this.#pending = next.catch(() => {});
    return next;
  }
  #exchange(command, value, reply) {
    const payload = Buffer.concat([HEADER, Buffer.from([command, value]), FOOTER]);
    return new Promise((resolve, reject) => {
      const socket = dgram.createSocket('udp4');
      let finished = false;
      const finish = (error, status) => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        socket.close();
        if (error) reject(error); else resolve(status);
      };
      const timer = setTimeout(() => finish(new Error('Fan did not answer over UDP')), this.timeout);
      socket.on('error', finish);
      if (reply) socket.on('message', data => {
        try { finish(null, parseStatus(data)); } catch (error) { finish(error); }
      });
      // Connected UDP only accepts replies from the configured fan endpoint.
      socket.connect(this.target.port, this.target.host, () => {
        if (finished) return;
        socket.send(payload, error => { if (error || !reply) finish(error); });
      });
    });
  }
  async #status() {
    for (let attempt = 0; ; attempt++) {
      try { return await this.#exchange(1, 0, true); }
      catch (error) { if (attempt >= this.retries) throw error; }
    }
  }
  status() { return this.#queue(() => this.#status()); }
  async #command(cmd, arg) {
    await this.#exchange(cmd, arg, false); // never retry a non-idempotent power toggle
    await delay(this.settle);
    return this.#status();
  }
  setPower(on) {
    return this.#queue(async () => {
      if (typeof on !== 'boolean') throw new Error('Invalid power state');
      const before = await this.#status();
      return before.on === on ? before : this.#command(3, 0);
    });
  }
  // One transaction: read the actual state, toggle at most once, then recheck.
  selectSpeed(speed) {
    return this.#queue(async () => {
      if (![1,2,3].includes(speed)) throw new Error('Invalid speed');
      let status = await this.#status();
      if (!status.on) status = await this.#command(3, 0);
      if (!status.on || status.speed === speed) return status;
      return this.#command(4, speed);
    });
  }
  setAirflow(airflow) {
    return this.#queue(async () => {
      if (![0,1,2].includes(airflow)) throw new Error('Invalid airflow mode');
      return this.#command(6, airflow);
    });
  }
  setBoost(boost) {
    return this.#queue(async () => {
      if (typeof boost !== 'boolean') throw new Error('Invalid boost state');
      const status = await this.#status();
      if (status.boost === null) throw new Error('Fan does not report boost');
      if (status.boost === boost) return status;
      return this.#command(20, Number(boost));
    });
  }
}

module.exports = { Roomie, endpoint, parseStatus };
