'use strict';

const Homey = require('homey');
const { Roomie, endpoint } = require('../../lib/roomie');

module.exports = class RoomieDriver extends Homey.Driver {
  async onPair(session) {
    session.setHandler('probe', async input => {
      const target = endpoint(input);
      const id = `${target.host}:${target.port}`;
      if (this.getDevices().some(device => device.getData().id === id)) {
        throw new Error('This fan is already paired');
      }
      const status = await new Roomie(target, { retries: 0 }).status();
      const capabilities = this.manifest.capabilities.filter(cap =>
        (cap !== 'roomie_boost' || status.boost !== null));
      return {
        name: `Flexit Roomie (${target.host})`,
        data: { id },
        store: target,
        capabilities,
      };
    });
  }
};
