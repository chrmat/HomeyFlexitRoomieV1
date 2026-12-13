'use strict';

const Homey = require('homey');

module.exports = class RoomieApp extends Homey.App {
  async onInit() {
    const flow = this.homey.flow;
    for (const cap of ['roomie_speed', 'roomie_airflow', 'roomie_boost']) {
      flow.getConditionCard(`is_${cap}`).registerRunListener(async ({ device, value }) => {
        const current = device.getCapabilityValue(cap);
        if (!device.getAvailable() || current == null) throw new Error(this.homey.__('unknown'));
        return current === (cap === 'roomie_boost' ? true : value);
      });
      if (cap === 'roomie_boost') {
        for (const enabled of [true, false]) {
          flow.getActionCard(`boost_${enabled}`).registerRunListener(({ device }) => device.control(cap, enabled));
        }
      } else {
        flow.getActionCard(`set_${cap}`).registerRunListener(({ device, value }) => device.control(cap, value));
      }
    }
    // Homey emits <cap>_changed and <cap>_true/false when capability values change.
  }
};
