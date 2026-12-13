'use strict';

const Homey = require('homey');
const { Roomie } = require('../../lib/roomie');
const SPEEDS = [null, 'low', 'medium', 'high', 'manual'];
const AIRFLOW = ['ventilation', 'heat_recovery', 'air_supply'];
const INTERVALS = ['10', '15', '30', '60', '120'];

function values(status) {
  return {
    onoff: status.on,
    roomie_speed: SPEEDS[status.speed] ?? null,
    roomie_airflow: AIRFLOW[status.airflow] ?? null,
    measure_humidity: status.humidity,
    roomie_boost: status.boost,
    roomie_manual: status.speed === 4 && status.manualSpeed != null
      ? Math.round(status.manualSpeed * 100 / 255) : null,
    roomie_contact: new Date().toISOString().slice(0, 16).replace('T', ' '),
  };
}

module.exports = class RoomieDevice extends Homey.Device {
  #client;
  #timer;
  #interval;
  #failures = 0;
  #pending = Promise.resolve();
  #stopped = false;

  async onInit() {
    const settings = this.getSettings();
    if (!settings.host && this.getStoreValue('host')) {
      // Upgrade existing 0.1.0 devices without changing their immutable data.id.
      const target = { host: this.getStoreValue('host'), port: this.getStoreValue('port') };
      await this.setSettings(target);
      Object.assign(settings, target);
    }
    this.#client = new Roomie(settings);
    this.#interval = INTERVALS.includes(settings.interval) ? Number(settings.interval) : 30;
    for (const cap of ['roomie_manual', 'roomie_contact']) {
      if (!this.hasCapability(cap)) await this.addCapability(cap);
    }
    for (const cap of ['onoff', 'roomie_speed', 'roomie_airflow', 'roomie_boost']) {
      if (this.hasCapability(cap)) this.registerCapabilityListener(cap, value => this.control(cap, value));
    }
    void this.#poll();
  }

  #run(fn) {
    const result = this.#pending.then(() => {
      if (this.#stopped) throw new Error(this.homey.__('offline'));
      return fn();
    });
    this.#pending = result.catch(() => {});
    return result;
  }

  async onSettings({ newSettings, changedKeys }) {
    if (!INTERVALS.includes(newSettings.interval)) throw new Error(this.homey.__('interval'));
    return this.#run(async () => {
      if (changedKeys.includes('host') || changedKeys.includes('port')) {
        // Reject a bad endpoint before replacing the active client.
        const { target } = await this.driver.probe(newSettings, this);
        this.#client = new Roomie(target);
        this.#failures = 0;
      }
      this.#interval = Number(newSettings.interval);
      this.#schedule(0);
    });
  }

  control(cap, value) {
    return this.#run(async () => {
      if (!this.hasCapability(cap)) throw new Error(this.homey.__('unknown'));
      const actions = {
        onoff: () => this.#client.setPower(value),
        roomie_speed: () => this.#client.selectSpeed(SPEEDS.indexOf(value)),
        roomie_airflow: () => this.#client.setAirflow(AIRFLOW.indexOf(value)),
        roomie_boost: () => this.#client.setBoost(value),
      };
      if (cap === 'roomie_speed' && !SPEEDS.slice(1, 4).includes(value)) {
        throw new Error(this.homey.__('manual'));
      }
      if (!Object.hasOwn(actions, cap) || (cap === 'roomie_airflow' && !AIRFLOW.includes(value)) ||
        (['onoff', 'roomie_boost'].includes(cap) && typeof value !== 'boolean')) {
        throw new Error(this.homey.__('unknown'));
      }
      let status;
      try { status = await actions[cap](); }
      catch {
        this.#schedule(1000);
        throw new Error(this.homey.__('offline'));
      }
      if (this.#stopped) return;
      const actual = values(status);
      await this.#apply(actual);
      this.#schedule();
      if (actual[cap] !== value || (cap === 'roomie_speed' && !actual.onoff)) {
        throw new Error(this.homey.__('confirm'));
      }
    });
  }

  async #apply(current) {
    this.#failures = 0;
    if (!this.getAvailable()) await this.setAvailable();
    for (const [cap, value] of Object.entries(current)) {
      if (!this.#stopped && this.hasCapability(cap) && this.getCapabilityValue(cap) !== value) {
        await this.setCapabilityValue(cap, value);
      }
    }
  }

  #schedule(ms = Math.min(300, this.#interval * 2 ** this.#failures) * 1000) {
    if (this.#stopped) return;
    if (this.#timer !== undefined) this.homey.clearTimeout(this.#timer);
    this.#timer = this.homey.setTimeout(() => this.#poll(), ms);
  }

  async #poll() {
    try {
      await this.#run(async () => {
        try {
          let status;
          try { status = await this.#client.status(); }
          catch {
            this.#failures = Math.min(this.#failures + 1, 5);
            if (!this.#stopped && this.getAvailable()) await this.setUnavailable(this.homey.__('offline'));
            return;
          }
          if (!this.#stopped) await this.#apply(values(status));
        } finally { this.#schedule(); }
      });
    } catch (error) {
      if (!this.#stopped) this.error(error);
    }
  }

  onUninit() {
    this.#stopped = true;
    if (this.#timer !== undefined) this.homey.clearTimeout(this.#timer);
  }
};
