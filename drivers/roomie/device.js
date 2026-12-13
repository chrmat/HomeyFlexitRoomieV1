'use strict';

const Homey = require('homey');
const { Roomie } = require('../../lib/roomie');
const SPEEDS = [null, 'low', 'medium', 'high', 'manual'];
const AIRFLOW = ['ventilation', 'heat_recovery', 'air_supply'];
const INTERVALS = ['10', '15', '30', '60', '120'];

const MAX_REQUESTS = 4;
const CONTACT_PERIOD = 5 * 60_000;
const STATUS_KEYS = ['onoff', 'roomie_speed', 'roomie_airflow', 'measure_humidity', 'roomie_boost', 'roomie_manual'];
const COMMANDS = {
  onoff: (client, value) => client.setPower(value),
  roomie_speed: (client, value) => client.selectSpeed(SPEEDS.indexOf(value)),
  roomie_airflow: (client, value) => client.setAirflow(AIRFLOW.indexOf(value)),
  roomie_boost: (client, value) => client.setBoost(value),
};

function values(status) {
  return {
    onoff: status.on,
    roomie_speed: SPEEDS[status.speed] ?? null,
    roomie_airflow: AIRFLOW[status.airflow] ?? null,
    measure_humidity: status.humidity,
    roomie_boost: status.boost,
    roomie_manual: status.speed === 4 && status.manualSpeed != null
      ? Math.round(status.manualSpeed * 100 / 255) : null,
  };
}

module.exports = class RoomieDevice extends Homey.Device {
  #client;
  #timer;
  #interval;
  #failures = 0;
  #pending = Promise.resolve();
  #stopped = false;
  #outstanding = 0;
  #lastSuccess;
  #lastReported;
  #onTimer = () => this.#poll();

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
    const delay = this.driver.startDelay();
    if (delay) this.#schedule(delay);
    else void this.#poll();
  }

  #run(fn) {
    const result = this.#pending.then(() => {
      if (this.#stopped) throw new Error(this.homey.__('offline'));
      return fn();
    });
    this.#pending = result.catch(() => {});
    return result;
  }

  // Leave polling outside the user queue limit: a full queue must not stop recovery.
  async #request(fn) {
    if (this.#outstanding >= MAX_REQUESTS) throw new Error(this.homey.__('busy'));
    this.#outstanding++;
    try { return await this.#run(fn); }
    finally { this.#outstanding--; }
  }

  async onSettings({ newSettings, changedKeys }) {
    if (!INTERVALS.includes(newSettings.interval)) throw new Error(this.homey.__('interval'));
    return this.#request(async () => {
      if (changedKeys.includes('host') || changedKeys.includes('port')) {
        // Reject a bad endpoint before replacing the active client.
        const { target } = await this.driver.probe(newSettings, this);
        this.#client = new Roomie(target);
        this.#lastReported = this.#lastSuccess = undefined;
        this.#failures = 0;
      }
      this.#interval = Number(newSettings.interval);
      this.#schedule(0);
    });
  }

  control(cap, value) {
    return this.#request(async () => {
      if (!this.hasCapability(cap)) throw new Error(this.homey.__('unknown'));
      if (cap === 'roomie_speed' && (SPEEDS.indexOf(value) < 1 || value === 'manual')) {
        throw new Error(this.homey.__('manual'));
      }
      if (!Object.hasOwn(COMMANDS, cap) || (cap === 'roomie_airflow' && !AIRFLOW.includes(value)) ||
        ((cap === 'onoff' || cap === 'roomie_boost') && typeof value !== 'boolean')) {
        throw new Error(this.homey.__('unknown'));
      }
      let status;
      try { status = await COMMANDS[cap](this.#client, value); }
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

  async #reportContact() {
    if (this.#stopped || this.#lastSuccess == null || this.#lastSuccess === this.#lastReported) return;
    const stamp = new Date(this.#lastSuccess).toISOString().slice(0, 16).replace('T', ' ');
    if (this.getCapabilityValue('roomie_contact') !== stamp) {
      await this.setCapabilityValue('roomie_contact', stamp);
    }
    this.#lastReported = this.#lastSuccess;
  }

  async #apply(current) {
    const recovered = this.#failures > 0;
    this.#lastSuccess = Date.now();
    this.#failures = 0;
    if (!this.getAvailable()) await this.setAvailable();
    for (const cap of STATUS_KEYS) {
      const value = current[cap];
      if (!this.#stopped && this.hasCapability(cap) && this.getCapabilityValue(cap) !== value) {
        await this.setCapabilityValue(cap, value);
      }
    }
    const elapsed = this.#lastSuccess - this.#lastReported;
    if (recovered || this.#lastReported == null || elapsed < 0 || elapsed >= CONTACT_PERIOD) {
      await this.#reportContact();
    }
  }

  #schedule(ms = Math.min(300, this.#interval * 2 ** this.#failures) * 1000) {
    if (this.#stopped) return;
    if (this.#timer !== undefined) this.homey.clearTimeout(this.#timer);
    this.#timer = this.homey.setTimeout(this.#onTimer, ms);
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
            await this.#reportContact();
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
