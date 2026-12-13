'use strict';

const Homey = require('homey');
const { randomUUID } = require('node:crypto');
const { Roomie, endpoint } = require('../../lib/roomie');

module.exports = class RoomieDriver extends Homey.Driver {
  #nextStart = 0;

  // Offset initial reads so equal polling intervals do not start in lockstep.
  startDelay(now = performance.now()) {
    const start = Math.max(this.#nextStart, now);
    this.#nextStart = start + 500;
    return Math.ceil(start - now);
  }

  async probe(input, except = null) {
    let target;
    try { target = endpoint(input); }
    catch { throw new Error(this.homey.__('target')); }
    const duplicate = this.getDevices().some(device => {
      if (device === except) return false;
      const settings = device.getSettings();
      const host = settings.host || device.getStoreValue('host');
      const port = settings.host ? settings.port : device.getStoreValue('port');
      return host?.trim() === target.host && Number(port) === target.port;
    });
    if (duplicate) throw new Error(this.homey.__('duplicate'));
    try {
      const client = new Roomie(target, { retries: 0 });
      const status = await client.status();
      return { target, status };
    } catch { throw new Error(this.homey.__('offline')); }
  }

  async onPair(session) {
    session.setHandler('probe', async input => {
      const { target, status } = await this.probe(input);
      return {
        name: 'Flexit Roomie V1',
        data: { id: randomUUID() }, // The endpoint can change without replacing Flow references.
        settings: { ...target, interval: '30' },
        capabilities: this.manifest.capabilities.filter(cap =>
          cap !== 'roomie_boost' || status.boost !== null),
      };
    });
  }
};
